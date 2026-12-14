import { Prisma } from '@prisma/client';
import { ModeracaoBloqueouError, revalidarModeracao } from './platform-moderation-enforcement';

type Scope = { reservationId: string; eventId: string; organizationId: string };
type DayScope = Scope & { day: Date };
type CheckInRow = {
  eventId: string;
  organizationId: string;
  checkedInAt: Date;
  reversedAt: Date | null;
  reversalReason: string | null;
};

export class CheckInRecordError extends Error {
  constructor(readonly code: 'SCOPE' | 'ABSENT' | 'STOCK' | 'SIZE' | 'SIZE_CHANGE' | 'ALREADY' | 'MODERATION') {
    super(code);
    this.name = 'CheckInRecordError';
  }
}

export type MaterialSizeRequest = {
  sizeId: string;
  requestedLabel: string | null;
  confirmSizeChange: boolean;
};

type LockedSize = { id: string; label: string; stockQuantity: number; active: boolean };

async function lockKitSize(
  tx: Prisma.TransactionClient,
  scope: Scope,
  sizeId: string,
): Promise<LockedSize> {
  const rows = await tx.$queryRaw<LockedSize[]>`
    SELECT "id", "label", "stockQuantity", "active"
    FROM "EventKitSize"
    WHERE "id" = ${sizeId}
      AND "eventId" = ${scope.eventId}
      AND "organizationId" = ${scope.organizationId}
    FOR UPDATE
  `;
  const size = rows[0];
  if (!size) throw new CheckInRecordError('SIZE');
  return size;
}

async function activeDeliveries(
  tx: Prisma.TransactionClient,
  scope: Scope,
  sizeId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ total: number }>>`
    SELECT COUNT(*)::int AS total
    FROM "EventMaterialDelivery"
    WHERE "sizeId" = ${sizeId}
      AND "eventId" = ${scope.eventId}
      AND "organizationId" = ${scope.organizationId}
      AND "reversedAt" IS NULL
  `;
  return Number(rows[0]?.total ?? 0);
}

/**
 * O ponto único por onde a moderação barra o registro de presença (#691).
 *
 * Por que AQUI e não em cada serviço: `recordCheckIn`, `recordMaterial` e
 * `recordDayPresence` são o único caminho de escrita de presença do produto, e
 * têm três chamadores — o balcão, o check-in por credencial e a catraca. Guarda
 * em cada chamador é guarda que o próximo chamador esquece; guarda aqui é
 * propriedade da escrita, e um chamador novo a herda sem saber que ela existe.
 *
 * Isto não é redundância do guard do balcão. Antes de 12/12/2026 estes três
 * caminhos eram barrados de raspão, porque todos exigiam
 * `Event.status = PUBLISHED` e a suspensão tirava o evento de lá. Com a
 * moderação em estado próprio, `Event.status` não é mais escrito — e
 * `check-in.service.ts` e `turnstile.service.ts` voltariam a registrar presença
 * em evento suspenso. Esta função é o que fecha isso.
 *
 * Os estornos também passam por aqui, de propósito: durante uma apuração, a
 * presença registrada é prova, e desfazê-la é operação de balcão como qualquer
 * outra.
 *
 * Converte para `CheckInRecordError` em vez de deixar passar
 * `ModeracaoBloqueouError`, porque `event-desk.service.ts` já traduz
 * `CheckInRecordError` desconhecido para o mesmo "Evento não encontrado." do
 * guard — a resposta não pode contar que há moderação em curso. Erro de leitura
 * do banco sobe intacto: escrever sem saber se o evento está barrado é pior que
 * falhar.
 */
async function exigirModeracaoLiberada(tx: Prisma.TransactionClient, scope: Scope): Promise<void> {
  try {
    // Read Committed do check-in: trava Event (mesmo lock de aplicarPlano) e
    // só então relê — fecha o TOCTOU. Não omitir a trava aqui: turnstile e
    // check-in por credencial passam só por este ponto, sem revalidarBalcao.
    await revalidarModeracao(tx, scope.eventId, 'acesso_operacional', { travarEvento: true });
  } catch (error) {
    if (error instanceof ModeracaoBloqueouError) throw new CheckInRecordError('MODERATION');
    throw error;
  }
}

export function activeCheckedInAt(row: { checkedInAt: Date; reversedAt: Date | null } | null | undefined): string | null {
  if (!row || row.reversedAt) return null;
  return row.checkedInAt.toISOString();
}

export function activeDeliveredAt(row: { deliveredAt: Date; reversedAt: Date | null } | null | undefined): string | null {
  if (!row || row.reversedAt) return null;
  return row.deliveredAt.toISOString();
}

function sameScope(row: { eventId: string; organizationId: string }, scope: Scope) {
  return row.eventId === scope.eventId && row.organizationId === scope.organizationId;
}

async function audit(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string | null,
  action: string,
  metadata: Prisma.InputJsonObject,
) {
  await tx.auditLog.create({
    data: {
      organizationId: scope.organizationId,
      eventId: scope.eventId,
      actorUserId,
      action,
      entityType: 'EventRegistrationReservation',
      entityId: scope.reservationId,
      metadata,
    },
  });
}

export async function recordCheckIn(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string | null,
  metadata: Prisma.InputJsonObject,
  repeatedAction?: string,
): Promise<{ checkedInAt: Date; alreadyCheckedIn: boolean; restored: boolean }> {
  await exigirModeracaoLiberada(tx, scope);
  const existing = await tx.eventRegistrationCheckIn.findUnique({
    where: { reservationId: scope.reservationId },
    select: { eventId: true, organizationId: true, checkedInAt: true, reversedAt: true, reversalReason: true },
  });
  if (existing && !sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  if (existing && !existing.reversedAt) {
    if (repeatedAction) {
      await audit(tx, scope, actorUserId, repeatedAction, { ...metadata, checkedInAt: existing.checkedInAt.toISOString() });
    }
    return { checkedInAt: existing.checkedInAt, alreadyCheckedIn: true, restored: false };
  }
  const checkedInAt = new Date();
  if (existing?.reversedAt) return restoreCheckIn(tx, scope, actorUserId, metadata, existing, checkedInAt);
  try {
    await tx.eventRegistrationCheckIn.create({ data: { ...scope, actorUserId, checkedInAt } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    const raced = await tx.eventRegistrationCheckIn.findUnique({
      where: { reservationId: scope.reservationId },
      select: { eventId: true, organizationId: true, checkedInAt: true, reversedAt: true },
    });
    if (!raced || !sameScope(raced, scope) || raced.reversedAt) throw error;
    return { checkedInAt: raced.checkedInAt, alreadyCheckedIn: true, restored: false };
  }
  await audit(tx, scope, actorUserId, 'registration.checked_in', { ...metadata, checkedInAt: checkedInAt.toISOString() });
  return { checkedInAt, alreadyCheckedIn: false, restored: false };
}

async function restoreCheckIn(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string | null,
  metadata: Prisma.InputJsonObject,
  existing: CheckInRow,
  checkedInAt: Date,
) {
  await tx.eventRegistrationCheckIn.update({
    where: { reservationId: scope.reservationId },
    data: { checkedInAt, actorUserId, reversedAt: null, reversedByUserId: null, reversalReason: null },
  });
  await audit(tx, scope, actorUserId, 'registration.checked_in_restored', {
    ...metadata,
    checkedInAt: checkedInAt.toISOString(),
    previousReversedAt: existing.reversedAt!.toISOString(),
    previousReason: existing.reversalReason,
  });
  return { checkedInAt, alreadyCheckedIn: false, restored: true };
}

export async function reverseCheckIn(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string,
  reason: string,
): Promise<{ reversedAt: Date; checkedInAt: Date }> {
  await exigirModeracaoLiberada(tx, scope);
  const existing = await tx.eventRegistrationCheckIn.findUnique({
    where: { reservationId: scope.reservationId },
    select: { eventId: true, organizationId: true, checkedInAt: true, reversedAt: true },
  });
  if (!existing || existing.reversedAt) throw new CheckInRecordError('ABSENT');
  if (!sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  const reversedAt = new Date();
  await tx.eventRegistrationCheckIn.update({
    where: { reservationId: scope.reservationId },
    data: { reversedAt, reversedByUserId: actorUserId, reversalReason: reason },
  });
  await audit(tx, scope, actorUserId, 'registration.check_in_reversed', {
    reason,
    reversedAt: reversedAt.toISOString(),
    checkedInAt: existing.checkedInAt.toISOString(),
  });
  return { reversedAt, checkedInAt: existing.checkedInAt };
}

const materialSelect = {
  eventId: true,
  organizationId: true,
  deliveredAt: true,
  reversedAt: true,
  reversalReason: true,
  sizeId: true,
} as const;

export async function recordMaterial(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string,
  request?: MaterialSizeRequest,
): Promise<{ deliveredAt: Date; alreadyDelivered: boolean; restored: boolean; sizeLabel: string | null; sizeChangeConfirmed: boolean }> {
  await exigirModeracaoLiberada(tx, scope);
  if (request) return recordSizedMaterial(tx, scope, actorUserId, request);
  const existing = await tx.eventMaterialDelivery.findUnique({
    where: { reservationId: scope.reservationId },
    select: materialSelect,
  });
  if (existing && !sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  if (existing && !existing.reversedAt) {
    return { deliveredAt: existing.deliveredAt, alreadyDelivered: true, restored: false, sizeLabel: null, sizeChangeConfirmed: false };
  }
  const deliveredAt = new Date();
  if (existing?.reversedAt) {
    await tx.eventMaterialDelivery.update({
      where: { reservationId: scope.reservationId },
      data: {
        deliveredAt,
        actorUserId,
        reversedAt: null,
        reversedByUserId: null,
        reversalReason: null,
        sizeId: null,
        requestedSizeLabel: null,
        sizeChangeConfirmed: false,
      },
    });
    await audit(tx, scope, actorUserId, 'registration.material_restored', {
      deliveredAt: deliveredAt.toISOString(),
      previousReversedAt: existing.reversedAt.toISOString(),
      previousReason: existing.reversalReason,
    });
    return { deliveredAt, alreadyDelivered: false, restored: true, sizeLabel: null, sizeChangeConfirmed: false };
  }
  try {
    await tx.eventMaterialDelivery.create({ data: { ...scope, actorUserId, deliveredAt } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    const raced = await tx.eventMaterialDelivery.findUnique({
      where: { reservationId: scope.reservationId },
      select: materialSelect,
    });
    if (!raced || !sameScope(raced, scope) || raced.reversedAt) throw error;
    return { deliveredAt: raced.deliveredAt, alreadyDelivered: true, restored: false, sizeLabel: null, sizeChangeConfirmed: false };
  }
  await audit(tx, scope, actorUserId, 'registration.material_delivered', { deliveredAt: deliveredAt.toISOString() });
  return { deliveredAt, alreadyDelivered: false, restored: false, sizeLabel: null, sizeChangeConfirmed: false };
}

async function recordSizedMaterial(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string,
  request: MaterialSizeRequest,
): Promise<{ deliveredAt: Date; alreadyDelivered: boolean; restored: boolean; sizeLabel: string | null; sizeChangeConfirmed: boolean }> {
  const size = await lockKitSize(tx, scope, request.sizeId);
  if (!size.active) throw new CheckInRecordError('SIZE');
  const changed = Boolean(request.requestedLabel && request.requestedLabel !== size.label);
  if (changed && !request.confirmSizeChange) throw new CheckInRecordError('SIZE_CHANGE');
  const sizeChangeConfirmed = changed;
  const existing = await tx.eventMaterialDelivery.findUnique({
    where: { reservationId: scope.reservationId },
    select: materialSelect,
  });
  if (existing && !sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  if (existing && !existing.reversedAt) {
    if (existing.sizeId !== size.id) throw new CheckInRecordError('ALREADY');
    return { deliveredAt: existing.deliveredAt, alreadyDelivered: true, restored: false, sizeLabel: size.label, sizeChangeConfirmed };
  }
  const used = await activeDeliveries(tx, scope, size.id);
  if (used >= size.stockQuantity) throw new CheckInRecordError('STOCK');
  const deliveredAt = new Date();
  const data = {
    deliveredAt,
    actorUserId,
    sizeId: size.id,
    requestedSizeLabel: request.requestedLabel,
    sizeChangeConfirmed,
    reversedAt: null,
    reversedByUserId: null,
    reversalReason: null,
  };
  if (existing?.reversedAt) {
    await tx.eventMaterialDelivery.update({ where: { reservationId: scope.reservationId }, data });
    await audit(tx, scope, actorUserId, 'registration.material_restored', {
      deliveredAt: deliveredAt.toISOString(),
      previousReversedAt: existing.reversedAt.toISOString(),
      previousReason: existing.reversalReason,
      sizeId: size.id,
      sizeLabel: size.label,
      ...(request.requestedLabel ? { requestedSizeLabel: request.requestedLabel } : {}),
      sizeChangeConfirmed,
    });
    return { deliveredAt, alreadyDelivered: false, restored: true, sizeLabel: size.label, sizeChangeConfirmed };
  }
  try {
    await tx.eventMaterialDelivery.create({ data: { ...scope, ...data } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    const raced = await tx.eventMaterialDelivery.findUnique({
      where: { reservationId: scope.reservationId },
      select: materialSelect,
    });
    if (!raced || !sameScope(raced, scope) || raced.reversedAt || raced.sizeId !== size.id) throw error;
    return { deliveredAt: raced.deliveredAt, alreadyDelivered: true, restored: false, sizeLabel: size.label, sizeChangeConfirmed };
  }
  await audit(tx, scope, actorUserId, 'registration.material_delivered', {
    deliveredAt: deliveredAt.toISOString(),
    sizeId: size.id,
    sizeLabel: size.label,
    ...(request.requestedLabel ? { requestedSizeLabel: request.requestedLabel } : {}),
    sizeChangeConfirmed,
  });
  return { deliveredAt, alreadyDelivered: false, restored: false, sizeLabel: size.label, sizeChangeConfirmed };
}

export async function reverseMaterial(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorUserId: string,
  reason: string,
): Promise<{ reversedAt: Date }> {
  await exigirModeracaoLiberada(tx, scope);
  const read = () => tx.eventMaterialDelivery.findUnique({
    where: { reservationId: scope.reservationId },
    select: materialSelect,
  });
  let existing = await read();
  if (!existing || existing.reversedAt) throw new CheckInRecordError('ABSENT');
  if (!sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  if (existing.sizeId) {
    await lockKitSize(tx, scope, existing.sizeId);
    existing = await read();
    if (!existing || existing.reversedAt) throw new CheckInRecordError('ABSENT');
    if (!sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  }
  const reversedAt = new Date();
  await tx.eventMaterialDelivery.update({
    where: { reservationId: scope.reservationId },
    data: { reversedAt, reversedByUserId: actorUserId, reversalReason: reason },
  });
  await audit(tx, scope, actorUserId, 'registration.material_reversed', {
    reason,
    reversedAt: reversedAt.toISOString(),
    deliveredAt: existing.deliveredAt.toISOString(),
    ...(existing.sizeId ? { sizeId: existing.sizeId } : {}),
  });
  return { reversedAt };
}

export async function recordDayPresence(
  tx: Prisma.TransactionClient,
  scope: DayScope,
  actorUserId: string,
): Promise<{ recordedAt: Date; alreadyRecorded: boolean; restored: boolean }> {
  await exigirModeracaoLiberada(tx, scope);
  const existing = await tx.eventDayPresence.findUnique({
    where: { reservationId_day: { reservationId: scope.reservationId, day: scope.day } },
    select: { eventId: true, organizationId: true, recordedAt: true, reversedAt: true, reversalReason: true },
  });
  if (existing && !sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  if (existing && !existing.reversedAt) return { recordedAt: existing.recordedAt, alreadyRecorded: true, restored: false };
  const recordedAt = new Date();
  const day = scope.day.toISOString().slice(0, 10);
  if (existing?.reversedAt) {
    await tx.eventDayPresence.update({
      where: { reservationId_day: { reservationId: scope.reservationId, day: scope.day } },
      data: { recordedAt, actorUserId, reversedAt: null, reversedByUserId: null, reversalReason: null },
    });
    await audit(tx, scope, actorUserId, 'registration.day_presence_restored', {
      day,
      recordedAt: recordedAt.toISOString(),
      previousReversedAt: existing.reversedAt.toISOString(),
      previousReason: existing.reversalReason,
    });
    return { recordedAt, alreadyRecorded: false, restored: true };
  }
  try {
    await tx.eventDayPresence.create({
      data: { ...scope, actorUserId, recordedAt },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    const raced = await tx.eventDayPresence.findUnique({
      where: { reservationId_day: { reservationId: scope.reservationId, day: scope.day } },
      select: { eventId: true, organizationId: true, recordedAt: true, reversedAt: true },
    });
    if (!raced || !sameScope(raced, scope) || raced.reversedAt) throw error;
    return { recordedAt: raced.recordedAt, alreadyRecorded: true, restored: false };
  }
  await audit(tx, scope, actorUserId, 'registration.day_presence_recorded', { day, recordedAt: recordedAt.toISOString() });
  return { recordedAt, alreadyRecorded: false, restored: false };
}

export async function reverseDayPresence(
  tx: Prisma.TransactionClient,
  scope: DayScope,
  actorUserId: string,
  reason: string,
): Promise<{ reversedAt: Date }> {
  await exigirModeracaoLiberada(tx, scope);
  const existing = await tx.eventDayPresence.findUnique({
    where: { reservationId_day: { reservationId: scope.reservationId, day: scope.day } },
    select: { eventId: true, organizationId: true, recordedAt: true, reversedAt: true },
  });
  if (!existing || existing.reversedAt) throw new CheckInRecordError('ABSENT');
  if (!sameScope(existing, scope)) throw new CheckInRecordError('SCOPE');
  const reversedAt = new Date();
  await tx.eventDayPresence.update({
    where: { reservationId_day: { reservationId: scope.reservationId, day: scope.day } },
    data: { reversedAt, reversedByUserId: actorUserId, reversalReason: reason },
  });
  await audit(tx, scope, actorUserId, 'registration.day_presence_reversed', {
    day: scope.day.toISOString().slice(0, 10),
    reason,
    reversedAt: reversedAt.toISOString(),
    recordedAt: existing.recordedAt.toISOString(),
  });
  return { reversedAt };
}
