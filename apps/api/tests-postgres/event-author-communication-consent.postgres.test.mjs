/**
 * Consentimento de comunicação com autores científicos (G6.8, #764) contra
 * PostgreSQL de verdade.
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * A política é pura e tem 50 casos e dezessete mutantes mortos, mas tudo isso
 * decide sobre objetos que o teste constrói. Duas afirmações do G6.8 NÃO se
 * provam assim:
 *
 *   1. que o banco torna inalcançável o estado que a política recusa por
 *      `registros_conflitantes` — unicidade é coisa do banco, não do objeto;
 *   2. que a razão append-only, LIDA DO BANCO, reconstrói a mesma decisão —
 *      o driver devolve `Date`, `null` e numérico de verdade, e é sobre esses
 *      valores que a decisão tem de valer.
 *
 * Então aqui se escreve e se lê de fato, e a política decide sobre linhas que
 * vieram do PostgreSQL.
 *
 * O QUE ESTE ARQUIVO NÃO PROVA, DECLARADO
 * ---------------------------------------
 * Integridade referencial. As duas tabelas não têm chave estrangeira para
 * `ScientificPerson` — item em aberto da ordem do G6.8, declarado nos dois
 * cabeçalhos `.prisma`. É justamente por não haver FK que este teste consegue
 * usar identificadores sorteados sem criar o grafo científico inteiro; quando a
 * FK entrar, este arquivo terá de criar evento, pessoa e autoria de verdade, e
 * isso é parte do item, não um esquecimento daqui.
 *
 * As autorias usadas na prova de endereço compartilhado são objetos simples, e
 * não linhas de `ScientificSubmissionAuthor`: o que se prova ali é a decisão
 * sobre consentimento vindo do banco, não a consulta de autorias, que já é
 * coberta pelo serviço existente.
 *
 * Limpeza: cada caso sorteia sua própria organização, e o `after` apaga apenas
 * o que foi criado com esses identificadores. Nada de TRUNCATE, que atingiria
 * as fixtures de outras suítes rodando no mesmo schema.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  COMMUNICATION_CONSENT_SOURCES,
  decideCommunicationConsent,
  decideConsentFromLedger,
  projectConsentFromLedger,
  selectAuthorizedAuthorRecipients,
} from '../dist/event-communication-consent.policy.js';

/**
 * As quatro escritas que o serviço sabe fazer, aplicadas À MÃO com os mesmos
 * valores que ele usaria, para que a fidelidade da reconstrução seja conferida
 * sobre linhas reais do PostgreSQL.
 *
 * Declarado: isto prova o RECONSTRUTOR contra o banco, não o serviço. A
 * execução de `EventAuthorCommunicationConsentService` — trava por chave, 409
 * na concessão atrasada, repetição idempotente e instante monotônico da
 * revogação — exige fixture de organização, evento, membro e pessoa, e é
 * rodada própria.
 */
async function concederNaMao(e, { quando, source, expiresAt = null }) {
  await vigente.upsert({
    where: { organizationId_eventId_personId_purpose: { ...e, purpose: FIM } },
    create: { ...e, purpose: FIM, grantedAt: quando, revokedAt: null, expiresAt, source, grantedByUserId: 'u-op' },
    update: { grantedAt: quando, revokedAt: null, revokedByUserId: null, expiresAt, source, grantedByUserId: 'u-op' },
  });
  await razao.create({ data: { ...e, purpose: FIM, kind: 'GRANTED', source, occurredAt: quando, expiresAt, actorUserId: 'u-op' } });
}

async function revogarNaMao(e, { quando, source }) {
  // `revokedAt: null` no where é o que preserva a PRIMEIRA revogação.
  await vigente.updateMany({ where: { ...e, purpose: FIM, revokedAt: null }, data: { revokedAt: quando, revokedByUserId: 'u-op' } });
  await razao.create({ data: { ...e, purpose: FIM, kind: 'REVOKED', source, occurredAt: quando, actorUserId: 'u-op' } });
}

/** A conferência que `history()` oferece: reconstruído == gravado, campo a campo. */
async function conferirFidelidade(e, rotulo) {
  const entradas = await razao.findMany({ where: { ...e, purpose: FIM } });
  const gravado = await vigente.findUniqueOrThrow({ where: { organizationId_eventId_personId_purpose: { ...e, purpose: FIM } } });
  const p = projectConsentFromLedger(entradas, e, FIM);
  assert.equal(p.ambiguidade, null, rotulo + ': razão ambígua');
  const instante = valor => (valor === null ? null : valor.getTime());
  assert.equal(instante(p.registro.grantedAt), instante(gravado.grantedAt), rotulo + ': grantedAt');
  assert.equal(instante(p.registro.revokedAt), instante(gravado.revokedAt), rotulo + ': revokedAt');
  assert.equal(instante(p.registro.expiresAt), instante(gravado.expiresAt), rotulo + ': expiresAt');
  assert.equal(p.registro.source, gravado.source, rotulo + ': source');
  const agora = new Date();
  assert.deepEqual(
    decideConsentFromLedger(entradas, e, FIM, agora),
    decideCommunicationConsent(gravado, e, FIM, agora),
    rotulo + ': a decisão pela razão e pela projeção têm de coincidir',
  );
}

const prisma = new PrismaClient();
const FIM = 'EVENT_BULK_AUTHORS';
const criadas = [];

function escopo() {
  const organizationId = 'org-g68-' + randomUUID();
  criadas.push(organizationId);
  return { organizationId, eventId: 'ev-' + randomUUID(), personId: 'p-' + randomUUID() };
}

const vigente = prisma.eventAuthorCommunicationConsent;
const razao = prisma.eventAuthorCommunicationConsentEvent;

/**
 * Erro de constraint do PostgreSQL, qualquer que seja a classe do Prisma.
 *
 * O padrão conferido é o NOME da constraint, que o PostgreSQL inclui na própria
 * mensagem — e não o código do Prisma, que varia entre
 * `PrismaClientKnownRequestError` e `PrismaClientUnknownRequestError` conforme
 * o tipo de violação. Para unicidade o Prisma reescreve a mensagem, então ali o
 * padrão aceita as duas redações. O que não varia, e por isso é conferido em
 * TODO caso, é a contagem de linhas depois da recusa.
 */
async function recusa(acao, padrao) {
  let erro = null;
  try { await acao(); } catch (e) { erro = e; }
  assert.ok(erro, 'o banco devia ter recusado: ' + padrao);
  assert.match(String(erro.message), new RegExp(padrao), 'mensagem do banco sem ' + padrao);
  return erro;
}

after(async () => {
  for (const organizationId of criadas) {
    await razao.deleteMany({ where: { organizationId } });
    await vigente.deleteMany({ where: { organizationId } });
  }
  await prisma.$disconnect();
});

// ------------------------------------------------- estado vigente: invariantes

test('UNICIDADE: o banco torna inalcançável o estado que a política recusa por registros_conflitantes', async () => {
  const e = escopo();
  const dados = { ...e, purpose: FIM, grantedAt: new Date('2026-12-01T00:00:00.000Z'), source: 'AUTHOR_PORTAL' };
  await vigente.create({ data: dados });
  await recusa(() => vigente.create({ data: { ...dados, source: 'OPERATOR' } }),
    'person_purpose_key|Unique constraint');
  assert.equal(await vigente.count({ where: { organizationId: e.organizationId } }), 1,
    'a segunda inserção não pode ter entrado');
});

test('CONCORRÊNCIA: duas gravações simultâneas do mesmo consentimento produzem uma linha', async () => {
  const e = escopo();
  const dados = { ...e, purpose: FIM, grantedAt: new Date(), source: 'AUTHOR_PORTAL' };
  const saidas = await Promise.allSettled([
    vigente.create({ data: { ...dados } }),
    vigente.create({ data: { ...dados } }),
  ]);
  const ok = saidas.filter(s => s.status === 'fulfilled');
  assert.equal(ok.length, 1, 'exatamente uma das duas tem de vencer');
  assert.equal(await vigente.count({ where: { organizationId: e.organizationId } }), 1);
});

test('PROCEDÊNCIA É EXIGIDA PELO BANCO, e não só pela política', async () => {
  const e = escopo();
  const base = { ...e, purpose: FIM, grantedAt: new Date(), source: 'AUTHOR_PORTAL' };
  await recusa(() => vigente.create({ data: { ...base, source: 'WHATSAPP' } }),
    'EventAuthorCommunicationConsent_source_check');
  await recusa(() => vigente.create({ data: { ...base, purpose: 'QUALQUER_COISA' } }),
    'EventAuthorCommunicationConsent_purpose_check');
  await recusa(() => vigente.create({ data: { ...base, expiresAt: new Date(base.grantedAt.getTime() - 1000) } }),
    'EventAuthorCommunicationConsent_expiry_check');
  assert.equal(await vigente.count({ where: { organizationId: e.organizationId } }), 0,
    'nenhuma linha recusada pode ter sobrado');
});

test('as três procedências da política são exatamente as que o banco aceita', async () => {
  for (const source of COMMUNICATION_CONSENT_SOURCES) {
    const e = escopo();
    const linha = await vigente.create({ data: { ...e, purpose: FIM, grantedAt: new Date('2026-12-01T00:00:00.000Z'), source } });
    // A decisão roda sobre a linha COMO O DRIVER A DEVOLVE.
    assert.deepEqual(decideCommunicationConsent(linha, e, FIM, new Date()), { permitido: true, motivo: null },
      'procedência ' + source);
  }
});

test('linha lida do banco, revogada no banco, nega por revogado', async () => {
  const e = escopo();
  await vigente.create({ data: { ...e, purpose: FIM, grantedAt: new Date('2026-12-01T00:00:00.000Z'), source: 'AUTHOR_PORTAL' } });
  await vigente.update({
    where: { organizationId_eventId_personId_purpose: { ...e, purpose: FIM } },
    data: { revokedAt: new Date(), revokedByUserId: 'u-' + randomUUID() },
  });
  const linha = await vigente.findFirstOrThrow({ where: { ...e, purpose: FIM } });
  const d = decideCommunicationConsent(linha, e, FIM, new Date());
  assert.equal(d.permitido, false);
  assert.equal(d.motivo, 'revogado');
});

// ------------------------------------------------------ razão: append-only

test('APPEND-ONLY: a razão aceita várias entradas do mesmo titular e finalidade', async () => {
  const e = escopo();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  const t1 = new Date('2026-12-02T00:00:00.000Z');
  const t2 = new Date('2026-12-03T00:00:00.000Z');
  await razao.createMany({ data: [
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: t0 },
    { ...e, purpose: FIM, kind: 'REVOKED', source: 'AUTHOR_PORTAL', occurredAt: t1, reason: 'pedido do titular' },
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'OPERATOR', occurredAt: t2, actorUserId: 'u-1' },
  ] });
  assert.equal(await razao.count({ where: { organizationId: e.organizationId } }), 3,
    'a razão NÃO tem unicidade: as três entradas coexistem');

  const entradas = await razao.findMany({ where: { ...e, purpose: FIM }, orderBy: { occurredAt: 'asc' } });
  const p = projectConsentFromLedger(entradas, e, FIM);
  assert.equal(p.ambiguidade, null);
  assert.equal(p.consideradas, 3);
  assert.equal(p.registro.revokedAt, null, 'a reconcessão volta a valer');
  assert.equal(p.registro.grantedAt.getTime(), t2.getTime());
  assert.equal(p.registro.source, 'OPERATOR');
  assert.deepEqual(decideConsentFromLedger(entradas, e, FIM, new Date()), { permitido: true, motivo: null });

  // O HISTÓRICO CONTINUA LÁ — é o que a tabela de estado vigente perderia.
  const revogacoes = await razao.findMany({ where: { ...e, kind: 'REVOKED' }, select: { occurredAt: true, reason: true } });
  assert.equal(revogacoes.length, 1);
  assert.equal(revogacoes[0].occurredAt.getTime(), t1.getTime());
  assert.equal(revogacoes[0].reason, 'pedido do titular');
});

test('a razão lida do banco, parando na revogação, nega por revogado e preserva a concessão', async () => {
  const e = escopo();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  const t1 = new Date('2026-12-02T00:00:00.000Z');
  await razao.createMany({ data: [
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'IMPORT', occurredAt: t0 },
    { ...e, purpose: FIM, kind: 'REVOKED', source: 'OPERATOR', occurredAt: t1 },
  ] });
  const entradas = await razao.findMany({ where: { ...e, purpose: FIM } });
  const p = projectConsentFromLedger(entradas, e, FIM);
  assert.equal(p.registro.grantedAt.getTime(), t0.getTime(), 'a concessão anterior não se perde');
  assert.equal(p.registro.revokedAt.getTime(), t1.getTime());
  assert.equal(decideConsentFromLedger(entradas, e, FIM, new Date()).motivo, 'revogado');
});

test('o banco recusa entrada de razão impossível', async () => {
  const e = escopo();
  const base = { ...e, purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: new Date('2026-12-01T00:00:00.000Z') };
  await recusa(() => razao.create({ data: { ...base, kind: 'SUSPENDED' } }),
    'EventAuthorCommunicationConsentEvent_kind_check');
  await recusa(() => razao.create({ data: { ...base, source: 'LIGACAO' } }),
    'EventAuthorCommunicationConsentEvent_source_check');
  await recusa(() => razao.create({ data: { ...base, purpose: 'OUTRA' } }),
    'EventAuthorCommunicationConsentEvent_purpose_check');
  // Revogação com validade seria duas afirmações contraditórias na mesma linha.
  await recusa(() => razao.create({ data: { ...base, kind: 'REVOKED', expiresAt: new Date('2027-01-01T00:00:00.000Z') } }),
    'EventAuthorCommunicationConsentEvent_expiry_kind_check');
  await recusa(() => razao.create({ data: { ...base, expiresAt: new Date('2026-11-30T00:00:00.000Z') } }),
    'EventAuthorCommunicationConsentEvent_expiry_check');
  assert.equal(await razao.count({ where: { organizationId: e.organizationId } }), 0);
});

test('ISOLAMENTO: razão de outra organização ou outro evento não entra na reconstrução', async () => {
  const e = escopo();
  const vizinho = escopo();
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  await razao.createMany({ data: [
    { ...e, purpose: FIM, kind: 'REVOKED', source: 'OPERATOR', occurredAt: t0 },
    { organizationId: vizinho.organizationId, eventId: e.eventId, personId: e.personId,
      purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: new Date('2026-12-03T00:00:00.000Z') },
    { organizationId: e.organizationId, eventId: vizinho.eventId, personId: e.personId,
      purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: new Date('2026-12-03T00:00:00.000Z') },
  ] });
  // Consulta DELIBERADAMENTE ampla, só pelo titular: se a política dependesse
  // do WHERE para isolar, este caso a pegaria. Ela confere o escopo de novo.
  const tudo = await razao.findMany({ where: { personId: e.personId } });
  assert.equal(tudo.length, 3);
  const d = decideConsentFromLedger(tudo, e, FIM, new Date());
  assert.equal(d.permitido, false);
  assert.equal(d.motivo, 'revogado', 'a concessão do vizinho não pode ressuscitar o consentimento');
  assert.equal(projectConsentFromLedger(tudo, e, FIM).ignoradas, 2);
});

test('EMPATE NO INSTANTE, gravado no banco, nega', async () => {
  const e = escopo();
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  await razao.createMany({ data: [
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: mesmo },
    { ...e, purpose: FIM, kind: 'REVOKED', source: 'AUTHOR_PORTAL', occurredAt: mesmo },
  ] });
  const entradas = await razao.findMany({ where: { ...e, purpose: FIM } });
  assert.equal(projectConsentFromLedger(entradas, e, FIM).ambiguidade, 'empate_no_instante');
  assert.equal(decideConsentFromLedger(entradas, e, FIM, new Date()).motivo, 'registros_conflitantes');
});

// ----------------------------------------- endereço compartilhado, com o banco

test('ENDEREÇO COMPARTILHADO: revogação de um titular no banco derruba o endereço comum', async () => {
  const e = escopo();
  const outro = 'p-' + randomUUID();
  const agora = new Date();
  const concedido = new Date('2026-12-01T00:00:00.000Z');
  await vigente.createMany({ data: [
    { organizationId: e.organizationId, eventId: e.eventId, personId: e.personId, purpose: FIM, grantedAt: concedido, source: 'AUTHOR_PORTAL' },
    { organizationId: e.organizationId, eventId: e.eventId, personId: outro, purpose: FIM, grantedAt: concedido, source: 'AUTHOR_PORTAL' },
  ] });
  const comum = 'laboratorio@exemplo.test';
  const autorias = [
    { organizationId: e.organizationId, eventId: e.eventId, personId: e.personId, nome: 'Autora Um', email: comum },
    { organizationId: e.organizationId, eventId: e.eventId, personId: outro, nome: 'Autor Dois', email: comum },
  ];
  const ler = () => vigente.findMany({ where: { organizationId: e.organizationId, eventId: e.eventId, purpose: FIM } });

  const antes = selectAuthorizedAuthorRecipients(autorias, await ler(), e, FIM, agora);
  assert.equal(antes.recipients.length, 1, 'os dois consentiram: um destinatário, deduplicado');
  assert.deepEqual([...antes.recipients[0].personIds].sort(), [e.personId, outro].sort());

  await vigente.update({
    where: { organizationId_eventId_personId_purpose: { organizationId: e.organizationId, eventId: e.eventId, personId: outro, purpose: FIM } },
    data: { revokedAt: new Date() },
  });
  const depois = selectAuthorizedAuthorRecipients(autorias, await ler(), e, FIM, agora);
  assert.deepEqual(depois.recipients, [], 'um revogou: o endereço inteiro cai');
  assert.equal(depois.excludedByReason.revogado, 1);
  assert.equal(depois.excludedByReason.endereco_compartilhado_bloqueado, 1);
});

test('EMPATE POR VALIDADE DIVERGENTE, gravado no banco, nega (achado r4794904940)', async () => {
  // A razão não tem unicidade, então o banco ACEITA duas concessões no mesmo
  // instante com validades diferentes — uma vigente e outra já expirada. Se a
  // reconstrução escolhesse a primeira do SELECT, a decisão dependeria da
  // ordem das linhas. Tem de negar, e nas duas ordens de leitura.
  const e = escopo();
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  await razao.createMany({ data: [
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: mesmo, expiresAt: new Date('2027-06-01T00:00:00.000Z') },
    { ...e, purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: mesmo, expiresAt: new Date('2026-12-03T00:00:00.000Z') },
  ] });
  assert.equal(await razao.count({ where: { organizationId: e.organizationId } }), 2,
    'a razão aceita as duas: é append-only e não tem unicidade');
  for (const ordem of ['asc', 'desc']) {
    const entradas = await razao.findMany({ where: { ...e, purpose: FIM }, orderBy: { expiresAt: ordem } });
    assert.equal(projectConsentFromLedger(entradas, e, FIM).ambiguidade, 'empate_no_instante', 'ordem ' + ordem);
    assert.equal(decideConsentFromLedger(entradas, e, FIM, new Date()).motivo, 'registros_conflitantes');
  }
});

test('FIDELIDADE: reconstruir devolve a LINHA GRAVADA em cada passo do ciclo (r4795333124)', async () => {
  // Concessão, revogação, revogação repetida e reconcessão — a sequência
  // inteira que o serviço sabe produzir. Em cada passo, o que a razão
  // reconstrói tem de ser igual ao que está gravado, campo a campo. Comparar
  // apenas as decisões era o que deixava o defeito passar: as duas diziam
  // "revogado" enquanto os dados divergiam.
  const e = escopo();
  // TODAS AS DATAS NO PASSADO, e com folga. Concessão datada no futuro faz a
  // decisão sair como `concessao_no_futuro` em vez do motivo que o caso quer
  // observar — e em teste que roda no CI "futuro" depende da hora do dia.
  const t1 = new Date('2026-11-01T00:00:00.000Z');
  const t2 = new Date('2026-11-02T00:00:00.000Z');
  const t3 = new Date('2026-11-03T00:00:00.000Z');
  const t4 = new Date('2026-11-04T00:00:00.000Z');

  await concederNaMao(e, { quando: t1, source: 'AUTHOR_PORTAL', expiresAt: new Date('2027-06-01T00:00:00.000Z') });
  await conferirFidelidade(e, 'após conceder');

  await revogarNaMao(e, { quando: t2, source: 'OPERATOR' });
  await conferirFidelidade(e, 'após revogar');

  await revogarNaMao(e, { quando: t3, source: 'OPERATOR' });
  await conferirFidelidade(e, 'após revogar de novo');
  const apos = await vigente.findUniqueOrThrow({ where: { organizationId_eventId_personId_purpose: { ...e, purpose: FIM } } });
  assert.equal(apos.revokedAt.getTime(), t2.getTime(), 'a projeção preserva a PRIMEIRA revogação');
  assert.equal(await razao.count({ where: { ...e, kind: 'REVOKED' } }), 2, 'a razão guarda as duas');

  await concederNaMao(e, { quando: t4, source: 'IMPORT', expiresAt: null });
  await conferirFidelidade(e, 'após reconceder');
  const fim = await vigente.findUniqueOrThrow({ where: { organizationId_eventId_personId_purpose: { ...e, purpose: FIM } } });
  assert.equal(fim.revokedAt, null);
  assert.equal(fim.revokedByUserId, null, 'reconceder não deixa o revogador anterior na linha');
  assert.equal(fim.source, 'IMPORT');
  assert.equal(await razao.count({ where: { ...e } }), 4, 'nada foi apagado da razão');
});

test('MONOTONICIDADE: a revogação que o serviço grava tem de ser a última da razão', async () => {
  // Regra do serviço, conferida aqui no banco: se o relógio vier atrasado, o
  // instante da revogação é empurrado um milissegundo à frente da última ação.
  // Sem isso, a projeção ficaria revogada enquanto a razão terminaria na
  // concessão, e `history()` acusaria divergência com escrita correta.
  const e = escopo();
  const concessao = new Date('2026-11-05T00:00:00.000Z');
  await concederNaMao(e, { quando: concessao, source: 'OPERATOR' });
  const relogioAtrasado = new Date('2026-11-04T00:00:00.000Z');
  const ultima = await razao.findFirst({ where: { ...e, purpose: FIM }, orderBy: { occurredAt: 'desc' }, select: { occurredAt: true } });
  const forcado = new Date(Math.max(relogioAtrasado.getTime(), ultima.occurredAt.getTime() + 1));
  assert.equal(forcado.getTime(), concessao.getTime() + 1, 'o instante foi empurrado para depois da concessão');
  await revogarNaMao(e, { quando: forcado, source: 'OPERATOR' });
  await conferirFidelidade(e, 'revogação com relógio atrasado');
  assert.equal(decideConsentFromLedger(await razao.findMany({ where: { ...e, purpose: FIM } }), e, FIM, new Date()).motivo, 'revogado');
});
