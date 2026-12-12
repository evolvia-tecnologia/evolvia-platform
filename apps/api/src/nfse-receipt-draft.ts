import type { Prisma } from '@prisma/client';
import { FiscalInvoicePolicyError, prepareFiscalInvoiceDraft, validateFiscalSetup, type FiscalSetup } from './nfse-draft-policy';

/** Server-only preview for a paid individual or grouped-order receipt. Fiscal setup comes from the caller's verified configuration. */
export async function previewFiscalReceipt(
  db: Pick<Prisma.TransactionClient, 'eventRegistrationPaymentReceipt'>,
  scope: { userId: string; organizationId: string; eventId: string; receiptId: string },
  setup: FiscalSetup,
) {
  if (!scope || [scope.userId, scope.organizationId, scope.eventId, scope.receiptId].some(
    value => typeof value !== 'string' || !value.trim(),
  )) throw new FiscalInvoicePolicyError('Recibo indisponível para preparação fiscal.');
  validateFiscalSetup(setup);
  const receipt = await db.eventRegistrationPaymentReceipt.findFirst({
    where: {
      id: scope.receiptId, organizationId: scope.organizationId, eventId: scope.eventId,
      reservation: { status: 'CONFIRMED', event: { organization: { memberships: { some: {
        userId: scope.userId, status: 'ACTIVE', role: 'OWNER',
      } } } } },
      OR: [
        { checkout: { status: 'PAID', paidAt: { not: null } } },
        { orderCheckout: { status: 'PAID', paidAt: { not: null } } },
      ],
    },
    select: {
      id: true, organizationId: true, eventId: true, reservationId: true, amountCents: true,
      checkout: { select: { amountCents: true, reservationId: true } },
      orderCheckout: {
        select: {
          amountCents: true,
          commissionLines: true,
          order: { select: { entries: { select: { reservationId: true } } } },
        },
      },
    },
  });
  if (!receipt) throw new FiscalInvoicePolicyError('Recibo indisponível para preparação fiscal.');

  if (receipt.checkout) {
    if (receipt.checkout.reservationId !== receipt.reservationId
      || receipt.checkout.amountCents !== receipt.amountCents) {
      throw new FiscalInvoicePolicyError('Recibo indisponível para preparação fiscal.');
    }
  } else if (receipt.orderCheckout) {
    const lines = receipt.orderCheckout.commissionLines;
    const matched = Array.isArray(lines) && lines.some((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const row = item as Record<string, unknown>;
      return row.reservationId === receipt.reservationId && row.buyerCents === receipt.amountCents;
    });
    const linked = receipt.orderCheckout.order.entries.some(
      (entry) => entry.reservationId === receipt.reservationId,
    );
    if (!matched || !linked) {
      throw new FiscalInvoicePolicyError('Recibo indisponível para preparação fiscal.');
    }
  } else {
    throw new FiscalInvoicePolicyError('Recibo indisponível para preparação fiscal.');
  }

  return prepareFiscalInvoiceDraft({
    ...setup, receiptId: receipt.id, eventId: receipt.eventId, organizationId: receipt.organizationId,
    reservationId: receipt.reservationId, amountCents: receipt.amountCents, currency: 'BRL', paymentStatus: 'CONFIRMED',
  });
}
