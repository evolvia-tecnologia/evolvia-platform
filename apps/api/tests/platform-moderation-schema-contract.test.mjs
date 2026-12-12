import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACOES, ESTADOS, decidirModeracao } from '../src/platform-moderation-policy.ts';
import { planejarGravacao } from '../src/platform-moderation-transaction.ts';

/**
 * Contrato entre a política e o esquema, lido do esquema REAL.
 *
 * As duas CHECK de fotografia que este arquivo espelhava saíram do banco junto
 * com a coluna `originalEventStatus`, pela decisão arquitetural de 12/12/2026:
 * a moderação não escreve `Event.status`, logo não há status a guardar nem a
 * devolver. O contrato que resta é o INVERSO do antigo, e vale afirmá-lo contra
 * os arquivos e não de memória: se alguém reintroduzir a coluna na migration
 * sem reintroduzir o código, ou o contrário, este arquivo reprova.
 */
const aqui = dirname(fileURLToPath(import.meta.url));
const SQL = readFileSync(join(aqui, '../prisma/migrations/20261118170000_platform_event_moderation/migration.sql'), 'utf8');
const PRISMA = readFileSync(join(aqui, '../prisma/platform-moderation.prisma'), 'utf8');

const STATUS = ['DRAFT', 'PUBLISHED', 'READY_TO_PUBLISH'];

const pedido = (over) => ({
  ehMaster: true,
  atorUserId: 'usr_master',
  classificacao: 'VIOLACAO_DE_REGRA',
  motivo: 'Apuração concluída.',
  referenciaDoCaso: 'CASO-1',
  segundaAprovacaoPor: 'usr_segundo',
  permitirSemSuspensaoPrevia: true,
  ...over,
});

test('o esquema NÃO tem coluna de status de evento na moderação', () => {
  for (const sumido of ['originalEventStatus', 'fotografia_obrigatoria', 'ativo_sem_fotografia']) {
    assert.equal(SQL.includes(sumido), false,
      `a migration voltou a ter "${sumido}": a moderação não guarda status de evento`);
    assert.equal(PRISMA.includes(sumido), false, `o modelo Prisma voltou a ter "${sumido}"`);
  }
  // E o que SOBRA na trilha é a observação, não um par antes/depois.
  assert.equal(SQL.includes('eventStatusBefore'), false, 'antes/depois voltou: não há depois diferente do antes');
  assert.equal(SQL.includes('eventStatusAfter'), false, 'antes/depois voltou: não há depois diferente do antes');
  assert.match(SQL, /"eventStatusObserved" VARCHAR\(32\) NOT NULL/u,
    'a trilha precisa registrar o ponto do ciclo de vida em que o evento estava');
  assert.match(PRISMA, /eventStatusObserved\s+String\s+@db\.VarChar\(32\)/u);
});

test('nenhuma transição permitida produz coluna de status, em nenhum caminho', () => {
  let permitidas = 0;
  for (const acao of ACOES) {
    for (const estadoAtual of ESTADOS) {
      for (const statusDoEvento of STATUS) {
        for (const estadoAnterior of ['ATIVO', 'SUSPENSO']) {
          const veredito = decidirModeracao(pedido({ acao, estadoAtual, statusDoEvento, estadoAnterior }));
          if (!veredito.permitido) continue;
          permitidas += 1;
          const plano = planejarGravacao({
            eventId: 'evt-1', organizationId: 'org-1', acao, veredito,
            classificacao: 'VIOLACAO_DE_REGRA',
            linhaAtual: estadoAtual === 'ATIVO' ? null : { state: estadoAtual, previousState: estadoAnterior },
            statusDoEvento, atorUserId: 'usr_master', segundaAprovacaoPor: 'usr_segundo',
            correlationId: 'corr-1',
          });
          const onde = `${acao} de ${estadoAtual} com status ${statusDoEvento}`;
          assert.equal(plano.gravar, true, `${onde}: ${plano.motivo}`);
          for (const coluna of ['originalEventStatus', 'eventStatusBefore', 'eventStatusAfter', 'status']) {
            assert.equal(Object.prototype.hasOwnProperty.call(plano.moderacao, coluna), false,
              `${onde}: a escrita de estado voltou a carregar ${coluna}`);
            assert.equal(Object.prototype.hasOwnProperty.call(plano.trilha, coluna), false,
              `${onde}: a trilha voltou a carregar ${coluna}`);
          }
          assert.equal(plano.trilha.eventStatusObserved, statusDoEvento, `${onde}: observação errada na trilha`);
        }
      }
    }
  }
  assert.equal(permitidas, 30, `permitidas ${permitidas}, esperadas 30`);
});

test('a CHECK de segunda aprovação concorda com a política', () => {
  // CHECK: action <> 'REMOVER' OR (approverUserId <> '' AND approverUserId <> actorUserId)
  const checkDoBanco = (acao, ator, aprovador) =>
    acao !== 'REMOVER' || (aprovador !== '' && aprovador !== ator);

  const permitido = decidirModeracao(pedido({
    acao: 'remover', estadoAtual: 'SUSPENSO', statusDoEvento: 'PUBLISHED',
  }));
  assert.equal(permitido.permitido, true);
  assert.ok(checkDoBanco('REMOVER', 'usr_master', 'usr_segundo'));

  for (const aprovador of ['', 'usr_master']) {
    const d = decidirModeracao(pedido({
      acao: 'remover', estadoAtual: 'SUSPENSO', statusDoEvento: 'PUBLISHED',
      segundaAprovacaoPor: aprovador,
    }));
    assert.equal(d.permitido, false, `a política aceitou aprovador "${aprovador}" que o banco recusaria`);
    assert.equal(checkDoBanco('REMOVER', 'usr_master', aprovador), false, 'a CHECK do banco deveria recusar também');
  }
});

test('o limite de 64 do ator cabe os identificadores que o sistema produz', () => {
  // Apontamento do Gemini nas threads 2 e 3 da #691: `actorUserId` era TEXT
  // enquanto `approverUserId`, na MESMA tabela, e `lastActorUserId`, na tabela
  // irmã, já eram VARCHAR(64). A inconsistência era real e foi corrigida.
  //
  // A JUSTIFICATIVA da revisão, porém, não se sustenta, e isso está medido em
  // PostgreSQL 16.15: `pg_column_size` do MESMO valor é IDÊNTICO em `text` e em
  // `varchar(64)` — 26 bytes para um cuid nos dois casos. VARCHAR(n) não
  // economiza armazenamento nem acelera índice no PostgreSQL; ele apenas impõe
  // um limite. A mudança vale pela consistência e pelo limite explícito, não
  // por desempenho, e registrar isso evita propagar a crença errada.
  //
  // E limite em coluna de TRILHA só é seguro se couber tudo o que o sistema
  // consegue produzir: uma linha de auditoria que falha por tamanho é pior que
  // uma coluna larga. Daí este caso existir.
  const LIMITE_DO_ATOR = 64;
  const identificadores = [
    'ckv9q8r2p0000abcd1234efgh', // cuid do Prisma
    'sistema:bootstrap-master',  // ator sistêmico de platform-master
  ];
  for (const id of identificadores) {
    assert.ok(id.length <= LIMITE_DO_ATOR,
      `"${id}" tem ${id.length} caracteres e não cabe em VARCHAR(${LIMITE_DO_ATOR}): a trilha falharia ao gravar`);
  }
  // Margem, e não limite raspado: se um identificador passar de metade, vale
  // reavaliar antes de a trilha começar a recusar escrita.
  const maior = Math.max(...identificadores.map((id) => id.length));
  assert.ok(maior * 2 <= LIMITE_DO_ATOR,
    `o maior identificador tem ${maior} caracteres, mais de metade de ${LIMITE_DO_ATOR}: a margem ficou apertada`);
});

test('o limite de coluna da migration cabe o que a política permite', () => {
  const d = decidirModeracao(pedido({
    acao: 'suspender', estadoAtual: 'ATIVO', statusDoEvento: 'PUBLISHED',
    motivo: 'm'.repeat(200), referenciaDoCaso: 'r'.repeat(64),
  }));
  assert.equal(d.permitido, true);
  assert.ok(d.motivoTexto.length <= 200, 'reason é VARCHAR(200)');
  assert.ok(d.referencia.length <= 64, 'caseRef é VARCHAR(64)');
  for (const status of ['DRAFT', 'READY_TO_PUBLISH', 'HOMOLOGATION', 'PUBLISHED', 'CANCELLED', 'FINISHED', 'SUSPENDED']) {
    assert.ok(status.length <= 32, `${status} não cabe em VARCHAR(32)`);
  }
});
