import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { authorizeEmission, decideRetry, decideTransition, emissionWindow, expiredClaim, type EmissionEvent, type EmissionState } from './nfse-emission-engine';
import { translateInquiry, translateTransportAnswer, type FiscalTransport } from './nfse-emission-transport';
import { lockEligibleFiscalDraft } from './nfse-sandbox-preparation';
import { isSandboxFiscalTransportArmed, readSandboxFiscalCredentials } from './nfse-sandbox-registry';

type Db = Pick<PrismaClient, '$transaction'>;
type Scope = { userId: string; eventId: string; receiptId: string };
const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 2;

async function clock(tx: Prisma.TransactionClient): Promise<Date> {
  const [row] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at`;
  return row.at;
}
async function prepared(tx: Prisma.TransactionClient, scope: Scope) {
  const draft = await lockEligibleFiscalDraft(tx, scope.userId, scope.eventId, scope.receiptId);
  const credentials = readSandboxFiscalCredentials();
  // Mesmo critério do transporte HTTP: credenciais incompletas ou inválidas → 503.
  if (!draft.sandboxPreparedAt || !draft.sandboxProvider ||
      !isSandboxFiscalTransportArmed() ||
      credentials.provider !== draft.sandboxProvider ||
      credentials.organizationId !== draft.organizationId ||
      credentials.municipality !== draft.municipalityIbgeCode) {
    throw new ServiceUnavailableException('Emissão fiscal de homologação desabilitada.');
  }
  return draft;
}
async function audit(tx: Prisma.TransactionClient, scope: Scope, organizationId: string, action: string, state: string) {
  await tx.auditLog.create({ data: {
    organizationId, eventId: scope.eventId, actorUserId: scope.userId, entityType: 'FiscalInvoiceEmission',
    entityId: scope.receiptId, action, metadata: { state },
  } });
}

/** Internal mutation used by a rota HTTP SANDBOX protegida. Sem adaptador PRODUCTION. */
export function authorizeFiscalEmission(db: Db, scope: Scope, command: {
  confirmation: unknown; environment: string; provider: string; idempotencyKey: string;
}) {
  return db.$transaction(async tx => {
    const draft = await prepared(tx, scope);
    const current = await tx.fiscalInvoiceEmission.findUnique({ where: { receiptId: scope.receiptId } });
    const at = await clock(tx);
    if (command.provider !== draft.sandboxProvider) throw new ConflictException('Provedor fiscal divergente.');
    const result = authorizeEmission({ ...command, receiptId: scope.receiptId,
      actorUserId: scope.userId, draftKey: draft.idempotencyKey, at, currentState: current?.state as EmissionState | undefined });
    if (!result.allowed) throw new ConflictException('Autorização fiscal recusada.');
    const row = await tx.fiscalInvoiceEmission.create({ data: {
      receiptId: scope.receiptId, idempotencyKey: result.record.idempotencyKey,
      environment: result.record.environment, provider: result.record.provider, state: result.record.state,
      authorizedByUserId: scope.userId, authorizedAt: at, lastTransitionAt: at,
    } });
    await audit(tx, scope, draft.organizationId, 'nfse.emission_authorized', row.state);
    return row;
  });
}

/** Reserve a durable attempt before any future external call. Caller must not
 * transport until this transaction has committed. No automatic retry is exposed. */
export function claimFiscalEmission(db: Db, scope: Scope) {
  return db.$transaction(async tx => {
    const draft = await prepared(tx, scope);
    const row = await tx.fiscalInvoiceEmission.findUnique({ where: { receiptId: scope.receiptId } });
    if (!row || row.idempotencyKey !== draft.idempotencyKey || row.provider !== draft.sandboxProvider ||
        row.authorizedByUserId !== scope.userId || row.environment !== 'SANDBOX') {
      throw new ConflictException('Emissão fiscal não autorizada.');
    }
    const at = await clock(tx);
    // Until a verified provider contract exists, never permit a second send.
    if (row.state !== 'AUTHORIZED' || row.attempts !== 0) throw new ConflictException('Emissão fiscal não disponível para envio.');
    const retry = decideRetry({ state: row.state as EmissionState, attempts: row.attempts,
      maxAttempts: MAX_ATTEMPTS, baseBackoffMs: 1000, lastTransitionAtMs: row.lastTransitionAt.getTime() });
    if (!retry.retry) throw new ConflictException('Emissão fiscal não disponível para envio.');
    const decision = decideTransition(row.state as EmissionState, { kind: 'claim', atMs: at.getTime(), leaseMs: LEASE_MS });
    if (!decision.moved || !decision.transition.claimUntilMs) throw new ConflictException('Emissão fiscal não disponível para envio.');
    const changed = await tx.fiscalInvoiceEmission.updateMany({ where: { receiptId: row.receiptId, version: row.version, state: 'AUTHORIZED', attempts: 0 },
      data: { state: 'SENDING', attempts: { increment: 1 }, version: { increment: 1 },
        claimUntil: new Date(decision.transition.claimUntilMs), lastTransitionAt: at } });
    if (changed.count !== 1) throw new ConflictException('Emissão fiscal em processamento.');
    await audit(tx, scope, draft.organizationId, 'nfse.emission_claimed', 'SENDING');
    return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: row.receiptId } });
  });
}

/** Recover an expired attempt without granting permission to send again.
 * Recovery is scoped to the canonical receipt and current OWNER; it does not
 * require a still-paid receipt because an external send may already exist. */
export function expireFiscalEmissionClaim(db: Db, scope: Scope) {
  return db.$transaction(async tx => {
    const eligible = await lockRecoveryScope(tx, scope);
    const row = await tx.fiscalInvoiceEmission.findUnique({ where: { receiptId: scope.receiptId } });
    if (!row) return null;
    const at = await clock(tx);
    const expiry = expiredClaim({ state: row.state as EmissionState,
      claimUntilMs: row.claimUntil?.getTime() ?? null, nowMs: at.getTime() });
    if (!expiry.expired) return row;
    const changed = await tx.fiscalInvoiceEmission.updateMany({ where: { receiptId: row.receiptId, version: row.version, state: 'SENDING' },
      data: { state: 'UNKNOWN', claimUntil: null, lastReason: expiry.reason, lastTransitionAt: at, version: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException('Emissão fiscal em processamento.');
    await audit(tx, scope, eligible.organizationId, 'nfse.emission_claim_expired', 'UNKNOWN');
    return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: row.receiptId } });
  });
}

async function lockRecoveryScope(tx: Prisma.TransactionClient, scope: Scope) {
    const [eligible] = await tx.$queryRaw<Array<{ organizationId: string }>>`
      SELECT r."organizationId" FROM "FiscalReceiptDraft" d
      JOIN "EventRegistrationPaymentReceipt" r ON r.id = d."receiptId" AND r."organizationId" = d."issuerId"
      JOIN "Event" e ON e.id = r."eventId" AND e."organizationId" = r."organizationId"
      JOIN "Organization" o ON o.id = r."organizationId"
      JOIN "OrganizationMembership" m ON m."organizationId" = r."organizationId"
      WHERE r.id = ${scope.receiptId} AND r."eventId" = ${scope.eventId} AND m."userId" = ${scope.userId}
        AND o.status = 'ACTIVE' AND m.status = 'ACTIVE' AND m.role = 'OWNER'
      FOR UPDATE OF d FOR SHARE OF r, e, o, m`;
    if (!eligible) throw new ConflictException('Emissão fiscal indisponível.');
  return eligible;
}

const TRANSPORT_TIMEOUT_MS = 5000;
const COMMIT_MARGIN_MS = 2000;
function validReference(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/.test(value);
}
function safeTransportEvent(event: EmissionEvent): EmissionEvent {
  if (event.kind === 'accepted') {
    return validReference(event.providerReference) ? event : { kind: 'uncertain', reason: 'invalid_provider_reference' };
  }
  // Never persist an upstream error message or arbitrary provider content.
  if (event.kind === 'rejected') return { kind: 'rejected', reason: 'provider_rejected' };
  if (event.kind === 'uncertain') return { kind: 'uncertain', reason: 'transport_uncertain' };
  return event;
}
function selectTransport(registry: readonly FiscalTransport[], provider: string) {
  const matches = registry.filter(x => x.provider === provider && x.environment === 'SANDBOX'
    && typeof x.send === 'function' && typeof x.inquire === 'function');
  if (matches.length !== 1) throw new ServiceUnavailableException('Transporte fiscal de homologação indisponível.');
  return matches[0];
}
type Claim = Awaited<ReturnType<typeof claimFiscalEmission>>;

/** Persist a result of the exact committed claim. Even if the owner or payment
 * changes while the provider is answering, preserve the result; it may already
 * be a legal document. Not a user-facing mutation or callable HTTP command. */
async function finishClaim(db: Db, scope: Scope, claim: Claim, event: EmissionEvent) {
  return db.$transaction(async tx => {
    const receipt = await tx.eventRegistrationPaymentReceipt.findFirst({ where: { id: scope.receiptId, eventId: scope.eventId },
      select: { organizationId: true } });
    if (!receipt || claim.receiptId !== scope.receiptId || claim.authorizedByUserId !== scope.userId) {
      throw new ConflictException('Emissão fiscal indisponível.');
    }
    const at = await clock(tx);
    const result = decideTransition('SENDING', safeTransportEvent(event));
    if (!result.moved) throw new ConflictException('Resultado fiscal inválido.');
    const transition = result.transition;
    // A late answer must not overwrite a newer recovery/reconciliation.
    const changed = await tx.fiscalInvoiceEmission.updateMany({
      where: { receiptId: claim.receiptId, version: claim.version, state: 'SENDING',
        idempotencyKey: claim.idempotencyKey, provider: claim.provider, environment: 'SANDBOX',
        authorizedByUserId: scope.userId, claimUntil: { gte: at } },
      data: { state: transition.to, claimUntil: null, lastTransitionAt: at, version: { increment: 1 },
        providerReference: transition.providerReference ?? null, lastReason: transition.reason ?? null },
    });
    if (changed.count === 1) {
      await audit(tx, scope, receipt.organizationId, 'nfse.emission_transport_result', transition.to);
    }
    return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: claim.receiptId } });
  });
}

/** Internal orchestration only: no registry is wired to the application today.
 * The selected adapter is a trusted server dependency, never a request value.
 * A claim is committed BEFORE any network call. */
export async function executeFiscalEmission(db: Db, scope: Scope, registry: readonly FiscalTransport[]) {
  const provider = process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER ?? '';
  const transport = selectTransport(registry, provider);
  const started = performance.now();
  const claim = await claimFiscalEmission(db, scope);
  if (claim.provider !== transport.provider || claim.environment !== transport.environment) {
    return finishClaim(db, scope, claim, { kind: 'failed_before_transport', reason: 'provider_changed' });
  }
  const window = emissionWindow({ elapsedMs: Math.ceil(performance.now() - started),
    budgetMs: LEASE_MS, commitMarginMs: COMMIT_MARGIN_MS, transportMs: TRANSPORT_TIMEOUT_MS });
  if (!window.mayStart || !claim.claimUntil || claim.claimUntil.getTime() - Date.now() < TRANSPORT_TIMEOUT_MS + COMMIT_MARGIN_MS) {
    return finishClaim(db, scope, claim, { kind: 'failed_before_transport', reason: 'window_closed' });
  }
  let event: EmissionEvent;
  try {
    const answer = await transport.send({ idempotencyKey: claim.idempotencyKey, version: claim.version }, { timeoutMs: TRANSPORT_TIMEOUT_MS });
    event = translateTransportAnswer(answer);
  } catch {
    // A thrown error is never proof that the request did not leave.
    event = { kind: 'uncertain', reason: 'transport_uncertain' };
  }
  return finishClaim(db, scope, claim, event);
}

/** Query only the stored key and provider, outside the DB transaction.
 * UNKNOWN age comes from the DB. ABSENT cannot unlock a retry without a
 * verified provider contract; keep UNKNOWN regardless of elapsed time. */
export async function reconcileFiscalEmission(db: Db, scope: Scope, registry: readonly FiscalTransport[]) {
  await expireFiscalEmissionClaim(db, scope);
  const snapshot = await db.$transaction(async tx => {
    const eligible = await lockRecoveryScope(tx, scope);
    const row = await tx.fiscalInvoiceEmission.findUnique({ where: { receiptId: scope.receiptId } });
    if (!row || row.state !== 'UNKNOWN') return { row, transport: null };
    const draft = await tx.fiscalReceiptDraft.findUniqueOrThrow({ where: { receiptId: scope.receiptId } });
    if (row.environment !== 'SANDBOX' || row.idempotencyKey !== draft.idempotencyKey ||
        row.provider !== draft.sandboxProvider || process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER !== row.provider ||
        process.env.EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID !== eligible.organizationId ||
        process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY !== draft.municipalityIbgeCode) {
      throw new ServiceUnavailableException('Conciliação fiscal de homologação desabilitada.');
    }
    return { row, transport: selectTransport(registry, row.provider) };
  });
  if (!snapshot.row || !snapshot.transport) return snapshot.row;
  const row = snapshot.row;
  let answer;
  try { answer = await snapshot.transport.inquire(row.idempotencyKey, { timeoutMs: TRANSPORT_TIMEOUT_MS }); }
  catch {
    // Another worker may have reconciled the row while this inquiry failed.
    // Recheck authorization and return the canonical current state, not a stale
    // snapshot from before the external call.
    return db.$transaction(async tx => {
      await lockRecoveryScope(tx, scope);
      return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: row.receiptId } });
    });
  }
  return db.$transaction(async tx => {
    const eligible = await lockRecoveryScope(tx, scope);
    const at = await clock(tx);
    const event = translateInquiry(answer, { unknownForMs: Math.max(0, at.getTime() - row.lastTransitionAt.getTime()) });
    if (event?.kind !== 'reconciled' || event.finding === 'ABSENT' ||
        (event.finding === 'ISSUED' && !validReference(event.providerReference))) {
      return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: row.receiptId } });
    }
    const result = decideTransition('UNKNOWN', event);
    if (!result.moved) throw new ConflictException('Conciliação fiscal inválida.');
    const changed = await tx.fiscalInvoiceEmission.updateMany({
      where: { receiptId: row.receiptId, version: row.version, state: 'UNKNOWN',
        idempotencyKey: row.idempotencyKey, provider: row.provider, environment: 'SANDBOX' },
      data: { state: result.transition.to, providerReference: result.transition.providerReference ?? null,
        lastReason: 'reconciled', lastTransitionAt: at, version: { increment: 1 } },
    });
    if (changed.count === 1) await audit(tx, scope, eligible.organizationId, 'nfse.emission_reconciled', result.transition.to);
    return tx.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: row.receiptId } });
  });
}

/** Read-only operational projection. A single scoped query prevents revealing
 * whether an emission exists to callers outside the current active OWNER scope.
 * History remains visible after payment cancellation; no network or mutation. */
export async function readFiscalEmissionStatus(db: Pick<PrismaClient, '$queryRaw'>, scope: Scope) {
  const [row] = await db.$queryRaw<Array<{
    state: EmissionState | null; attempts: number | null; lastTransitionAt: Date | null;
    claimExpired: boolean; prepared: boolean;
  }>>`
    SELECT i.state, i.attempts, i."lastTransitionAt",
      COALESCE(i.state = 'SENDING' AND i."claimUntil" < clock_timestamp(), false) AS "claimExpired",
      (d."sandboxPreparedAt" IS NOT NULL AND d."sandboxProvider" IS NOT NULL) AS prepared
    FROM "FiscalReceiptDraft" d
    JOIN "EventRegistrationPaymentReceipt" r ON r.id = d."receiptId" AND r."organizationId" = d."issuerId"
    JOIN "Event" e ON e.id = r."eventId" AND e."organizationId" = r."organizationId"
    JOIN "Organization" o ON o.id = r."organizationId"
    JOIN "OrganizationMembership" m ON m."organizationId" = o.id
    LEFT JOIN "FiscalInvoiceEmission" i ON i."receiptId" = d."receiptId" AND i.environment = 'SANDBOX'
    WHERE r.id = ${scope.receiptId} AND r."eventId" = ${scope.eventId}
      AND o.status = 'ACTIVE' AND m."userId" = ${scope.userId} AND m.status = 'ACTIVE' AND m.role = 'OWNER'`;
  if (!row) throw new NotFoundException('Emissão fiscal indisponível.');
  const state = row.state ?? 'NOT_AUTHORIZED';
  return {
    environment: 'SANDBOX' as const,
    state,
    prepared: row.prepared,
    attempts: row.attempts ?? 0,
    lastTransitionAt: row.lastTransitionAt,
    recoveryRequired: row.claimExpired || row.state === 'UNKNOWN',
    // Documento fiscal só fica disponível após Autorizada no provedor Sandbox.
    documentIssuanceAvailable: state === 'ISSUED',
  };
}
