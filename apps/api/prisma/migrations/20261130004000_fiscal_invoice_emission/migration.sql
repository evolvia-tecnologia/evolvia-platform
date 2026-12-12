CREATE TABLE "FiscalInvoiceEmission" (
  "receiptId" TEXT PRIMARY KEY REFERENCES "FiscalReceiptDraft"("receiptId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "idempotencyKey" CHAR(64) NOT NULL UNIQUE CHECK ("idempotencyKey" ~ '^[0-9a-f]{64}$'),
  "environment" VARCHAR(20) NOT NULL CHECK ("environment" = 'SANDBOX'),
  "provider" VARCHAR(20) NOT NULL CHECK ("provider" IN ('enotas','notazz')),
  "state" VARCHAR(20) NOT NULL CHECK ("state" IN ('AUTHORIZED','SENDING','ISSUED','REJECTED','UNKNOWN','FAILED','CANCELLED')),
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 2),
  "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
  "authorizedByUserId" VARCHAR(128) NOT NULL,
  "authorizedAt" TIMESTAMPTZ(3) NOT NULL,
  "lastTransitionAt" TIMESTAMPTZ(3) NOT NULL,
  "claimUntil" TIMESTAMPTZ(3),
  "providerReference" VARCHAR(128),
  "lastReason" VARCHAR(64),
  CHECK (("state" = 'SENDING') = ("claimUntil" IS NOT NULL)),
  CHECK (("state" = 'ISSUED') = ("providerReference" IS NOT NULL)),
  CHECK ("providerReference" IS NULL OR length(btrim("providerReference")) > 0),
  CHECK ("state" <> 'AUTHORIZED' OR "attempts" = 0),
  CHECK ("state" <> 'SENDING' OR "attempts" > 0)
);
CREATE INDEX "FiscalInvoiceEmission_state_claimUntil_idx" ON "FiscalInvoiceEmission" ("state", "claimUntil");
