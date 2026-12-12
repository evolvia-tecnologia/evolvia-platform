-- Nullable for existing reservations and backwards-compatible deployment.
ALTER TABLE "EventRegistrationReservation" ADD COLUMN "compactCredentialAlias" VARCHAR(32);
ALTER TABLE "EventRegistrationReservation" ADD CONSTRAINT "registration_compact_credential_shape"
  CHECK ("compactCredentialAlias" IS NULL OR ("compactCredentialAlias" ~ '^92[0-9]{30}$'
    AND substring("compactCredentialAlias" from 3) COLLATE "C" <= '079228162514264337593543950335'));
CREATE UNIQUE INDEX "registration_compact_credential_scope_key"
  ON "EventRegistrationReservation"("organizationId", "eventId", "compactCredentialAlias");
