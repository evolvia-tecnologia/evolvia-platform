import { ConflictException } from '@nestjs/common';
import type { PrismaService } from './prisma.service';
import { RegistrationReservationStatus } from '@prisma/client';
import { compactCredentialAlias, isCompactCredentialAlias } from './compact-credential-policy';
import { verifyCredentialScan } from './check-in-policy';

type Scope = { eventId: string; organizationId: string };
type Store = Pick<PrismaService, 'eventRegistrationReservation'>;

export async function ensureCompactCredential(store: Store, scope: Scope, reservationId: string, secret: string): Promise<string> {
  const where = { ...scope, id: reservationId, status: RegistrationReservationStatus.CONFIRMED };
  const existing = await store.eventRegistrationReservation.findFirst({ where, select: { compactCredentialAlias: true } });
  if (!existing) throw new ConflictException('Inscrição não confirmada.');
  if (isCompactCredentialAlias(existing.compactCredentialAlias)) return existing.compactCredentialAlias;
  if (existing.compactCredentialAlias !== null) throw new ConflictException('Credencial indisponível.');
  const alias = compactCredentialAlias(scope.eventId, scope.organizationId, reservationId, secret);
  await store.eventRegistrationReservation.updateMany({
    where: { ...where, compactCredentialAlias: null },
    data: { compactCredentialAlias: alias },
  });
  const winner = await store.eventRegistrationReservation.findFirst({ where, select: { compactCredentialAlias: true } });
  if (!isCompactCredentialAlias(winner?.compactCredentialAlias)) throw new ConflictException('Credencial indisponível.');
  return winner.compactCredentialAlias;
}

export async function resolveCredentialScan(store: Store, scope: Scope, value: unknown, secret: string): Promise<string | null> {
  const code = typeof value === 'string' ? value.trim() : value;
  if (!isCompactCredentialAlias(code)) return verifyCredentialScan(scope.eventId, value, secret);
  const match = await store.eventRegistrationReservation.findFirst({
    where: { ...scope, compactCredentialAlias: code, status: RegistrationReservationStatus.CONFIRMED },
    select: { id: true },
  });
  return match?.id ?? null;
}
