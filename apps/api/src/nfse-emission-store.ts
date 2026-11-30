import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import { authorizeEmission, decideRetry, decideTransition, expiredClaim, type EmissionState } from './nfse-emission-engine';
import { lockEligibleFiscalDraft } from './nfse-sandbox-preparation';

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
  if (!draft.sandboxPreparedAt || !draft.sandboxProvider ||
      process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER !== draft.sandboxProvider ||
      process.env.EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID !== draft.organizationId ||
      process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY !== draft.municipalityIbgeCode) {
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

/** Internal only. No HTTP route or provider adapter is enabled by this store. */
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
