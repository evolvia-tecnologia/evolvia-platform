-- Moderação de eventos pela plataforma (#665).
-- Aditiva: nenhuma tabela existente é alterada, nenhum dado é reescrito.
--
-- Decisão arquitetural de 12/12/2026 (fundador): `Event.status` representa só
-- o ciclo de vida operacional do evento, e a moderação administrativa tem
-- estado próprio e NÃO escreve `Event.status`. Por isso esta migration não
-- guarda fotografia do status: não há escrita a desfazer. A trilha registra o
-- status OBSERVADO no momento da moderação, que é fato de auditoria, e não um
-- par antes/depois — não existe depois diferente do antes.
--
-- Esta migration nunca foi aplicada em ambiente algum: ela vive só na branch
-- da #691, e `apps/api/src` na develop não tem arquivo de moderação. Alterá-la
-- aqui não exige reparo de dados.
-- Evento sem linha em "PlatformEventModeration" continua se comportando como
-- antes, o que torna esta migration inofensiva para o que já está no ar.

CREATE TYPE "PlatformModerationState" AS ENUM ('ATIVO', 'SUSPENSO', 'REMOVIDO');
CREATE TYPE "PlatformModerationAction" AS ENUM ('SUSPENDER', 'LIBERAR', 'REMOVER', 'RESTAURAR');
CREATE TYPE "PlatformModerationClass" AS ENUM (
  'FRAUDE_SUSPEITA', 'VIOLACAO_DE_REGRA', 'CONDUTA',
  'ORDEM_JUDICIAL', 'PEDIDO_DO_ORGANIZADOR', 'OUTRO'
);

CREATE TABLE "PlatformEventModeration" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "organizationId" VARCHAR(64) NOT NULL,
  "state" "PlatformModerationState" NOT NULL DEFAULT 'ATIVO',
  "previousState" "PlatformModerationState",
  "lastAction" "PlatformModerationAction",
  "lastClassification" "PlatformModerationClass",
  "lastReason" VARCHAR(200) NOT NULL DEFAULT '',
  "lastCaseRef" VARCHAR(64) NOT NULL DEFAULT '',
  "lastActorUserId" VARCHAR(64) NOT NULL DEFAULT '',
  "lastApproverUserId" VARCHAR(64) NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformEventModeration_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlatformEventModeration_eventId_key" ON "PlatformEventModeration"("eventId");
CREATE INDEX "PlatformEventModeration_state_updatedAt_idx" ON "PlatformEventModeration"("state", "updatedAt");
CREATE INDEX "PlatformEventModeration_organizationId_state_idx" ON "PlatformEventModeration"("organizationId", "state");

-- As duas CHECK de fotografia saíram com a coluna. Elas garantiam que
-- "liberar" sempre teria para onde voltar; com a moderação em estado próprio,
-- liberar não devolve nada — só deixa de barrar —, então a invariante que elas
-- protegiam deixou de existir em vez de ficar mais frouxa.

CREATE TABLE "PlatformEventModerationEvent" (
  "id" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "organizationId" VARCHAR(64) NOT NULL,
  "action" "PlatformModerationAction" NOT NULL,
  "fromState" "PlatformModerationState" NOT NULL,
  "toState" "PlatformModerationState" NOT NULL,
  -- Status OBSERVADO, não par antes/depois: a moderação não altera
  -- `Event.status`, então um "depois" diferente do "antes" só poderia mentir.
  -- O que a auditoria precisa saber é em que ponto do ciclo de vida o evento
  -- estava quando foi moderado.
  "eventStatusObserved" VARCHAR(32) NOT NULL,
  "classification" "PlatformModerationClass" NOT NULL,
  "reason" VARCHAR(200) NOT NULL,
  "caseRef" VARCHAR(64) NOT NULL,
  -- VARCHAR(64) para acompanhar "approverUserId" aqui e "lastActorUserId" na
  -- tabela irmã. Era TEXT, e a inconsistência foi apontada na revisão da #691.
  -- O limite é seguro e medido: cuid tem 25 caracteres e o ator sistêmico
  -- "sistema:bootstrap-master" tem 24, com teste exigindo margem. Não há ganho
  -- de armazenamento — pg_column_size do mesmo valor é idêntico em text e em
  -- varchar(64) —, o ganho é consistência e limite explícito.
  "actorUserId" VARCHAR(64) NOT NULL,
  "approverUserId" VARCHAR(64) NOT NULL DEFAULT '',
  "correlationId" VARCHAR(64) NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformEventModerationEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlatformEventModerationEvent_eventId_occurredAt_idx" ON "PlatformEventModerationEvent"("eventId", "occurredAt");
CREATE INDEX "PlatformEventModerationEvent_occurredAt_idx" ON "PlatformEventModerationEvent"("occurredAt");
CREATE INDEX "PlatformEventModerationEvent_action_occurredAt_idx" ON "PlatformEventModerationEvent"("action", "occurredAt");

-- Remover exige segunda aprovação, e de pessoa diferente do ator. A separação
-- de funções fica imposta pelo banco, para que nenhum caminho de escrita futuro
-- consiga gravar uma remoção aprovada pelo próprio autor.
ALTER TABLE "PlatformEventModerationEvent"
  ADD CONSTRAINT "PlatformEventModerationEvent_remocao_exige_segunda_aprovacao"
  CHECK (
    "action" <> 'REMOVER'
    OR ("approverUserId" <> '' AND "approverUserId" <> "actorUserId")
  );

-- A razão é append-only. Sem UPDATE e sem DELETE: reverter é registro novo.
CREATE OR REPLACE FUNCTION "platform_moderation_event_append_only"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'PlatformEventModerationEvent e append-only: reverter uma moderacao e um registro novo, nao uma alteracao do anterior.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PlatformEventModerationEvent_sem_update"
  BEFORE UPDATE ON "PlatformEventModerationEvent"
  FOR EACH ROW EXECUTE FUNCTION "platform_moderation_event_append_only"();

CREATE TRIGGER "PlatformEventModerationEvent_sem_delete"
  BEFORE DELETE ON "PlatformEventModerationEvent"
  FOR EACH ROW EXECUTE FUNCTION "platform_moderation_event_append_only"();

-- E resiste a TRUNCATE. Gatilho de linha não dispara em TRUNCATE: sem este
-- gatilho de statement, uma única instrução esvazia a trilha inteira sem
-- violar nenhuma das recusas acima. Medido em PostgreSQL 16.15 antes deste
-- reparo: o TRUNCATE apagou as linhas da trilha e não levantou erro. A tabela
-- de estado segue truncável de propósito — ela não é append-only; só a trilha
-- é a prova que a plataforma precisa guardar.
CREATE TRIGGER "PlatformEventModerationEvent_sem_truncate"
  BEFORE TRUNCATE ON "PlatformEventModerationEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION "platform_moderation_event_append_only"();
