/**
 * Execução do serviço de consentimento de autores (G6.8, #764) contra
 * PostgreSQL real, com o grafo de verdade.
 *
 * POR QUE ESTE ARQUIVO EXISTE, E O QUE ELE FECHA
 * ---------------------------------------------
 * `event-author-communication-consent.postgres.test.mjs` prova as invariantes
 * das tabelas e a FIDELIDADE do reconstrutor, mas escreve as linhas à mão, com
 * identificadores sorteados. O cabeçalho dele declara isso e nomeia o que
 * ficava de fora: "trava por chave, 409 na concessão atrasada, repetição
 * idempotente e instante monotônico escritos PELO SERVIÇO exigem fixture de
 * organização, evento, membro e pessoa, e são rodada própria". Esta é a rodada.
 *
 * Aqui o serviço roda de verdade: `AuthorizationService` real contra
 * `OrganizationMembership` real, `ScientificPerson` real, transações reais e a
 * trava `pg_advisory_xact_lock` de verdade — que é a única maneira de provar as
 * correções dos achados `r4795332996` e `r4795333034`, porque as duas falham
 * justamente sob concorrência, onde raciocínio não substitui execução.
 *
 * O INVARIANTE CENTRAL
 * --------------------
 * Depois de QUALQUER sequência de concessões e revogações, inclusive
 * simultâneas, `history()` tem de responder `divergente: false` — isto é, a
 * decisão reconstruída pela razão e a decisão sobre a linha gravada têm de
 * coincidir. Divergir significa que a projeção autoriza o que o histórico nega,
 * ou o contrário, e era exatamente o estado que os dois achados produziam.
 *
 * O QUE NÃO ESTÁ AQUI, DECLARADO
 * ------------------------------
 * Atomicidade sob falha no meio da transação não é provada: forçá-la exigiria
 * injetar erro no cliente Prisma, e o ganho não paga a complexidade de um
 * cliente falso num teste cujo valor é usar o real.
 *
 * Nenhuma trilha em `AuditLog` é escrita por este fluxo, de propósito: a razão
 * append-only JÁ É a trilha de auditoria do consentimento, e duplicá-la em
 * outra tabela criaria duas verdades para manter em acordo.
 *
 * Limpeza: nada de TRUNCATE. Cada execução cria a própria organização com
 * identificador sorteado e apaga o que criou, filho primeiro.
 *
 * ===========================================================================
 * DE VOLTA AO GLOB, com a causa da falha anterior MEDIDA
 * ===========================================================================
 *
 * Esta suíte ficou retida como `.pendente.mjs` entre `3b4b5821` e este commit,
 * porque o job `Migration e integração` falhou nos quatro SHAs em que ela
 * esteve no glob — 85515d88, 2369f28c, f7cbe4aa e o intermediário — e a causa
 * não havia sido localizada. Agora foi, e está medida em PostgreSQL real:
 *
 * `travar()` montava a chave da trava com `join('\u0000')` e a enviava como
 * parâmetro `text`. PostgreSQL NÃO aceita o byte 0x00 dentro de um valor text:
 * recusa com `22021 invalid byte sequence for encoding "UTF8": 0x00`, apontando
 * `unnamed portal parameter $1`. Como `travar()` é o PRIMEIRO comando da
 * transação de `grant` e de `revoke`, a transação ficava abortada (`25P02`), o
 * COMMIT virava ROLLBACK e nenhuma linha era escrita — isto é, TODO o fluxo
 * era inalcançável em banco real, e nenhum caso desta suíte poderia passar.
 *
 * Isso também explica por que quatro leituras não acharam: nenhum teste chegava
 * a `travar()` antes de 85515d88. Em `a0ac0204` a trava já existia no código e o
 * CI estava verde justamente porque nada a executava. As duas correções
 * daquelas rodadas eram defeitos reais, e ficam: `$executeRaw` em vez de
 * `$queryRaw`, porque `pg_advisory_xact_lock` devolve `void` e `$queryRaw`
 * tenta desserializar a coluna; e `scope()` respondendo IGUAL para evento
 * inexistente e falta de papel, fechando um oráculo de existência que o
 * cabeçalho do serviço afirmava, errado, já estar fechado.
 *
 * O QUE AINDA NÃO ESTÁ PROVADO, e por isso não se afirma: esta suíte NÃO foi
 * executada antes de voltar ao glob — não há `node_modules` nem Prisma Client
 * no ambiente em que a correção foi escrita. O que foi medido lá é a recusa do
 * SERVIDOR ao parâmetro com NUL, a aceitação da chave nova, e que a trava
 * serializa duas conexões concorrentes de verdade e libera no commit. Não se
 * afirma que esta era a única causa: se o job falhar de novo, a causa restante
 * é outra e esta suíte volta a ser retida com o novo diagnóstico escrito aqui.
 *
 * Enquanto a saída deste job não existir, o que o serviço faz em banco segue
 * sem prova de execução, e G6.8 segue sem crédito.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthorizationService } from '../dist/authorization.service.js';
import { EventAuthorCommunicationConsentService } from '../dist/event-author-communication-consent.service.js';

const prisma = new PrismaClient();
after(() => prisma.$disconnect());

const FIM = 'EVENT_BULK_AUTHORS';
const vigente = prisma.eventAuthorCommunicationConsent;
const razao = prisma.eventAuthorCommunicationConsentEvent;

/** Grafo mínimo real: usuário, organização, vínculo, evento e autores. */
async function montar(t, { role = 'OWNER' } = {}) {
  const nonce = randomUUID();
  const owner = await prisma.user.create({ data: {
    name: 'Operador G6.8', email: 'g68-svc-' + nonce + '@evolvia-ci.local', passwordHash: 'fixture',
  } });
  const org = await prisma.organization.create({ data: {
    name: 'G6.8 serviço', slug: 'g68-svc-' + nonce, createdById: owner.id,
  } });
  await prisma.organizationMembership.create({ data: { organizationId: org.id, userId: owner.id, role } });
  const event = await prisma.event.create({ data: {
    ownerId: owner.id, organizationId: org.id, name: 'G6.8 serviço', slug: 'g68-svc-event-' + nonce,
    eventType: 'Congresso', format: 'IN_PERSON', registrationMode: 'FREE', status: 'PUBLISHED',
    profileCode: 'SCIENTIFIC_EVENT',
  } });
  const pessoa = async nome => prisma.scientificPerson.create({ data: {
    organizationId: org.id, eventId: event.id, name: nome, email: nome.toLowerCase() + '-' + nonce + '@evolvia-ci.local',
  } });
  const autoraUm = await pessoa('AutoraUm');
  const autorDois = await pessoa('AutorDois');
  t.after(async () => {
    await razao.deleteMany({ where: { organizationId: org.id } });
    await vigente.deleteMany({ where: { organizationId: org.id } });
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId: org.id } });
    await prisma.organization.delete({ where: { id: org.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });
  const service = new EventAuthorCommunicationConsentService(prisma, new AuthorizationService(prisma));
  return { owner, org, event, autoraUm, autorDois, service, nonce };
}

const chaveDe = (f, personId) => ({
  organizationId_eventId_personId_purpose: {
    organizationId: f.org.id, eventId: f.event.id, personId, purpose: FIM,
  },
});
const linha = (f, personId) => vigente.findUnique({ where: chaveDe(f, personId) });
const trilha = (f, personId) => razao.findMany({
  where: { organizationId: f.org.id, eventId: f.event.id, personId, purpose: FIM },
  orderBy: [{ occurredAt: 'asc' }],
});
const ontem = () => new Date(Date.now() - 24 * 3600 * 1000);

// ------------------------------------------------------- escrita e trilha

test('SERVIÇO: conceder escreve projeção E razão na mesma transação, com UM instante', async t => {
  const f = await montar(t);
  const manifestou = ontem();
  const saida = await f.service.grant(f.owner.id, f.event.id, {
    personId: f.autoraUm.id, purpose: FIM, manifestedAt: manifestou, reason: 'formulário em papel',
  });
  assert.equal(saida.jaAplicado, false);
  assert.equal(saida.grantedAt.getTime(), manifestou.getTime(), 'grantedAt é a manifestação do titular, não o relógio');
  assert.equal(saida.revokedAt, null);
  assert.equal(saida.source, 'OPERATOR', 'procedência vem do fluxo, e a rota de operador é OPERATOR');

  const gravada = await linha(f, f.autoraUm.id);
  assert.equal(gravada.grantedAt.getTime(), manifestou.getTime());
  assert.equal(gravada.grantedByUserId, f.owner.id);
  assert.equal(gravada.revokedAt, null);

  const entradas = await trilha(f, f.autoraUm.id);
  assert.equal(entradas.length, 1);
  assert.equal(entradas[0].kind, 'GRANTED');
  assert.equal(entradas[0].occurredAt.getTime(), manifestou.getTime(), 'razão e projeção no MESMO instante');
  assert.equal(entradas[0].actorUserId, f.owner.id);
  assert.equal(entradas[0].reason, 'formulário em papel');
  assert.ok(entradas[0].recordedAt.getTime() > manifestou.getTime(),
    'recordedAt é quando a linha foi gravada, e distingue consentimento retroativo do atual');

  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false);
  assert.deepEqual(h.decisao.pelaRazao, { permitido: true, motivo: null });
});

test('SERVIÇO: revogar preserva o PRIMEIRO instante na projeção e guarda as duas na razão', async t => {
  const f = await montar(t);
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  const primeira = await f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM });
  assert.equal(primeira.jaEstavaRevogado, false);
  const segunda = await f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, reason: 'pediu de novo' });
  assert.equal(segunda.jaEstavaRevogado, true);
  assert.equal(segunda.revokedAt.getTime(), primeira.revokedAt.getTime(), 'a projeção mantém a primeira revogação');

  const gravada = await linha(f, f.autoraUm.id);
  assert.equal(gravada.revokedAt.getTime(), primeira.revokedAt.getTime());
  assert.equal(gravada.revokedByUserId, f.owner.id);
  const entradas = await trilha(f, f.autoraUm.id);
  assert.deepEqual(entradas.map(e => e.kind), ['GRANTED', 'REVOKED', 'REVOKED'], 'a razão guarda os dois pedidos');
  assert.ok(entradas[2].occurredAt.getTime() > entradas[1].occurredAt.getTime(), 'instantes monotônicos');
  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false);
  assert.equal(h.decisao.pelaRazao.motivo, 'revogado');
});

test('SERVIÇO: reconceder exige manifestação NOVA e limpa o revogador anterior', async t => {
  const f = await montar(t);
  const antiga = new Date(Date.now() - 48 * 3600 * 1000);
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: antiga });
  await f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM });
  const nova = new Date();
  const saida = await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: nova });
  assert.equal(saida.revokedAt, null);
  const gravada = await linha(f, f.autoraUm.id);
  assert.equal(gravada.revokedAt, null);
  assert.equal(gravada.revokedByUserId, null, 'revogador anterior não fica numa linha que voltou a valer');
  assert.equal(gravada.grantedAt.getTime(), nova.getTime());
  assert.equal((await trilha(f, f.autoraUm.id)).length, 3, 'nada foi apagado da razão');
  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false);
  assert.deepEqual(h.decisao.pelaRazao, { permitido: true, motivo: null });
});

// --------------------------------------- repetição de pedido (r4795332996)

test('REPETIÇÃO EXATA é idempotente: devolve o estado e NÃO escreve de novo', async t => {
  const f = await montar(t);
  const pedido = { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() };
  const primeira = await f.service.grant(f.owner.id, f.event.id, pedido);
  const repetida = await f.service.grant(f.owner.id, f.event.id, pedido);
  assert.equal(primeira.jaAplicado, false);
  assert.equal(repetida.jaAplicado, true);
  assert.equal(repetida.grantedAt.getTime(), primeira.grantedAt.getTime());
  assert.equal((await trilha(f, f.autoraUm.id)).length, 1, 'a repetição não acrescenta entrada na razão');
});

test('REPETIÇÃO DEPOIS DE REVOGAÇÃO NÃO RESSUSCITA CONSENTIMENTO (r4795332996)', async t => {
  // O cenário do achado: a primeira concessão confirma, a resposta se perde, o
  // titular revoga, e o cliente repete o pedido ORIGINAL. Com o instante vindo
  // do relógio do servidor isso virava reconcessão silenciosa.
  const f = await montar(t);
  const pedido = { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() };
  await f.service.grant(f.owner.id, f.event.id, pedido);
  await f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM });
  await assert.rejects(() => f.service.grant(f.owner.id, f.event.id, pedido), /ação mais recente/);
  const gravada = await linha(f, f.autoraUm.id);
  assert.notEqual(gravada.revokedAt, null, 'a revogação continua de pé');
  assert.equal((await trilha(f, f.autoraUm.id)).length, 2, 'o pedido recusado não escreveu nada');
  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false);
  assert.equal(h.decisao.pelaRazao.motivo, 'revogado');
});

// ------------------------------------------- concorrência (r4795333034)

test('REVOGAÇÃO CONCORRENTE: duas simultâneas, uma efetiva, duas na razão, nenhuma recusada', async t => {
  const f = await montar(t);
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  const saidas = await Promise.allSettled([
    f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM }),
    f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM }),
  ]);
  assert.deepEqual(saidas.map(s => s.status), ['fulfilled', 'fulfilled'],
    'revogação NUNCA é recusada: bloquear vontade de não receber é o erro grave nesta direção');
  const efetivas = saidas.filter(s => s.value.jaEstavaRevogado === false);
  assert.equal(efetivas.length, 1, 'exatamente uma efetiva');
  const entradas = await trilha(f, f.autoraUm.id);
  assert.deepEqual(entradas.map(e => e.kind), ['GRANTED', 'REVOKED', 'REVOKED']);
  assert.ok(entradas[2].occurredAt.getTime() > entradas[1].occurredAt.getTime(),
    'a trava serializa e o instante é monotônico, então as duas entradas não empatam');
  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false, 'razão e projeção concordam depois da corrida');
});

test('CONCESSÃO CONTRA REVOGAÇÃO SIMULTÂNEA: qualquer das duas ordens, nunca divergência', async t => {
  // O achado r4795333034 em forma executável. Duas ordens são legítimas, e o
  // teste aceita as duas — o que NÃO se aceita é a projeção autorizar o que a
  // razão nega. É esse invariante que a trava e a regra do "ato mais recente"
  // existem para garantir.
  const f = await montar(t);
  const antiga = new Date(Date.now() - 72 * 3600 * 1000);
  const intermediaria = new Date(Date.now() - 36 * 3600 * 1000);
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: antiga });
  const saidas = await Promise.allSettled([
    f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: intermediaria }),
    f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM }),
  ]);
  const concessao = saidas[0];
  const revogacao = saidas[1];
  assert.equal(revogacao.status, 'fulfilled', 'a revogação passa nas duas ordens');
  if (concessao.status === 'rejected') {
    // A revogação pegou a trava primeiro: a concessão de instante anterior é
    // recusada em vez de sobrescrever a revogação.
    assert.match(String(concessao.reason.message), /ação mais recente/);
    assert.equal((await trilha(f, f.autoraUm.id)).length, 2);
  } else {
    // A concessão pegou a trava primeiro e a revogação veio depois, com
    // instante maior.
    assert.equal((await trilha(f, f.autoraUm.id)).length, 3);
  }
  const gravada = await linha(f, f.autoraUm.id);
  assert.notEqual(gravada.revokedAt, null, 'em qualquer das ordens o estado final é revogado');
  const h = await f.service.history(f.owner.id, f.event.id, f.autoraUm.id);
  assert.equal(h.divergente, false, 'o invariante do achado: razão e projeção não podem discordar');
  assert.equal(h.decisao.pelaRazao.motivo, 'revogado');
});

// -------------------------------------------------- escopo e procedência

test('ESCOPO TENANT: operador de outra organização não enxerga nem escreve neste evento', async t => {
  const dono = await montar(t);
  const vizinho = await montar(t);
  const pedido = { personId: dono.autoraUm.id, purpose: FIM, manifestedAt: ontem() };
  // Evento inexistente e falta de papel respondem IGUAL, para o erro não virar
  // oráculo de existência.
  await assert.rejects(() => dono.service.grant(vizinho.owner.id, dono.event.id, pedido), /Evento não encontrado/);
  await assert.rejects(() => dono.service.revoke(vizinho.owner.id, dono.event.id, { personId: dono.autoraUm.id, purpose: FIM }), /Evento não encontrado/);
  await assert.rejects(() => dono.service.list(vizinho.owner.id, dono.event.id), /Evento não encontrado/);
  await assert.rejects(() => dono.service.history(vizinho.owner.id, dono.event.id, dono.autoraUm.id), /Evento não encontrado/);
  assert.equal(await vigente.count({ where: { organizationId: dono.org.id } }), 0);
  assert.equal(await razao.count({ where: { organizationId: dono.org.id } }), 0);
});

test('ESCOPO TENANT: titular de outro evento não recebe consentimento neste', async t => {
  const dono = await montar(t);
  const vizinho = await montar(t);
  await assert.rejects(
    () => dono.service.grant(dono.owner.id, dono.event.id, { personId: vizinho.autoraUm.id, purpose: FIM, manifestedAt: ontem() }),
    /Autor não encontrado neste evento/,
  );
  assert.equal(await razao.count({ where: { organizationId: dono.org.id } }), 0);
  // E a listagem de um não mostra o consentimento do outro.
  await dono.service.grant(dono.owner.id, dono.event.id, { personId: dono.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  await vizinho.service.grant(vizinho.owner.id, vizinho.event.id, { personId: vizinho.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  const lista = await dono.service.list(dono.owner.id, dono.event.id);
  assert.equal(lista.total, 1);
  assert.equal(lista.autorizados, 1);
  assert.equal(lista.consentimentos[0].personId, dono.autoraUm.id);
  assert.equal(JSON.stringify(lista).includes(vizinho.autoraUm.id), false);
});

test('PROCEDÊNCIA não é aceita do cliente, nem na concessão nem na revogação (r4795332944)', async t => {
  const f = await montar(t);
  await assert.rejects(
    () => f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem(), source: 'AUTHOR_PORTAL' }),
    /Procedência não é informada pelo cliente/,
  );
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  await assert.rejects(
    () => f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, source: 'IMPORT' }),
    /Procedência não é informada pelo cliente/,
  );
  const entradas = await trilha(f, f.autoraUm.id);
  assert.equal(entradas.length, 1);
  assert.equal(entradas[0].source, 'OPERATOR', 'a única procedência alcançável por esta rota');
});

test('BORDA: manifestação no futuro, finalidade desconhecida e revogação sem registro são recusadas', async t => {
  const f = await montar(t);
  const amanha = new Date(Date.now() + 24 * 3600 * 1000);
  await assert.rejects(
    () => f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: amanha }),
    /não pode estar no futuro/,
  );
  await assert.rejects(
    () => f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: 'QUALQUER', manifestedAt: ontem() }),
    /Finalidade/,
  );
  await assert.rejects(
    () => f.service.revoke(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM }),
    /Não há consentimento registrado para revogar/,
  );
  assert.equal(await razao.count({ where: { organizationId: f.org.id } }), 0);
});

test('LISTAGEM traz a decisão de cada titular, e a validade vencida aparece como expirado', async t => {
  const f = await montar(t);
  // Validade com folga de uma hora: segundos contados a partir do envio tornam
  // a asserção dependente da velocidade do runner, e teste que depende disso
  // não prova nada quando falha.
  const expira = new Date(Date.now() + 3600 * 1000);
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem(), expiresAt: expira });
  await f.service.grant(f.owner.id, f.event.id, { personId: f.autorDois.id, purpose: FIM, manifestedAt: ontem() });
  const antes = await f.service.list(f.owner.id, f.event.id);
  assert.equal(antes.total, 2);
  assert.equal(antes.autorizados, 2);
  // Vence a validade no banco, sem mexer em relógio de processo.
  await vigente.update({ where: chaveDe(f, f.autoraUm.id), data: { expiresAt: new Date(Date.now() - 1000) } });
  const depois = await f.service.list(f.owner.id, f.event.id);
  assert.equal(depois.autorizados, 1);
  const expirado = depois.consentimentos.find(c => c.personId === f.autoraUm.id);
  assert.equal(expirado.permitido, false);
  assert.equal(expirado.motivo, 'expirado');
});

test('MANAGER também registra: o papel exigido é o mesmo dos vizinhos de comunicação', async t => {
  const f = await montar(t, { role: 'MANAGER' });
  const saida = await f.service.grant(f.owner.id, f.event.id, { personId: f.autoraUm.id, purpose: FIM, manifestedAt: ontem() });
  assert.equal(saida.jaAplicado, false);
  const fraco = await montar(t, { role: 'VIEWER' });
  // Resposta UNIFICADA: papel insuficiente responde igual a evento
  // inexistente, para o erro não virar oráculo de existência.
  await assert.rejects(
    () => fraco.service.grant(fraco.owner.id, fraco.event.id, { personId: fraco.autoraUm.id, purpose: FIM, manifestedAt: ontem() }),
    /Evento não encontrado/,
  );
  assert.equal(await razao.count({ where: { organizationId: fraco.org.id } }), 0);
});
