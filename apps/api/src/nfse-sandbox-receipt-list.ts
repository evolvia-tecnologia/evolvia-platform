/**
 * Lista mínima de recibos elegíveis à jornada NFS-e Sandbox.
 * Somente OWNER ativo; DTO sem PII do pagador/tomador.
 */
import { NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { buildSandboxFiscalRegistry } from './nfse-sandbox-registry';

type Row = {
  id: string;
  number: string;
  amountCents: number;
  paidAt: Date;
  draftReady: boolean;
  prepared: boolean;
  emissionState: string | null;
};

export async function listSandboxFiscalReceipts(
  db: Pick<PrismaClient, '$queryRaw'>,
  userId: string,
  eventId: string,
) {
  if (!userId?.trim() || !eventId?.trim()) throw new NotFoundException('Recibos fiscais indisponíveis.');

  const [scope] = await db.$queryRaw<Array<{ organizationId: string }>>`
    SELECT e."organizationId"
    FROM "Event" e
    JOIN "Organization" o ON o.id = e."organizationId"
    JOIN "OrganizationMembership" m ON m."organizationId" = o.id
    WHERE e.id = ${eventId}
      AND o.status = 'ACTIVE'
      AND m."userId" = ${userId}
      AND m.status = 'ACTIVE'
      AND m.role = 'OWNER'
    LIMIT 1`;
  if (!scope?.organizationId) throw new NotFoundException('Recibos fiscais indisponíveis.');

  const rows = await db.$queryRaw<Row[]>`
    SELECT r.id, r.number, r."amountCents", r."paidAt",
      (d."receiptId" IS NOT NULL) AS "draftReady",
      (d."sandboxPreparedAt" IS NOT NULL AND d."sandboxProvider" IS NOT NULL) AS prepared,
      i.state AS "emissionState"
    FROM "EventRegistrationPaymentReceipt" r
    JOIN "EventRegistrationReservation" s ON s.id = r."reservationId"
      AND s."organizationId" = r."organizationId"
      AND s."eventId" = r."eventId"
    LEFT JOIN "EventRegistrationCheckout" c ON c.id = r."checkoutId"
      AND c."reservationId" = r."reservationId"
      AND c."organizationId" = r."organizationId"
      AND c."eventId" = r."eventId"
      AND c."amountCents" = r."amountCents"
      AND c.status = 'PAID'
      AND c."paidAt" IS NOT NULL
    LEFT JOIN "EventRegistrationOrderCheckout" oc ON oc.id = r."orderCheckoutId"
      AND oc."organizationId" = r."organizationId"
      AND oc."eventId" = r."eventId"
      AND oc.status = 'PAID'
      AND oc."paidAt" IS NOT NULL
    LEFT JOIN "EventRegistrationOrderEntry" oe ON oe."orderId" = oc."orderId"
      AND oe."reservationId" = r."reservationId"
      AND oe."organizationId" = r."organizationId"
      AND oe."eventId" = r."eventId"
    LEFT JOIN "FiscalReceiptDraft" d ON d."receiptId" = r.id AND d."issuerId" = r."organizationId"
    LEFT JOIN "FiscalInvoiceEmission" i ON i."receiptId" = r.id AND i.environment = 'SANDBOX'
    WHERE r."eventId" = ${eventId}
      AND r."organizationId" = ${scope.organizationId}
      AND s.status = 'CONFIRMED'
      AND (
        c.id IS NOT NULL
        OR (oc.id IS NOT NULL AND oe.id IS NOT NULL)
      )
    ORDER BY r."paidAt" DESC, r.id DESC
    LIMIT 50`;

  if (!rows) throw new NotFoundException('Recibos fiscais indisponíveis.');

  return {
    environment: 'SANDBOX' as const,
    transportAvailable: buildSandboxFiscalRegistry(db).length > 0,
    items: rows.map((row) => ({
      id: row.id,
      number: row.number,
      amountCents: row.amountCents,
      paidAt: row.paidAt.toISOString(),
      draftReady: row.draftReady,
      prepared: row.prepared,
      emissionState: row.emissionState,
      documentIssuanceAvailable: row.emissionState === 'ISSUED',
    })),
  };
}
