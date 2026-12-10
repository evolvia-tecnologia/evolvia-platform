-- Expand: recibo fiscal também pode nascer de checkout agrupado (G2.10 → G2.14).
-- checkoutId permanece para o caminho individual; orderCheckoutId é o XOR agrupado.
-- Sem backfill: pedidos PAID históricos sem snapshot continuam inelegíveis até nova conciliação.

ALTER TABLE "EventRegistrationOrderCheckout"
  ADD COLUMN "sellerSnapshot" JSONB,
  ADD COLUMN "commissionLines" JSONB;

ALTER TABLE "EventRegistrationPaymentReceipt"
  ALTER COLUMN "checkoutId" DROP NOT NULL;

ALTER TABLE "EventRegistrationPaymentReceipt"
  ADD COLUMN "orderCheckoutId" TEXT;

ALTER TABLE "EventRegistrationPaymentReceipt"
  ADD CONSTRAINT "EventRegistrationPaymentReceipt_checkout_xor_check"
  CHECK (
    ("checkoutId" IS NOT NULL AND "orderCheckoutId" IS NULL)
    OR ("checkoutId" IS NULL AND "orderCheckoutId" IS NOT NULL)
  );

CREATE UNIQUE INDEX "EventRegistrationPaymentReceipt_orderCheckoutId_reservationId_key"
  ON "EventRegistrationPaymentReceipt"("orderCheckoutId", "reservationId");

CREATE UNIQUE INDEX "EventRegistrationPaymentReceipt_orderCheckoutId_eventId_organizationId_reservationId_key"
  ON "EventRegistrationPaymentReceipt"("orderCheckoutId", "eventId", "organizationId", "reservationId");

ALTER TABLE "EventRegistrationPaymentReceipt"
  ADD CONSTRAINT "EventRegistrationPaymentReceipt_orderCheckoutId_eventId_organizationId_fkey"
  FOREIGN KEY ("orderCheckoutId", "eventId", "organizationId")
  REFERENCES "EventRegistrationOrderCheckout"("id", "eventId", "organizationId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
