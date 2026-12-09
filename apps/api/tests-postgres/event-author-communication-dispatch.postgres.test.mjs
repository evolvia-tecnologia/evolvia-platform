/**
 * Despacho em lote para autores científicos (G6.8) contra PostgreSQL real.
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * A recusa cega dos públicos de autor estava em TRÊS portões em série, e o
 * efetivo era o primeiro:
 *
 *   1. `normalizeCommunicationBatch` recusava a audiência de autor, então o
 *      lote nem nascia;
 *   2. `snapshot(..., consentOnly)` recusava com 400;
 *   3. `deliver()` só sabia identificar inscrição, então todo destinatário de
 *      autor terminaria em CANCELLED — em silêncio.
 *
 * Trocar o (1) e o (2) sem o (3) teria sido pior que não mexer: o lote nasceria,
 * o operador veria "enviando", e cada autor terminaria cancelado sem motivo. Por
 * isso os três mudaram juntos, e por isso esta prova percorre o caminho INTEIRO
 * — preparar, iniciar, despachar — em vez de conferir cada portão isolado.
 *
 * O QUE SÓ SE PROVA AQUI
 * ----------------------
 * A revalidação no instante do despacho. A política pura já tem 69 casos, mas
 * nenhum deles pode mostrar que uma revogação que acontece DEPOIS da prévia e
 * ANTES do commit derruba o envio: isso exige duas transações reais, a trava de
 * linha do consentimento e o relógio do banco. O caso de corrida abaixo usa o
 * mesmo recurso da suíte de despacho existente — revogar dentro da chamada de
 * audiência, depois do retrato e antes da transação — e confere o MOTIVO, que é
 * como se distingue qual portão pegou.
 *
 * NADA É ENVIADO. O transporte é uma função local que devolve 202 e inspeciona
 * a requisição; nenhuma chamada externa acontece.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthorizationService } from '../dist/authorization.service.js';
import { EventCommunicationAudienceService } from '../dist/event-communication-audience.service.js';
import { EventCommunicationBatchService } from '../dist/event-communication-batch.service.js';
import { EventCommunicationDispatchService } from '../dist/event-communication-dispatch.service.js';
import { EventAuthorCommunicationConsentService } from '../dist/event-author-communication-consent.service.js';

const prisma = new PrismaClient();
after(() => prisma.$disconnect());

const FIM = 'EVENT_BULK_AUTHORS';
const ontem = () => new Date(Date.now() - 24 * 3600 * 1000);

/** Grafo real: operador, evento, rascunho, modalidade, submissão e autores. */
async function montar(t, { emails }) {
  const nonce = randomUUID();
  const owner = await prisma.user.create({ data: {
    name: 'Operador G6.8', email: 'autor-despacho-' + nonce + '@evolvia-ci.local', passwordHash: 'fixture',
  } });
  const org = await prisma.organization.create({ data: {
    name: 'G6.8 despacho', slug: 'g68-dispatch-' + nonce, createdById: owner.id,
  } });
  await prisma.organizationMembership.create({ data: { organizationId: org.id, userId: owner.id, role: 'OWNER' } });
  const event = await prisma.event.create({ data: {
    ownerId: owner.id, organizationId: org.id, name: 'G6.8 despacho', slug: 'g68-dispatch-event-' + nonce,
    eventType: 'Congresso', format: 'IN_PERSON', registrationMode: 'FREE', status: 'PUBLISHED',
    profileCode: 'SCIENTIFIC_EVENT',
  } });
  const draftId = randomUUID();
  await prisma.eventCommunicationDraft.create({ data: {
    id: draftId, organizationId: org.id, eventId: event.id, subject: 'Aviso aos autores',
    body: 'Mensagem aprovada', revision: 1,
  } });
  const modality = await prisma.scientificSubmissionModality.create({ data: {
    organizationId: org.id, eventId: event.id, code: 'ORAL', name: 'Oral', active: true,
  } });
  const submission = await prisma.scientificSubmission.create({ data: {
    organizationId: org.id, eventId: event.id, modalityId: modality.id, title: 'Trabalho com autores',
    status: 'SUBMITTED', submittedAt: new Date(),
  } });
  const autores = [];
  for (const [indice, email] of emails.entries()) {
    const pessoa = await prisma.scientificPerson.create({ data: {
      organizationId: org.id, eventId: event.id, name: 'Autor ' + indice, email,
    } });
    await prisma.scientificSubmissionAuthor.create({ data: {
      organizationId: org.id, eventId: event.id, submissionId: submission.id, personId: pessoa.id,
      sortOrder: indice + 1, isCorresponding: indice === 0, nameSnapshot: 'Autor ' + indice,
    } });
    autores.push(pessoa);
  }
  t.after(async () => {
    await prisma.scientificSubmissionAuthor.deleteMany({ where: { eventId: event.id } });
    await prisma.scientificSubmission.deleteMany({ where: { eventId: event.id } });
    await prisma.scientificSubmissionModality.deleteMany({ where: { eventId: event.id } });
    await prisma.eventAuthorCommunicationConsentEvent.deleteMany({ where: { organizationId: org.id } });
    await prisma.eventAuthorCommunicationConsent.deleteMany({ where: { organizationId: org.id } });
    await prisma.eventCommunicationRecipient.deleteMany({ where: { eventId: event.id } });
    await prisma.eventCommunicationBatch.deleteMany({ where: { eventId: event.id } });
    await prisma.auditLog.deleteMany({ where: { eventId: event.id } });
    await prisma.eventCommunicationDraft.deleteMany({ where: { eventId: event.id } });
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId: org.id } });
    await prisma.organization.delete({ where: { id: org.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });
  return { owner, org, event, draftId, autores };
}

/** Variáveis do transporte. O gate exige TODAS, e a caixa autorizada é o alvo. */
function configurarEnvio(t, { org, event, mailbox }) {
  const env = {
    EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://mail.example.test/send', EVOLVIA_EMAIL_FROM: 'sender@example.test',
    EVOLVIA_EMAIL_DELIVERY_TOKEN: 'test-only', EVOLVIA_PUBLIC_BASE_URL: 'https://homologacao.evolviatecnologia.com',
    EVOLVIA_COMMUNICATION_OUTBOX_KEY: randomBytes(32).toString('base64'), EVOLVIA_COMMUNICATION_DELIVERY_ENABLED: '1',
    EVOLVIA_COMMUNICATION_ORGANIZATION_ID: org.id, EVOLVIA_COMMUNICATION_EVENT_ID: event.id,
    EVOLVIA_COMMUNICATION_TEST_MAILBOX: mailbox,
  };
  for (const [chave, valor] of Object.entries(env)) {
    const anterior = process.env[chave];
    process.env[chave] = valor;
    t.after(() => { if (anterior === undefined) delete process.env[chave]; else process.env[chave] = anterior; });
  }
}

const transporte = mailbox => {
  const chaves = new Set();
  const post = async request => {
    const chave = request.headers.get('Idempotency-Key');
    assert.equal(chaves.has(chave), false, 'a mesma mensagem não pode ser postada duas vezes');
    chaves.add(chave);
    const { message } = await request.json();
    assert.deepEqual(message.to, [mailbox]);
    assert.equal(message.text, 'Mensagem aprovada');
    return 202;
  };
  return { post, chaves };
};

const motivoDa = async recipientId => {
  const trilha = await prisma.auditLog.findFirst({
    where: { entityId: recipientId, action: 'event.communication_recipient_attempt' },
    select: { metadata: true },
  });
  return trilha?.metadata ?? null;
};

// ---------------------------------------------------------- caminho completo

test('AUTOR COM CONSENTIMENTO percorre preparar, iniciar e despachar', async t => {
  const mailbox = 'autora.consentida@example.test';
  const f = await montar(t, { emails: [mailbox] });
  configurarEnvio(t, { ...f, mailbox });
  const autorizacao = new AuthorizationService(prisma);
  const audiencia = new EventCommunicationAudienceService(prisma, autorizacao);
  const lotes = new EventCommunicationBatchService(prisma, autorizacao, audiencia);
  const consentimento = new EventAuthorCommunicationConsentService(prisma, autorizacao);
  const despacho = new EventCommunicationDispatchService(prisma, audiencia);
  const filtros = { audience: 'ALL_SCIENTIFIC_AUTHORS' };

  // SEM CONSENTIMENTO O LOTE NÃO NASCE. O portão deixou de recusar por público
  // e passou a recusar por falta de base legal — que é a recusa verdadeira.
  await assert.rejects(
    () => lotes.prepare(f.owner.id, f.event.id, { id: randomUUID(), draftId: f.draftId, draftRevision: 1, filters: filtros }),
    /Nenhum destinatário elegível com consentimento expresso/,
  );
  assert.equal(await prisma.eventCommunicationBatch.count({ where: { eventId: f.event.id } }), 0,
    'recusa não deixa lote pela metade');

  await consentimento.grant(f.owner.id, f.event.id, {
    personId: f.autores[0].id, purpose: FIM, manifestedAt: ontem(), reason: 'formulário em papel',
  });

  const lote = await lotes.prepare(f.owner.id, f.event.id,
    { id: randomUUID(), draftId: f.draftId, draftRevision: 1, filters: filtros });
  assert.equal(await prisma.eventCommunicationRecipient.count({ where: { batchId: lote.id } }), 1);
  await despacho.start(f.owner.id, f.event.id, lote.id);
  const { post, chaves } = transporte(mailbox);
  assert.equal(await despacho.drain(post), 1);
  assert.equal(chaves.size, 1, 'exatamente uma mensagem postada');
  const aceito = await prisma.eventCommunicationRecipient.findFirstOrThrow({ where: { batchId: lote.id } });
  assert.equal(aceito.status, 'ACCEPTED');
  const trilha = await motivoDa(aceito.id);
  assert.equal(trilha.status, 'ACCEPTED');
  assert.equal(Object.hasOwn(trilha, 'motivo'), false, 'aceite não carrega motivo de recusa');
});

// ------------------------------------------- revalidação no instante do envio

test('REVOGAÇÃO ENTRE A PRÉVIA E O COMMIT derruba o envio, e a trilha diz qual portão pegou', async t => {
  const mailbox = 'autora.revogou@example.test';
  const f = await montar(t, { emails: [mailbox] });
  configurarEnvio(t, { ...f, mailbox });
  const autorizacao = new AuthorizationService(prisma);
  const real = new EventCommunicationAudienceService(prisma, autorizacao);
  const consentimento = new EventAuthorCommunicationConsentService(prisma, autorizacao);
  await consentimento.grant(f.owner.id, f.event.id, { personId: f.autores[0].id, purpose: FIM, manifestedAt: ontem() });

  // A revogação acontece DEPOIS do retrato fora da transação e ANTES da
  // transação do despacho. Sem a revalidação com a linha de consentimento
  // travada, este envio sairia: o retrato ainda dizia que podia.
  let revogarDepoisDoRetrato = false;
  const audiencia = { snapshot: async (...args) => {
    const resultado = await real.snapshot(...args);
    const transacao = args[4];
    if (revogarDepoisDoRetrato && !transacao) {
      revogarDepoisDoRetrato = false;
      await consentimento.revoke(f.owner.id, f.event.id, { personId: f.autores[0].id, purpose: FIM, reason: 'pediu por telefone' });
    }
    return resultado;
  } };
  const lotes = new EventCommunicationBatchService(prisma, autorizacao, audiencia);
  const despacho = new EventCommunicationDispatchService(prisma, audiencia);
  const lote = await lotes.prepare(f.owner.id, f.event.id,
    { id: randomUUID(), draftId: f.draftId, draftRevision: 1, filters: { audience: 'ALL_SCIENTIFIC_AUTHORS' } });
  assert.equal(await prisma.eventCommunicationRecipient.count({ where: { batchId: lote.id } }), 1);
  await despacho.start(f.owner.id, f.event.id, lote.id);
  revogarDepoisDoRetrato = true;
  let postou = 0;
  assert.equal(await despacho.drain(async () => { postou++; return 202; }), 1);
  assert.equal(postou, 0, 'NADA pode ser postado depois de uma revogação');
  const recusado = await prisma.eventCommunicationRecipient.findFirstOrThrow({ where: { batchId: lote.id } });
  assert.equal(recusado.status, 'CANCELLED');
  const trilha = await motivoDa(recusado.id);
  assert.equal(trilha.motivo, 'consentimento_revogado_ou_invalido_no_despacho',
    'o motivo tem de dizer que foi a revalidação, e não a prévia');
});

// ------------------------------------------------- endereço compartilhado

test('ENDEREÇO COMPARTILHADO cai por inteiro enquanto um dos titulares não autoriza', async t => {
  // Dois titulares, UM endereço. `@@unique([eventId, email])` proíbe o mesmo
  // texto duas vezes no evento, mas não proíbe variantes de caixa — e a
  // política canoniza em minúsculas, que é a mesma representação que o outbox
  // indexa. É assim que dois autores dividem um endereço de verdade.
  const mailbox = 'laboratorio@example.test';
  const f = await montar(t, { emails: [mailbox, 'Laboratorio@example.test'] });
  configurarEnvio(t, { ...f, mailbox });
  const autorizacao = new AuthorizationService(prisma);
  const audiencia = new EventCommunicationAudienceService(prisma, autorizacao);
  const lotes = new EventCommunicationBatchService(prisma, autorizacao, audiencia);
  const consentimento = new EventAuthorCommunicationConsentService(prisma, autorizacao);
  const filtros = { audience: 'ALL_SCIENTIFIC_AUTHORS' };
  const pedir = () => lotes.prepare(f.owner.id, f.event.id,
    { id: randomUUID(), draftId: f.draftId, draftRevision: 1, filters: filtros });

  // Só um dos dois consente: o endereço inteiro fica bloqueado, inclusive para
  // quem consentiu. Conservador, e é o lado certo.
  await consentimento.grant(f.owner.id, f.event.id, { personId: f.autores[0].id, purpose: FIM, manifestedAt: ontem() });
  await assert.rejects(pedir, /Nenhum destinatário elegível com consentimento expresso/);
  const bloqueado = await audiencia.snapshot(f.owner.id, f.event.id, filtros, true);
  assert.deepEqual(bloqueado.contacts, []);
  assert.equal(bloqueado.excludedByReason.sem_registro, 1);
  assert.equal(bloqueado.excludedByReason.endereco_compartilhado_bloqueado, 1,
    'quem consentiu é contado como bloqueado pelo endereço, não como sem consentimento');

  // Com os dois consentindo, sai UM destinatário — deduplicado pelo endereço
  // canônico, que é a mesma representação do outbox.
  await consentimento.grant(f.owner.id, f.event.id, { personId: f.autores[1].id, purpose: FIM, manifestedAt: ontem() });
  const liberado = await audiencia.snapshot(f.owner.id, f.event.id, filtros, true);
  assert.deepEqual(liberado.contacts.map(contato => contato.email), [mailbox]);
  assert.equal(liberado.duplicates, 1, 'duas autorias, um endereço');
  assert.deepEqual([...liberado.personIdsByEmail.get(mailbox)].sort(),
    [f.autores[0].id, f.autores[1].id].sort(), 'os DOIS titulares acompanham o destinatário');
  const lote = await pedir();
  assert.equal(await prisma.eventCommunicationRecipient.count({ where: { batchId: lote.id } }), 1);

  // Um dos dois revoga antes do despacho: o endereço comum cai de novo.
  const despacho = new EventCommunicationDispatchService(prisma, audiencia);
  await despacho.start(f.owner.id, f.event.id, lote.id);
  await consentimento.revoke(f.owner.id, f.event.id, { personId: f.autores[1].id, purpose: FIM });
  let postou = 0;
  await despacho.drain(async () => { postou++; return 202; });
  assert.equal(postou, 0, 'revogação de um co-titular impede o envio ao endereço comum');
  const recusado = await prisma.eventCommunicationRecipient.findFirstOrThrow({ where: { batchId: lote.id } });
  assert.equal(recusado.status, 'CANCELLED');
  assert.equal((await motivoDa(recusado.id)).motivo, 'fora_da_audiencia_consentida');
});

// ------------------------------------------------------------- isolamento

test('ISOLAMENTO: consentimento de outra organização não autoriza este evento', async t => {
  const mailbox = 'autora.vizinha@example.test';
  const dono = await montar(t, { emails: [mailbox] });
  const vizinho = await montar(t, { emails: [mailbox] });
  configurarEnvio(t, { ...dono, mailbox });
  const autorizacao = new AuthorizationService(prisma);
  const audiencia = new EventCommunicationAudienceService(prisma, autorizacao);
  const lotes = new EventCommunicationBatchService(prisma, autorizacao, audiencia);
  const consentimento = new EventAuthorCommunicationConsentService(prisma, autorizacao);
  const filtros = { audience: 'ALL_SCIENTIFIC_AUTHORS' };

  // O vizinho consente no evento DELE. Mesmo e-mail, titular diferente.
  await consentimento.grant(vizinho.owner.id, vizinho.event.id,
    { personId: vizinho.autores[0].id, purpose: FIM, manifestedAt: ontem() });
  await assert.rejects(
    () => lotes.prepare(dono.owner.id, dono.event.id, { id: randomUUID(), draftId: dono.draftId, draftRevision: 1, filters: filtros }),
    /Nenhum destinatário elegível com consentimento expresso/,
  );
  // E o lote do vizinho, no evento dele, nasce normalmente — o isolamento não
  // é uma recusa geral, é escopo.
  const doVizinho = await lotes.prepare(vizinho.owner.id, vizinho.event.id,
    { id: randomUUID(), draftId: vizinho.draftId, draftRevision: 1, filters: filtros });
  assert.equal(await prisma.eventCommunicationRecipient.count({ where: { batchId: doVizinho.id } }), 1);
  const previa = await audiencia.snapshot(dono.owner.id, dono.event.id, filtros, true);
  assert.deepEqual(previa.contacts, []);
  assert.equal(previa.excludedByReason.sem_registro, 1);
  assert.equal(await prisma.eventCommunicationBatch.count({ where: { eventId: dono.event.id } }), 0);
});


test('NOVO COTITULAR sem consentimento entre retrato e despacho bloqueia endereço compartilhado', async t => {
  const mailbox = 'novo.cotitular@example.test';
  const f = await montar(t, { emails: [mailbox, 'distinto@example.test'] });
  configurarEnvio(t, { ...f, mailbox });
  const autorizacao = new AuthorizationService(prisma);
  const real = new EventCommunicationAudienceService(prisma, autorizacao);
  const consentimento = new EventAuthorCommunicationConsentService(prisma, autorizacao);
  await consentimento.grant(f.owner.id, f.event.id, { personId: f.autores[0].id, purpose: FIM, manifestedAt: ontem() });
  let mudarDepoisDoRetrato = false;
  const audiencia = { snapshot: async (...args) => {
    const resultado = await real.snapshot(...args);
    if (mudarDepoisDoRetrato && !args[4]) {
      mudarDepoisDoRetrato = false;
      await prisma.scientificPerson.update({ where: { id: f.autores[1].id }, data: { email: 'Novo.cotitular@example.test' } });
    }
    return resultado;
  } };
  const lotes = new EventCommunicationBatchService(prisma, autorizacao, audiencia);
  const despacho = new EventCommunicationDispatchService(prisma, audiencia);
  const lote = await lotes.prepare(f.owner.id, f.event.id, {
    id: randomUUID(), draftId: f.draftId, draftRevision: 1, filters: { audience: 'ALL_SCIENTIFIC_AUTHORS' },
  });
  await despacho.start(f.owner.id, f.event.id, lote.id);
  mudarDepoisDoRetrato = true;
  let postou = 0;
  assert.equal(await despacho.drain(async () => { postou++; return 202; }), 1);
  assert.equal(postou, 0);
  const recusado = await prisma.eventCommunicationRecipient.findFirstOrThrow({ where: { batchId: lote.id } });
  assert.equal(recusado.status, 'CANCELLED');
  assert.equal((await motivoDa(recusado.id)).motivo, 'consentimento_revogado_ou_invalido_no_despacho');
});
