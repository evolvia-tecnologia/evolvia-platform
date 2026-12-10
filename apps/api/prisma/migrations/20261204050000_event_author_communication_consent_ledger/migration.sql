-- G6.8 — razão append-only do consentimento de comunicação com autores
-- científicos. Expansão ADITIVA: cria uma tabela nova e não altera, move nem
-- remove nada existente, incluindo a tabela de estado vigente criada em
-- 20261203220000_event_author_communication_consent.
--
-- NÃO LIGA ENVIO NENHUM. A recusa de `event-communication-audience.service.ts`
-- para os públicos de autores continua intacta neste corte.
--
-- POR QUE EXISTE: a tabela de estado vigente tem uma linha por titular e
-- finalidade, então reconceder depois de revogar sobrescreve `grantedAt`, limpa
-- `revokedAt` e PERDE o instante da revogação anterior. Consentimento sem
-- histórico não se demonstra. Esta tabela guarda o que aconteceu; a outra,
-- o que vale agora.
--
-- Rollback sem perda: a tabela nasce vazia e nada a lê ou escreve, então
-- `DROP TABLE "EventAuthorCommunicationConsentEvent";` é reversão completa
-- enquanto não houver linha. Depois que houver histórico, a reversão correta é
-- parar de ler a tabela e PRESERVÁ-LA — apagar a razão apaga a prova de quem
-- revogou, que é exatamente a prova que mais importa.
CREATE TABLE "EventAuthorCommunicationConsentEvent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "personId" TEXT NOT NULL,
  "purpose" VARCHAR(40) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "source" VARCHAR(24) NOT NULL,
  "occurredAt" TIMESTAMPTZ(6) NOT NULL,
  "expiresAt" TIMESTAMPTZ(6),
  "actorUserId" TEXT,
  "reason" VARCHAR(200),
  "recordedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EventAuthorCommunicationConsentEvent_pkey" PRIMARY KEY ("id"),
  -- Espelha COMMUNICATION_CONSENT_PURPOSES, igual à tabela de estado vigente.
  CONSTRAINT "EventAuthorCommunicationConsentEvent_purpose_check"
    CHECK ("purpose" IN ('EVENT_BULK_AUTHORS')),
  -- Espelha CONSENT_LEDGER_KINDS. Tipo desconhecido não entra no banco, e a
  -- política recusa a mesma coisa na outra ponta, por `registros_conflitantes`:
  -- entrada que não se sabe interpretar não pode ser ignorada, porque pode ser
  -- justamente a revogação.
  CONSTRAINT "EventAuthorCommunicationConsentEvent_kind_check"
    CHECK ("kind" IN ('GRANTED', 'REVOKED')),
  -- Procedência obrigatória e fechada, nos dois sentidos da ação: "veio de
  -- algum lugar" não é base legal, e revogação também tem origem.
  CONSTRAINT "EventAuthorCommunicationConsentEvent_source_check"
    CHECK ("source" IN ('AUTHOR_PORTAL', 'OPERATOR', 'IMPORT')),
  -- Validade só existe em concessão. Revogação com validade seria duas
  -- afirmações contraditórias na mesma linha.
  CONSTRAINT "EventAuthorCommunicationConsentEvent_expiry_kind_check"
    CHECK ("kind" = 'GRANTED' OR "expiresAt" IS NULL),
  -- Validade que termina antes de começar é dado impossível.
  CONSTRAINT "EventAuthorCommunicationConsentEvent_expiry_check"
    CHECK ("expiresAt" IS NULL OR "expiresAt" > "occurredAt")
);

-- SEM índice único, de propósito, como em "EventOperatorGrantEvent": duas
-- entradas idênticas são legítimas numa razão append-only. O que não se
-- tolera é ambiguidade de ORDEM, e isso a política recusa — GRANTED e REVOKED
-- no mesmo instante negam, porque a ordem do SELECT decidiria.

-- Leitura de auditoria: tudo o que aconteceu num evento, em ordem de tempo,
-- já isolado por organização.
CREATE INDEX "EventAuthorCommunicationConsentEvent_scope_time_idx"
  ON "EventAuthorCommunicationConsentEvent" ("organizationId", "eventId", "occurredAt");

-- Reconstrução do estado de UM titular numa finalidade, que é o que
-- projectConsentFromLedger() consome.
CREATE INDEX "EventAuthorCommunicationConsentEvent_titular_idx"
  ON "EventAuthorCommunicationConsentEvent" ("organizationId", "eventId", "personId", "purpose", "occurredAt");
