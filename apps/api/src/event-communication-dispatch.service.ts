import { ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { EventCommunicationAudienceService } from './event-communication-audience.service';
import { openCommunicationRecipient } from './event-communication-batch.policy';
import { renderCommunicationMessage } from './event-communication-render';
import { bulkDeliveryConfig, bulkKey, postBulkMessage, validBulkReceipt } from './event-communication-delivery';
import { EVENT_EDITOR_ROLES } from './membership-policy';
import { PrismaService } from './prisma.service';

type Scope = { organizationId: string; eventId: string };
type Config = NonNullable<ReturnType<typeof bulkDeliveryConfig>>;
type Outcome = 'ACCEPTED' | 'FAILED' | 'UNKNOWN' | 'CANCELLED' | 'PENDING';
type Post = (request: Request) => Promise<number>;

const MAX_ATTEMPTS = 3;
const AUTHORIZATION_BUDGET_MS = 8_000;
const TRANSACTION_TIMEOUT_MS = 20_000;
const COMMIT_MARGIN_MS = 6_000;
const TRANSPORT_TIMEOUT_MS = TRANSACTION_TIMEOUT_MS - AUTHORIZATION_BUDGET_MS - COMMIT_MARGIN_MS;
const retryBeforeTransport = (attempt: number): Outcome => attempt < MAX_ATTEMPTS ? 'PENDING' : 'FAILED';

@Injectable()
export class EventCommunicationDispatchService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly logger = new Logger(EventCommunicationDispatchService.name);
  constructor(private readonly prisma: PrismaService, private readonly audience: EventCommunicationAudienceService) {}

  onModuleInit() {
    if (!bulkDeliveryConfig()) return;
    const poll = () => { void this.drain().catch(() => this.logger.warn('communication_dispatch_poll_failed')); };
    this.timer = setInterval(poll, 15_000);
    this.timer.unref();
    poll();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async start(userId: string, eventId: string, batchId: string) {
    const config = bulkDeliveryConfig();
    if (!config || eventId !== config.eventId) throw new ServiceUnavailableException('Envio controlado indisponível.');
    const where = { id: batchId, eventId, organizationId: config.organizationId };
    return this.prisma.$transaction(async tx => {
      const authorized = await tx.organizationMembership.findFirst({ where: {
        organizationId: config.organizationId, organization: { status: 'ACTIVE' }, userId,
        status: 'ACTIVE', role: { in: [...EVENT_EDITOR_ROLES] },
      }, select: { id: true } });
      if (!authorized) throw new NotFoundException('Lote não encontrado.');
      const event = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Event"
        WHERE id = ${eventId} AND "organizationId" = ${config.organizationId}
          AND status = 'PUBLISHED' FOR SHARE`;
      if (!event.length) throw new ConflictException('O evento precisa estar publicado para autorizar o envio.');
      const changed = await tx.eventCommunicationBatch.updateMany({ where: { ...where, status: 'PREPARED' },
        data: { status: 'SENDING', startedByUserId: userId } });
      const batch = await tx.eventCommunicationBatch.findFirst({ where, select: {
        id: true, draftId: true, draftRevision: true, recipientCount: true, status: true, createdAt: true, startedByUserId: true,
      } });
      if (!batch) throw new NotFoundException('Lote não encontrado.');
      if (!batch.startedByUserId) throw new ConflictException('O lote já foi cancelado.');
      if (changed.count) await tx.auditLog.create({ data: { eventId, organizationId: config.organizationId,
        actorUserId: userId, action: 'event.communication_batch_started', entityId: batchId, entityType: 'EventCommunicationBatch' } });
      const { startedByUserId: _actor, ...summary } = batch;
      return summary;
    });
  }

  private async refresh(tx: Prisma.TransactionClient, scope: Scope, batchId: string) {
    // Serialize aggregation across replica completions, including mailbox reconciliation.
    await tx.$queryRaw`SELECT id FROM "EventCommunicationBatch" WHERE id = ${batchId}::uuid
      AND "eventId" = ${scope.eventId} AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
    const rows = await tx.eventCommunicationRecipient.groupBy({ by: ['status'],
      where: { eventId: scope.eventId, organizationId: scope.organizationId, batchId } });
    if (!rows.length) {
      this.logger.warn('communication_batch_empty_aggregate');
      return;
    }
    const states = new Set(rows.map(row => row.status));
    const status = states.has('CLAIMED') || states.has('PENDING') ? 'SENDING' :
      states.size === 1 ? rows[0].status : 'PARTIAL';
    await tx.eventCommunicationBatch.updateMany({ where: { id: batchId, eventId: scope.eventId, organizationId: scope.organizationId },
      data: { status } });
  }

  private async claim(config: Config) {
    const scope = { eventId: config.eventId, organizationId: config.organizationId };
    const claimToken = randomUUID();
    return this.prisma.$transaction(async tx => {
      // A dead process might have handed a message to the gateway before it died.
      // Never reclaim an expired attempt for automatic transport.
      const expired = await tx.$queryRaw<{ batchId: string }[]>`UPDATE "EventCommunicationRecipient"
        SET status = 'UNKNOWN', "claimToken" = NULL, "claimUntil" = NULL
        WHERE "eventId" = ${scope.eventId} AND "organizationId" = ${scope.organizationId}
          AND status = 'CLAIMED' AND "claimUntil" <= CURRENT_TIMESTAMP RETURNING "batchId"`;
      for (const id of [...new Set(expired.map(row => row.batchId))].sort()) await this.refresh(tx, scope, id);
      const acquired = await tx.$queryRaw<{ id: string }[]>`WITH candidate AS (
        SELECT r.id FROM "EventCommunicationRecipient" r JOIN "EventCommunicationBatch" b
        ON b.id = r."batchId" AND b."organizationId" = r."organizationId" AND b."eventId" = r."eventId"
        WHERE r."organizationId" = ${scope.organizationId} AND r."eventId" = ${scope.eventId}
          AND b.status = 'SENDING' AND b."startedByUserId" IS NOT NULL AND r.status = 'PENDING'
          AND (r."nextAttemptAt" IS NULL OR r."nextAttemptAt" <= CURRENT_TIMESTAMP)
        ORDER BY b."createdAt", r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
      ) UPDATE "EventCommunicationRecipient" r SET status = 'CLAIMED', "claimToken" = ${claimToken}::uuid,
        "claimUntil" = CURRENT_TIMESTAMP + INTERVAL '2 minutes', "attemptCount" = "attemptCount" + 1
        FROM candidate WHERE r.id = candidate.id RETURNING r.id`;
      if (!acquired.length) return null;
      return tx.eventCommunicationRecipient.findFirstOrThrow({ where: { ...scope, id: acquired[0].id, claimToken },
        include: { batch: { select: { startedByUserId: true, audienceFilters: true, subject: true, body: true } } } });
    });
  }

  private async deliver(row: NonNullable<Awaited<ReturnType<EventCommunicationDispatchService['claim']>>>,
    config: Config, post: Post): Promise<Outcome> {
    const { eventId, organizationId, batchId } = row;
    const email = openCommunicationRecipient(row.emailEnvelope, { eventId, organizationId, batchId }, config.key);
    if (email !== config.mailbox || !row.batch.startedByUserId) return 'CANCELLED';
    const eligible = await this.audience.snapshot(row.batch.startedByUserId, eventId, row.batch.audienceFilters, true);
    if (!eligible.contacts.some(contact => contact.email === email)) return 'CANCELLED';
    const registrationIds = eligible.registrationIdsByEmail?.get(email) ?? [];
    if (!registrationIds.length) return 'CANCELLED';
    const org = await this.prisma.organization.findFirst({ where: { id: organizationId, status: 'ACTIVE' }, select: { id: true } });
    if (!org) return 'CANCELLED';
    const event = await this.prisma.event.findFirst({ where: { id: eventId, organizationId, status: 'PUBLISHED' }, select: { id: true } });
    if (!event) return 'CANCELLED';
    const content = renderCommunicationMessage(row.batch.body);
    if (!content) return 'FAILED';
    const key = bulkKey(organizationId, eventId, batchId, row.id);
    const makeRequest = () => new Request(config.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TRANSPORT_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token, 'Idempotency-Key': key },
      body: JSON.stringify({ schema: 'evolvia.transactional-email.v1', message: {
        from: config.sender, to: [email], subject: row.batch.subject.replace(/[\r\n]/g, ' '), text: content.textoSimples, html: content.html,
      }, metadata: { purpose: 'event-communication', correlationKey: key } }) });
    // Serialize the final authorization with participant revocation, event
    // suspension and the claim. The external call is bounded and made only
    // while these locks are held. An uncertain post must NEVER be retried.
    let invoked = false;
    try {
      return await this.prisma.$transaction<Outcome>(async tx => {
        const startedAt = performance.now();
        const events = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Event"
          WHERE id = ${eventId} AND "organizationId" = ${organizationId}
            AND status = 'PUBLISHED' FOR SHARE`;
        if (!events.length) return 'CANCELLED';
        const organizations = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Organization"
          WHERE id = ${organizationId} AND status = 'ACTIVE' FOR SHARE`;
        if (!organizations.length) return 'CANCELLED';
        const registrations = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "EventRegistrationReservation"
          WHERE "eventId" = ${eventId} AND "organizationId" = ${organizationId}
            AND id IN (${Prisma.join(registrationIds)})
          ORDER BY id FOR UPDATE`;
        if (!registrations.length) return 'CANCELLED';
        // Same transaction/connection as the locks, with the existing audience
        // filters and strict boolean opt-in; no stale snapshot is authoritative.
        const finalAudience = await this.audience.snapshot(row.batch.startedByUserId!, eventId, row.batch.audienceFilters, true, tx, registrations.map(registration => registration.id));
        if (!finalAudience.contacts.some(contact => contact.email === email)) return 'CANCELLED';
        const claims = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "EventCommunicationRecipient"
          WHERE id = ${row.id}::uuid AND "eventId" = ${eventId} AND "organizationId" = ${organizationId}
            AND "claimToken" = ${row.claimToken}::uuid AND status = 'CLAIMED'
            AND "claimUntil" > clock_timestamp() + INTERVAL '15 seconds' FOR UPDATE`;
        if (!claims.length) return 'UNKNOWN';
        // Do not begin a bounded request when the transaction has insufficient
        // remaining time. Releasing a lock after a timeout is not a retry permit.
        if (performance.now() - startedAt > AUTHORIZATION_BUDGET_MS) return retryBeforeTransport(row.attemptCount);
        const request = makeRequest();
        invoked = true;
        try {
          const status = await post(request);
          if (status >= 200 && status < 300) return 'ACCEPTED';
          if ([400, 401, 403, 404, 422].includes(status)) return 'FAILED';
          return 'UNKNOWN';
        } catch { return 'UNKNOWN'; }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: TRANSACTION_TIMEOUT_MS, maxWait: 5_000 });
    } catch (error) {
      // A commit/connection failure after the transport began is ambiguous.
      if (invoked) return 'UNKNOWN';
      throw error;
    }
  }

  async drain(post: Post = postBulkMessage) {
    const config = bulkDeliveryConfig();
    if (!config || this.running) return 0;
    this.running = true;
    let count = 0;
    try {
      for (; count < 25; count++) {
        const row = await this.claim(config);
        if (!row) break;
        let status: Outcome;
        try { status = await this.deliver(row, config, post); }
        catch { status = retryBeforeTransport(row.attemptCount); } // pre-transport failures only
        await this.prisma.$transaction(async tx => {
          const result = await tx.eventCommunicationRecipient.updateMany({ where: { id: row.id,
            organizationId: config.organizationId, eventId: config.eventId, claimToken: row.claimToken, status: 'CLAIMED' },
            data: { status, claimToken: null, claimUntil: null,
              nextAttemptAt: status === 'PENDING' ? new Date(Date.now() + row.attemptCount * 60_000) : null } });
          if (!result.count) return;
          await tx.auditLog.create({ data: { eventId: row.eventId, organizationId: row.organizationId,
            entityType: 'EventCommunicationRecipient', entityId: row.id, action: 'event.communication_recipient_attempt',
            metadata: { batchId: row.batchId, attempt: row.attemptCount, status } } });
          await this.refresh(tx, config, row.batchId);
        });
      }
      return count;
    } finally { this.running = false; }
  }

  async reconcile(eventId: string, batchId: string, recipientId: string, evidenceHash: unknown, signature?: string) {
    const config = bulkDeliveryConfig();
    if (!config || config.eventId !== eventId || !validBulkReceipt(process.env.EVOLVIA_COMMUNICATION_RECEIPT_KEY,
      signature, { eventId, organizationId: config.organizationId, batchId, recipientId }, evidenceHash)) {
      throw new NotFoundException('Comprovante não encontrado.');
    }
    const where = { eventId, organizationId: config.organizationId, batchId, id: recipientId };
    return this.prisma.$transaction(async tx => {
      const changed = await tx.eventCommunicationRecipient.updateMany({ where: { ...where, status: { in: ['ACCEPTED','UNKNOWN'] } },
        data: { status: 'RECEIVED', receiptHash: evidenceHash } });
      if (!changed.count) {
        const stored = await tx.eventCommunicationRecipient.findFirst({ where: { ...where, status: 'RECEIVED', receiptHash: evidenceHash } });
        if (!stored) throw new ConflictException('A entrega ainda não pode ser conciliada.');
      } else {
        await tx.auditLog.create({ data: { eventId, organizationId: config.organizationId, entityType: 'EventCommunicationRecipient',
          entityId: recipientId, action: 'event.communication_mailbox_received', metadata: { batchId, evidenceHash } } });
        await this.refresh(tx, config, batchId);
      }
      return { status: 'RECEIVED' };
    });
  }
}
