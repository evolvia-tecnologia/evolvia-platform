-- G6.8 — lastro do consentimento específico de comunicação com autores
-- científicos. Expansão ADITIVA: cria uma tabela nova e não altera, move nem
-- remove nada existente.
--
-- NÃO LIGA ENVIO NENHUM. A recusa de `event-communication-audience.service.ts`
-- para os públicos de autores continua intacta neste corte; esta tabela existe
-- para que a recusa possa, DEPOIS, ser trocada por uma conferência — não para
-- que ela caia agora.
--
-- Rollback sem perda: a tabela nasce vazia e nada a lê ou escreve, então
-- `DROP TABLE "EventAuthorCommunicationConsent";` é reversão completa enquanto
-- não houver linha. Depois que houver consentimento registrado, a reversão
-- correta é parar de ler a tabela e PRESERVÁ-LA: apagar consentimento é apagar
-- a base legal de quem o deu, e a revogação de alguém sumiria junto.
CREATE TABLE "EventAuthorCommunicationConsent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "personId" TEXT NOT NULL,
  "purpose" VARCHAR(40) NOT NULL,
  "grantedAt" TIMESTAMPTZ(6) NOT NULL,
  "revokedAt" TIMESTAMPTZ(6),
  "expiresAt" TIMESTAMPTZ(6),
  "source" VARCHAR(24) NOT NULL,
  "grantedByUserId" TEXT,
  "revokedByUserId" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "EventAuthorCommunicationConsent_pkey" PRIMARY KEY ("id"),
  -- Espelha COMMUNICATION_CONSENT_PURPOSES. Finalidade desconhecida não entra
  -- no banco; a política recusa a mesma coisa na outra ponta.
  CONSTRAINT "EventAuthorCommunicationConsent_purpose_check"
    CHECK ("purpose" IN ('EVENT_BULK_AUTHORS')),
  -- Procedência obrigatória e fechada: consentimento sem origem declarada não
  -- é verificável, e "veio de algum lugar" não é base legal.
  CONSTRAINT "EventAuthorCommunicationConsent_source_check"
    CHECK ("source" IN ('AUTHOR_PORTAL', 'OPERATOR', 'IMPORT')),
  -- Validade que termina antes de começar é dado impossível, não consentimento
  -- curto. O banco recusa em vez de deixar a política interpretar.
  CONSTRAINT "EventAuthorCommunicationConsent_expiry_check"
    CHECK ("expiresAt" IS NULL OR "expiresAt" > "grantedAt")
);

-- A invariante de que `registros_conflitantes` depende. Com ela, dois
-- registros para o mesmo titular e a mesma finalidade no mesmo escopo são
-- inalcançáveis pelo banco: a segunda inserção falha. A recusa equivalente na
-- política NÃO sai, porque ela também decide sobre registros que não vieram
-- daqui (importação, fixture, cache).
CREATE UNIQUE INDEX "EventAuthorCommunicationConsent_person_purpose_key"
  ON "EventAuthorCommunicationConsent" ("organizationId", "eventId", "personId", "purpose");

-- Consulta quente da prévia e do despacho: todos os consentimentos de uma
-- finalidade dentro de um evento, já isolados por organização.
CREATE INDEX "EventAuthorCommunicationConsent_scope_purpose_idx"
  ON "EventAuthorCommunicationConsent" ("organizationId", "eventId", "purpose");
