import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { AuthorizationService } from '../dist/authorization.service.js';
import { EventCommunicationBatchService } from '../dist/event-communication-batch.service.js';
import { EventCommunicationDispatchService } from '../dist/event-communication-dispatch.service.js';
import { EventCommunicationAudienceService } from '../dist/event-communication-audience.service.js';
import { ParticipantAreaService } from '../dist/participant-area.service.js';

const prisma = new PrismaClient();
after(() => prisma.$disconnect());

test('G6.8 worker PostgreSQL — escopo, claim entre réplicas, revogação, retry local e conciliação assinada', async t => {
  const nonce = randomUUID();
  const owner = await prisma.user.create({ data: {
    name: 'Operador de teste', email: 'bulk-' + nonce + '@example.test', passwordHash: 'fixture',
  } });
  const org = await prisma.organization.create({ data: {
    name: 'G6.8 fixture', slug: 'g68-' + nonce, createdById: owner.id,
  } });
  await prisma.organizationMembership.create({ data: { organizationId: org.id, userId: owner.id, role: 'OWNER' } });
  const event = await prisma.event.create({ data: {
    ownerId: owner.id, organizationId: org.id, name: 'G6.8', slug: 'g68-event-' + nonce,
    eventType: 'Congresso', format: 'IN_PERSON', registrationMode: 'FREE', status: 'PUBLISHED',
  } });
  const draftId = randomUUID();
  await prisma.eventCommunicationDraft.create({ data: {
    id: draftId, organizationId: org.id, eventId: event.id, subject: 'Aviso de teste',
    body: '[[fmt serif 24 blue]]Mensagem aprovada[[/fmt]]', revision: 1,
  } });
  const catalog = await prisma.eventRegistrationCatalog.create({ data: { organizationId: org.id, eventId: event.id } });
  const category = await prisma.eventRegistrationCategory.create({ data: { organizationId: org.id, eventId: event.id, catalogId: catalog.id, code: 'GERAL', name: 'Geral' } });
  const lot = await prisma.eventRegistrationLot.create({ data: { organizationId: org.id, eventId: event.id, categoryId: category.id, code: 'LOTE', name: 'Lote',
    startsAt: new Date(Date.now() - 3600000), endsAt: new Date(Date.now() + 86400000), priceCents: 0 } });
  const makeRegistration = email => prisma.eventRegistrationReservation.create({ data: {
    organizationId: org.id, eventId: event.id, categoryId: category.id, lotId: lot.id,
    protocol: 'EVO-' + randomBytes(8).toString('hex').toUpperCase(),
    idempotencyKeyHash: randomBytes(32).toString('hex'), payloadHash: randomBytes(32).toString('hex'),
    identityHash: randomBytes(32).toString('hex'), emailHash: randomBytes(32).toString('hex'),
    registrationData: { full_name: 'Pessoa teste', email, terms_acceptance: true, event_communications_consent: true },
    basePriceCents: 0, finalPriceCents: 0, status: 'CONFIRMED', confirmedAt: new Date(),
  } });
  const registration = await makeRegistration('authorized@example.test\u00a0');
  await makeRegistration('other@example.test');
  t.after(async () => {
    await prisma.participantAccessSession.deleteMany({ where: { eventId: event.id } });
    await prisma.eventCommunicationRecipient.deleteMany({ where: { eventId: event.id } });
    await prisma.eventCommunicationBatch.deleteMany({ where: { eventId: event.id } });
    await prisma.auditLog.deleteMany({ where: { eventId: event.id } });
    await prisma.eventCommunicationDraft.deleteMany({ where: { eventId: event.id } });
    await prisma.eventRegistrationReservation.deleteMany({ where: { eventId: event.id } });
    await prisma.eventRegistrationLot.deleteMany({ where: { eventId: event.id } });
    await prisma.eventRegistrationCategory.deleteMany({ where: { eventId: event.id } });
    await prisma.eventRegistrationCatalog.deleteMany({ where: { eventId: event.id } });
    await prisma.event.delete({ where: { id: event.id } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId: org.id } });
    await prisma.organization.delete({ where: { id: org.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  });
  const mailbox = 'authorized@example.test';
  const receiptKey = randomBytes(32).toString('hex');
  const env = {
    EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://mail.example.test/send', EVOLVIA_EMAIL_FROM: 'sender@example.test',
    EVOLVIA_EMAIL_DELIVERY_TOKEN: 'test-only', EVOLVIA_PUBLIC_BASE_URL: 'https://homologacao.evolviatecnologia.com',
    EVOLVIA_COMMUNICATION_OUTBOX_KEY: randomBytes(32).toString('base64'), EVOLVIA_COMMUNICATION_DELIVERY_ENABLED: '1',
    EVOLVIA_COMMUNICATION_ORGANIZATION_ID: org.id, EVOLVIA_COMMUNICATION_EVENT_ID: event.id,
    EVOLVIA_COMMUNICATION_TEST_MAILBOX: mailbox, EVOLVIA_COMMUNICATION_RECEIPT_KEY: receiptKey,
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  let eligible = true, preflightFails = false, revokeAfterSnapshot = false;
  const authorization = new AuthorizationService(prisma);
  const realAudience = new EventCommunicationAudienceService(prisma, authorization);
  const area = new ParticipantAreaService(prisma, {}, {}, {});
  const { accessToken } = await area.createSessionForReservation(event.id, org.id, registration.id);
  const audience = { snapshot: async (user, eventId, filters, consentOnly, tx, lockedRegistrationIds) => {
    if (preflightFails) throw new Error('banco indisponível antes de chamar o transporte');
    const result = await realAudience.snapshot(user, eventId, filters, consentOnly, tx, lockedRegistrationIds);
    if (revokeAfterSnapshot && !tx) {
      revokeAfterSnapshot = false;
      await area.revokeEventCommunicationConsent(event.slug, 'Bearer ' + accessToken);
    }
    return eligible ? result : { ...result, contacts: [] };
  } };
  const service = new EventCommunicationBatchService(prisma, new AuthorizationService(prisma), audience);
  const a = new EventCommunicationDispatchService(prisma, audience);
  const b = new EventCommunicationDispatchService(prisma, audience);
  const prepare = async () => (await service.prepare(owner.id, event.id,
    { id: randomUUID(), draftId, draftRevision: 1, filters: {} })).id;
  const list = async id => (await service.list(owner.id, event.id)).batches.find(x => x.id === id);
  const postKeys = new Set();
  const post = async request => {
    const key = request.headers.get('Idempotency-Key');
    assert.equal(postKeys.has(key), false);
    postKeys.add(key);
    const { message } = await request.json();
    assert.deepEqual(message.to, [mailbox]);
    assert.equal(message.text, 'Mensagem aprovada');
    assert.match(message.html, /font-size:24px/u);
    assert.match(message.html, /color:#0b64e5/u);
    assert.doesNotMatch(message.html, /\[\[fmt/u);
    return 202;
  };
  const id = await prepare();
  assert.equal(await a.drain(post), 0);
  await assert.rejects(a.start('other-user', event.id, id), e => e.getStatus() === 404);
  await assert.rejects(a.start(owner.id, 'other-event', id), e => e.getStatus() === 503);
  process.env.EVOLVIA_PUBLIC_BASE_URL = 'https://production.example.test';
  await assert.rejects(a.start(owner.id, event.id, id), e => e.getStatus() === 503);
  process.env.EVOLVIA_PUBLIC_BASE_URL = env.EVOLVIA_PUBLIC_BASE_URL;
  await Promise.all([a.start(owner.id, event.id, id), b.start(owner.id, event.id, id)]);
  assert.equal(await prisma.auditLog.count({ where: { entityId: id, action: 'event.communication_batch_started' } }), 1);
  await Promise.all([a.drain(post), b.drain(post)]);
  const accepted = await prisma.eventCommunicationRecipient.findFirstOrThrow({ where: { batchId: id, status: 'ACCEPTED' } });
  assert.equal(postKeys.size, 1);
  let summary = await list(id);
  assert.equal(summary.acceptedCount, 1);
  assert.equal(summary.cancelledCount, 1);
  assert.equal(summary.receivedCount, 0);
  const evidence = createHash('sha256').update('fixture-mailbox-observation').digest('hex');
  const canonical = JSON.stringify(['bulk-mailbox-received-v1', org.id, event.id, id, accepted.id, evidence]);
  const sig = createHmac('sha256', Buffer.from(receiptKey, 'hex')).update(canonical).digest('hex');
  await assert.rejects(a.reconcile(event.id, id, accepted.id, evidence, '0'.repeat(64)), e => e.getStatus() === 404);
  await assert.rejects(a.reconcile('wrong', id, accepted.id, evidence, sig), e => e.getStatus() === 404);
  await Promise.all([a.reconcile(event.id, id, accepted.id, evidence, sig), b.reconcile(event.id, id, accepted.id, evidence, sig)]);
  assert.equal((await list(id)).receivedCount, 1);
  // A new service instance must read the persisted outcome, not a fresh zero.
  const restarted = new EventCommunicationBatchService(prisma, new AuthorizationService(prisma), {
    snapshot: async () => { throw new Error('Replay não pode recalcular a audiência'); },
  });
  const replay = await restarted.prepare(owner.id, event.id, { id, draftId, draftRevision: 1, filters: {} });
  const persisted = await list(id);
  for (const field of ['acceptedCount', 'receivedCount', 'pendingCount', 'claimedCount',
    'unknownCount', 'failedCount', 'cancelledCount']) {
    assert.equal(replay[field], persisted[field], 'Replay divergente: ' + field);
  }
  assert.equal(replay.receivedCount, 1);
  assert.equal(replay.cancelledCount, 1);
  assert.equal(await prisma.eventCommunicationBatch.count({ where: { eventId: event.id, id } }), 1);
  assert.equal(await prisma.eventCommunicationRecipient.count({ where: { eventId: event.id, batchId: id } }), 2);
  assert.equal(postKeys.size, 1, 'Replay não pode causar novo transporte');
  assert.equal(await prisma.auditLog.count({ where: { entityId: accepted.id, action: 'event.communication_mailbox_received' } }), 1);

  const revoked = await prepare();
  await a.start(owner.id, event.id, revoked);
  eligible = false;
  await a.drain(post);
  assert.equal((await list(revoked)).cancelledCount, 2);
  assert.equal(postKeys.size, 1);
  eligible = true;

  const uncertain = await prepare();
  await a.start(owner.id, event.id, uncertain);
  let calls = 0;
  const timeout = async () => { calls++; throw new Error('timeout after write'); };
  await a.drain(timeout);
  await b.drain(timeout);
  assert.equal(calls, 1);
  assert.equal((await list(uncertain)).unknownCount, 1);

  const retry = await prepare();
  await a.start(owner.id, event.id, retry);
  preflightFails = true;
  await a.drain(post);
  assert.equal((await list(retry)).pendingCount, 1);
  assert.equal(await b.drain(post), 0);
  preflightFails = false;
  await prisma.eventCommunicationRecipient.updateMany({ where: { batchId: retry, status: 'PENDING' }, data: { nextAttemptAt: new Date(0) } });
  await b.drain(post);
  assert.equal((await list(retry)).acceptedCount, 1);

  const exhausted = await prepare();
  await a.start(owner.id, event.id, exhausted);
  preflightFails = true;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await a.drain(post);
    const current = await list(exhausted);
    assert.equal(current.pendingCount, attempt < 3 ? 1 : 0);
    if (attempt < 3) await prisma.eventCommunicationRecipient.updateMany({ where: { batchId: exhausted, status: 'PENDING' }, data: { nextAttemptAt: new Date(0) } });
  }
  preflightFails = false;
  assert.equal((await list(exhausted)).failedCount, 1);
  assert.equal((await list(exhausted)).cancelledCount, 1);
  assert.equal(await b.drain(post), 0);
  assert.equal(postKeys.size, 2);

  const stale = await prepare();
  await a.start(owner.id, event.id, stale);
  await prisma.eventCommunicationRecipient.updateMany({ where: { batchId: stale },
    data: { status: 'CLAIMED', claimToken: randomUUID(), claimUntil: new Date(0) } });
  await b.drain(post);
  summary = await list(stale);
  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.status, 'UNKNOWN');
  assert.equal(postKeys.size, 2);
  const blocked = await prepare();
  for (const status of ['SUSPENDED', 'CANCELLED']) {
    await prisma.event.update({ where: { id: event.id }, data: { status } });
    await assert.rejects(a.start(owner.id, event.id, blocked), e => e.getStatus() === 409);
    assert.equal((await list(blocked)).status, 'PREPARED');
    assert.equal(await prisma.auditLog.count({ where: { entityId: blocked, action: 'event.communication_batch_started' } }), 0);
  }
  await prisma.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED' } });
  await a.start(owner.id, event.id, blocked);
  await prisma.event.update({ where: { id: event.id }, data: { status: 'SUSPENDED' } });
  await b.drain(post);
  assert.equal((await list(blocked)).cancelledCount, 2);
  assert.equal(postKeys.size, 2, 'Evento suspenso não pode iniciar transporte');
  await prisma.event.update({ where: { id: event.id }, data: { status: 'PUBLISHED' } });
  const raced = await prepare();
  await a.start(owner.id, event.id, raced);
  revokeAfterSnapshot = true;
  await a.drain(post);
  assert.equal((await list(raced)).cancelledCount, 2);
  assert.equal(postKeys.size, 2, 'Revogação concluída após snapshot deve bloquear transporte');
  assert.equal((await area.eventCommunicationConsent(event.slug, 'Bearer ' + accessToken)).consented, false);
});
