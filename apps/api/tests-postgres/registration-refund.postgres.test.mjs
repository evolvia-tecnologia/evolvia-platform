// Executa contra um PostgreSQL descartável com as migrations aplicadas (DATABASE_URL).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test, { after, before } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { AuthorizationService } from '../dist/authorization.service.js';
import { participantHash } from '../dist/participant-area-policy.js';
import { RegistrationRefundService } from '../dist/registration-refund.service.js';

const run = randomBytes(4).toString('hex');
const prisma = new PrismaClient();
const refunds = new RegistrationRefundService(prisma, new AuthorizationService(prisma));
const people = {};
let organizationId;
let otherOrganizationId;
const reason = 'Não poderei comparecer a este evento.';
const note = 'A inscrição está dentro da regra aceita.';

function digest() {
  return randomBytes(32).toString('hex');
}

async function user(key, extra = {}) {
  people[key] = await prisma.user.create({
    data: { name: `PG ${key}`, email: `${key}-${run}@evolvia-ci.local`, passwordHash: 'x', ...extra },
  });
  return people[key];
}

async function insertEvent(orgId, data = {}) {
  return prisma.event.create({
    data: {
      ownerId: people.owner.id,
      organizationId: orgId,
      name: `Reembolso ${run}`,
      slug: `reembolso-${run}-${randomBytes(3).toString('hex')}`,
      eventType: 'Outro tipo de evento',
      format: 'IN_PERSON',
      registrationMode: 'PAID',
      status: 'PUBLISHED',
      ...data,
    },
  });
}

async function catalog(event) {
  const created = await prisma.eventRegistrationCatalog.create({
    data: { organizationId: event.organizationId, eventId: event.id },
  });
  const category = await prisma.eventRegistrationCategory.create({
    data: {
      organizationId: event.organizationId,
      eventId: event.id,
      catalogId: created.id,
      code: `cat-${randomBytes(2).toString('hex')}`,
      name: 'Geral',
    },
  });
  const lot = await prisma.eventRegistrationLot.create({
    data: {
      organizationId: event.organizationId,
      eventId: event.id,
      categoryId: category.id,
      code: `lot-${randomBytes(2).toString('hex')}`,
      name: 'Lote',
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      endsAt: new Date('2026-12-31T00:00:00.000Z'),
      priceCents: 15000,
    },
  });
  return { category, lot };
}

async function reservation(event, lot, category, input) {
  const confirmed = input.status === 'CONFIRMED';
  return prisma.eventRegistrationReservation.create({
    data: {
      organizationId: event.organizationId,
      eventId: event.id,
      categoryId: category.id,
      lotId: lot.id,
      protocol: `EVO-${randomBytes(8).toString('hex').toUpperCase()}`,
      idempotencyKeyHash: digest(),
      payloadHash: digest(),
      identityHash: input.identityHash,
      emailHash: input.emailHash,
      registrationData: { channel: 'refund-test' },
      basePriceCents: input.priceCents,
      finalPriceCents: input.priceCents,
      status: input.status,
      expiresAt: confirmed ? null : new Date(Date.now() + 3_600_000),
      confirmedAt: confirmed ? new Date('2026-10-01T12:00:00.000Z') : null,
    },
  });
}

async function checkout(row, status) {
  return prisma.eventRegistrationCheckout.create({
    data: {
      organizationId: row.organizationId,
      eventId: row.eventId,
      reservationId: row.id,
      idempotencyKeyHash: digest(),
      requestHash: digest(),
      amountCents: row.finalPriceCents,
      expiresAt: new Date(Date.now() + 3_600_000),
      status,
      paidAt: status === 'PAID' ? new Date('2026-10-01T12:05:00.000Z') : null,
    },
  });
}

async function link(userId, identityHash, email) {
  const emailHash = participantHash(email.trim().toLowerCase());
  await prisma.participantIdentityLink.create({ data: { userId, identityHash, emailHash } });
  return emailHash;
}

async function rejects(promise, status, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.getStatus?.(), status, error.message);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

before(async () => {
  await user('owner');
  await user('operator');
  await user('viewer');
  await user('outsider');
  await user('buyer', { emailVerifiedAt: new Date('2026-09-01T00:00:00.000Z') });
  await user('unverified');
  const organization = await prisma.organization.create({
    data: { name: `Org ${run}`, slug: `org-${run}`, createdById: people.owner.id },
  });
  organizationId = organization.id;
  const other = await prisma.organization.create({
    data: { name: `Outra ${run}`, slug: `outra-${run}`, createdById: people.outsider.id },
  });
  otherOrganizationId = other.id;
  await prisma.organizationMembership.createMany({
    data: [
      { organizationId, userId: people.owner.id, role: 'OWNER' },
      { organizationId, userId: people.operator.id, role: 'OPERATOR' },
      { organizationId, userId: people.viewer.id, role: 'VIEWER' },
      { organizationId: otherOrganizationId, userId: people.outsider.id, role: 'OWNER' },
    ],
  });
});

after(async () => {
  await prisma.event.updateMany({
    where: { name: { startsWith: `Reembolso ${run}` }, status: 'PUBLISHED' },
    data: { status: 'CANCELLED' },
  });
  await prisma.$disconnect();
});

test('a janela canônica, a data ausente e o fuso ausente não inventam elegibilidade', async () => {
  const event = await insertEvent(organizationId, {
    startDate: new Date('2026-11-01T03:00:00.000Z'),
    timeZone: 'America/Sao_Paulo',
  });
  const unpublished = await refunds.publicPolicy(event.slug, new Date('2026-10-01T00:00:00.000Z'));
  assert.equal(unpublished.published, false);
  assert.equal(unpublished.eligible, null);
  assert.equal(JSON.stringify(unpublished).includes('@'), false);

  const pendingDate = await insertEvent(organizationId, { timeZone: 'America/Sao_Paulo' });
  await refunds.savePolicy(people.owner.id, pendingDate.id, { window: 'DAYS_30' });
  const missingStart = await refunds.publicPolicy(pendingDate.slug);
  assert.equal(missingStart.pending, 'START_DATE');
  assert.equal(missingStart.eligible, null);
  assert.equal(missingStart.deadline, null);

  const pendingZone = await insertEvent(organizationId, { startDate: new Date('2026-11-01T03:00:00.000Z') });
  await refunds.savePolicy(people.owner.id, pendingZone.id, { window: 'DAYS_7' });
  const missingZone = await refunds.publicPolicy(pendingZone.slug);
  assert.equal(missingZone.pending, 'TIME_ZONE');
  assert.equal(missingZone.eligible, null);

  await refunds.savePolicy(people.owner.id, event.id, { window: 'DAYS_1' });
  const atLimit = await refunds.publicPolicy(event.slug, new Date('2026-10-31T03:00:00.000Z'));
  assert.equal(atLimit.eligible, true);
  assert.equal(atLimit.deadline, '2026-10-31T03:00:00.000Z');
  const after = await refunds.publicPolicy(event.slug, new Date('2026-10-31T03:00:00.001Z'));
  assert.equal(after.eligible, false);
  const again = await refunds.savePolicy(people.owner.id, event.id, { window: 'DAYS_1' });
  assert.equal(again.version, 1);
  const draft = await insertEvent(organizationId, { status: 'SETUP', slug: `rascunho-${run}` });
  await rejects(refunds.publicPolicy(draft.slug), 404);
});

test('a compra congela a versão e uma mudança posterior não reescreve o prazo', async () => {
  const event = await insertEvent(organizationId, {
    startDate: new Date('2026-11-01T03:00:00.000Z'),
    timeZone: 'America/Sao_Paulo',
  });
  const { category, lot } = await catalog(event);
  await refunds.savePolicy(people.owner.id, event.id, { window: 'DAYS_1' });
  const identityHash = digest();
  const emailHash = await link(people.buyer.id, identityHash, people.buyer.email);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED',
    priceCents: 15000,
    identityHash,
    emailHash,
  });
  await checkout(row, 'PAID');
  const acceptedAt = new Date('2026-10-01T15:00:00.000Z');
  const acceptance = await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: row.id,
  }, acceptedAt));
  assert.equal(acceptance.window, 'DAYS_1');
  assert.equal(acceptance.version, 1);
  assert.equal(acceptance.deadlineAt.toISOString(), '2026-10-31T03:00:00.000Z');
  const replay = await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: row.id,
  }, new Date('2026-10-20T00:00:00.000Z')));
  assert.equal(replay.acceptedAt.toISOString(), acceptedAt.toISOString());

  await refunds.savePolicy(people.owner.id, event.id, { window: 'NONE' });
  await prisma.event.update({ where: { id: event.id }, data: { startDate: new Date('2026-12-01T03:00:00.000Z') } });
  const frozen = await prisma.registrationRefundAcceptance.findUniqueOrThrow({ where: { reservationId: row.id } });
  assert.equal(frozen.window, 'DAYS_1');
  assert.equal(frozen.deadlineAt.toISOString(), '2026-10-31T03:00:00.000Z');
  const view = await refunds.accountView(people.buyer.id, event.slug, new Date('2026-10-15T00:00:00.000Z'));
  assert.equal(view.current.window, 'NONE');
  assert.equal(view.accepted.window, 'DAYS_1');
  assert.equal(view.accepted.eligible, true);

  const lateIdentity = digest();
  const lateEmail = `tarde-${run}@evolvia-ci.local`;
  const lateUser = await user('late', { email: lateEmail, emailVerifiedAt: new Date() });
  const lateHash = await link(lateUser.id, lateIdentity, lateEmail);
  const lateRow = await reservation(event, lot, category, {
    status: 'CONFIRMED',
    priceCents: 15000,
    identityHash: lateIdentity,
    emailHash: lateHash,
  });
  await checkout(lateRow, 'PAID');
  await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: lateRow.id,
  }, new Date('2026-10-20T00:00:00.000Z')));
  await rejects(
    refunds.requestFromAccount(lateUser.id, event.slug, { reason }, new Date('2026-10-20T00:00:00.000Z')),
    409,
    /nenhum momento/u,
  );
});

test('pedido repetido ou concorrente permanece único e a aprovação não devolve dinheiro', async () => {
  const event = await insertEvent(organizationId, { timeZone: 'America/Sao_Paulo' });
  const sibling = await insertEvent(organizationId);
  const other = await insertEvent(otherOrganizationId);
  const { category, lot } = await catalog(event);
  await refunds.savePolicy(people.owner.id, event.id, { window: 'ANYTIME' });
  const identityHash = digest();
  const emailHash = await link(people.buyer.id, identityHash, people.buyer.email);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED',
    priceCents: 9000,
    identityHash,
    emailHash,
  });
  await checkout(row, 'PAID');
  await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: row.id,
  }, new Date('2026-10-02T00:00:00.000Z')));

  const token = digest();
  await prisma.participantAccessSession.create({
    data: {
      organizationId,
      eventId: event.id,
      reservationId: row.id,
      tokenHash: participantHash(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: { status: 'SUSPENDED' } });
  await rejects(refunds.publicPolicy(event.slug), 404);
  assert.equal((await refunds.accountView(people.buyer.id, event.slug)).protocol, row.protocol);
  const seen = await refunds.participantView(event.slug, `Bearer ${token}`);
  assert.equal(seen.protocol, row.protocol);
  assert.equal(seen.paid, true);
  await rejects(refunds.participantView(event.slug, `Bearer ${digest()}`), 401);

  const [first, second] = await Promise.all([
    refunds.requestFromAccount(people.buyer.id, event.slug, { reason }),
    refunds.requestFromSession(event.slug, `Bearer ${token}`, { reason: 'Quero cancelar minha participação agora.' }),
  ]);
  assert.equal(first.id, second.id);
  assert.equal(await prisma.registrationRefundRequest.count({ where: { reservationId: row.id } }), 1);
  const replay = await refunds.requestFromAccount(people.buyer.id, event.slug, { reason });
  assert.equal(replay.id, first.id);
  assert.equal(replay.statusLabel, 'Em análise');

  const unpaid = await reservation(event, lot, category, {
    status: 'PENDING_PAYMENT',
    priceCents: 9000,
    identityHash: digest(),
    emailHash: digest(),
  });
  await checkout(unpaid, 'CREATING');
  const unpaidToken = digest();
  await prisma.participantAccessSession.create({
    data: {
      organizationId,
      eventId: event.id,
      reservationId: unpaid.id,
      tokenHash: participantHash(unpaidToken),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  await rejects(refunds.requestFromSession(event.slug, `Bearer ${unpaidToken}`, { reason }), 409, /inscrição paga/u);

  const stranger = digest();
  await link(people.outsider.id, stranger, people.outsider.email);
  await prisma.user.update({ where: { id: people.outsider.id }, data: { emailVerifiedAt: new Date() } });
  await rejects(refunds.requestFromAccount(people.outsider.id, event.slug, { reason }), 404, /Inscrição paga não encontrada/u);
  await rejects(refunds.accountView(people.unverified.id, event.slug), 404);

  await rejects(refunds.savePolicy(people.operator.id, event.id, { window: 'NONE' }), 404, /Organização não encontrada/u);
  await rejects(refunds.decide(people.operator.id, event.id, first.id, { decision: 'APPROVE', note }), 404, /Organização não encontrada/u);
  await rejects(refunds.listRequests(people.viewer.id, event.id), 404);
  await rejects(refunds.listRequests(people.outsider.id, event.id), 404);
  await rejects(refunds.decide(people.owner.id, sibling.id, first.id, { decision: 'APPROVE', note }), 404, /Pedido não encontrado/u);
  await rejects(refunds.decide(people.outsider.id, other.id, first.id, { decision: 'APPROVE', note }), 404);

  const approved = await refunds.decide(people.owner.id, event.id, first.id, { decision: 'APPROVE', note });
  assert.equal(approved.statusLabel, 'Aprovado, aguardando processamento');
  assert.equal(approved.registrationStatus, 'CONFIRMED');
  assert.equal(approved.checkoutStatus, 'PAID');
  const stored = await prisma.eventRegistrationReservation.findUniqueOrThrow({
    where: { id: row.id },
    include: { checkout: true, checkIn: true, refundRequest: true },
  });
  assert.equal(stored.status, 'CONFIRMED');
  assert.equal(stored.checkout.status, 'PAID');
  assert.equal(stored.checkIn, null);
  assert.equal(stored.refundRequest.status, 'APPROVED');
  await rejects(refunds.decide(people.owner.id, event.id, first.id, { decision: 'REJECT', note }), 409, /já foi analisado/u);

  const listed = await refunds.listRequests(people.owner.id, event.id);
  assert.equal(listed.items.some((item) => item.id === first.id), true);
  assert.equal(JSON.stringify(listed).includes(people.buyer.email), false);
  const otherList = await refunds.listRequests(people.outsider.id, other.id);
  assert.equal(otherList.items.length, 0);
  const audits = await prisma.auditLog.findMany({
    where: { eventId: event.id, action: { in: ['refund.policy_accepted', 'refund.requested', 'refund.approved'] } },
    select: { action: true, metadata: true },
  });
  assert.equal(new Set(audits.map((item) => item.action)).size, 3);
  assert.equal(JSON.stringify(audits).includes(people.buyer.email), false);
});

test('compra sem regra ou com pendência congelada não ganha elegibilidade depois', async () => {
  const event = await insertEvent(organizationId);
  const { category, lot } = await catalog(event);
  const identityHash = digest();
  const email = `semregra-${run}@evolvia-ci.local`;
  const person = await user('semregra', { email, emailVerifiedAt: new Date() });
  const emailHash = await link(person.id, identityHash, email);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED',
    priceCents: 5000,
    identityHash,
    emailHash,
  });
  await checkout(row, 'PAID');
  const missing = await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: row.id,
  }, new Date()));
  assert.equal(missing, null);
  await rejects(refunds.requestFromAccount(person.id, event.slug, { reason }), 409, /não foi registrada/u);

  await refunds.savePolicy(people.owner.id, event.id, { window: 'DAYS_30' });
  const pendingIdentity = digest();
  const pendingEmail = `pendente-${run}@evolvia-ci.local`;
  const pendingUser = await user('pendente', { email: pendingEmail, emailVerifiedAt: new Date() });
  const pendingHash = await link(pendingUser.id, pendingIdentity, pendingEmail);
  const pendingRow = await reservation(event, lot, category, {
    status: 'CONFIRMED',
    priceCents: 5000,
    identityHash: pendingIdentity,
    emailHash: pendingHash,
  });
  await checkout(pendingRow, 'PAID');
  const pendingAcceptance = await prisma.$transaction((tx) => refunds.recordAcceptance(tx, {
    eventId: event.id,
    organizationId,
    reservationId: pendingRow.id,
  }, new Date('2026-10-03T00:00:00.000Z')));
  assert.equal(pendingAcceptance.pendingCode, 'START_DATE');
  assert.equal(pendingAcceptance.deadlineAt, null);
  await prisma.event.update({
    where: { id: event.id },
    data: { startDate: new Date('2026-12-20T03:00:00.000Z'), timeZone: 'America/Sao_Paulo' },
  });
  await rejects(
    refunds.requestFromAccount(pendingUser.id, event.slug, { reason }, new Date('2026-10-04T00:00:00.000Z')),
    409,
    /Na compra, a data de início ainda não estava definida/u,
  );
});

test('preparação individual reserva centavos uma vez e preserva pagamento e inscrição', async () => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, { status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest() });
  const paid = await checkout(row, 'PAID');
  const request = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  const prepare = (amountCents, userId = people.owner.id, eventId = event.id) =>
    refunds.prepare(userId, eventId, request.id, { amountCents });
  await rejects(prepare(900, people.operator.id), 404);
  await rejects(prepare(900, people.outsider.id), 404);
  await rejects(prepare(900, people.owner.id, 'evento-inexistente'), 404);
  await rejects(prepare(1.5), 400);
  await rejects(prepare(1201), 409);
  await prisma.registrationRefundRequest.update({where:{ id:request.id },data:{status:'REQUESTED'}});
  await rejects(prepare(900), 409);
  await prisma.registrationRefundRequest.update({where:{ id:request.id },data:{status:'APPROVED'}});
  const [first, replay] = await Promise.all([prepare(900), prepare(900)]);
  assert.deepEqual(first, replay);
  assert.deepEqual(first, { id: request.id, amountCents: 900, moneyReturned: false, processingStatus: 'AWAITING_PAYMENT_REFERENCE' });
  await rejects(prepare(901), 409);
  const saved = await prisma.registrationRefundRequest.findUniqueOrThrow({where:{id:request.id}});
  assert.equal(saved.preparedCheckoutId, paid.id);
  assert.equal(saved.preparedOrderCheckoutId, null);
  assert.equal(saved.preparedAmountCents, 900);
  const listed = await refunds.listRequests(people.owner.id, event.id);
  assert.equal(listed.items.find(item => item.id === request.id)?.preparedAmountCents, 900);
  assert.equal(await prisma.auditLog.count({where:{entityId:request.id,action:'refund.prepared'}}),1);
  assert.equal((await prisma.eventRegistrationCheckout.findUniqueOrThrow({where:{id:paid.id}})).status,'PAID');
  assert.equal((await prisma.eventRegistrationReservation.findUniqueOrThrow({where:{id:row.id}})).status,'CONFIRMED');
});

test('pedidos simultâneos de uma compra múltipla compartilham o saldo do checkout', async () => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const scope = { organizationId, eventId: event.id };
  const order = await prisma.eventRegistrationOrder.create({ data: {
    ...scope, idempotencyKeyHash: digest(), payloadHash: digest(), subtotalCents: 2000,
  } });
  const group = await prisma.eventRegistrationOrderCheckout.create({ data: {
    ...scope, orderId:order.id, idempotencyKeyHash:digest(), requestHash:digest(),
    status:'PAID', paidAt:new Date(), expiresAt:new Date(), amountCents:1500,
  } });
  const requests = [];
  for (const position of [0, 1]) {
    const row = await reservation(event, lot, category, { status:'CONFIRMED', priceCents:1000, identityHash:digest(), emailHash:digest() });
    await prisma.eventRegistrationOrderEntry.create({ data: {
      ...scope, orderId:order.id, position, categoryId:category.id, lotId:lot.id,
      identityHash:row.identityHash, emailHash:row.emailHash, reservationId:row.id, basePriceCents:1000, finalPriceCents:1000,
    } });
    requests.push(await prisma.registrationRefundRequest.create({ data: { ...scope, reservationId:row.id, reason, status:'APPROVED' } }));
  }
  const results = await Promise.allSettled(requests.map(req => refunds.prepare(people.owner.id,event.id,req.id,{amountCents:1000})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const index = results.findIndex(r=>r.status==='rejected');
  assert.match(results[index].reason.message,/saldo disponível/u);
  await refunds.prepare(people.owner.id,event.id,requests[index].id,{amountCents:500});
  const allocated = await prisma.registrationRefundRequest.aggregate({ where:{ ...scope, preparedOrderCheckoutId:group.id },_sum:{preparedAmountCents:true} });
  assert.equal(allocated._sum.preparedAmountCents,1500);
});

test('a referência de sandbox fica no pedido preparado uma vez, com autorização e auditoria', async t => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, { status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest() });
  const paid = await checkout(row, 'PAID');
  const providerCheckoutId = 'checkout_' + digest();
  await prisma.eventRegistrationCheckout.update({ where: { id: paid.id }, data: { providerCheckoutId } });
  const request = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  const resolve = (actor = people.owner.id) => refunds.resolveSandboxPayment(actor, event.id, request.id);
  const orgKey = 'ASAAS_REFUND_SANDBOX_ORGANIZATION_ID';
  const tokenKey = 'ASAAS_REFUND_SANDBOX_TOKEN';
  const prior = [process.env[orgKey], process.env[tokenKey]];
  t.after(() => [orgKey, tokenKey].forEach((key, i) => {
    if (prior[i] === undefined) delete process.env[key]; else process.env[key] = prior[i];
  }));
  process.env[orgKey] = 'outra-organizacao';
  process.env[tokenKey] = 'fixture';
  const paymentId = 'pay_' + digest();
  const transport = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.origin, 'https://api-sandbox.asaas.com');
    assert.equal(url.searchParams.get('checkoutSession'), providerCheckoutId);
    return Response.json({ totalCount: 1, hasMore: false, data: [{ id: paymentId, checkoutSession: providerCheckoutId }] });
  });
  await rejects(resolve(), 409);
  await refunds.prepare(people.owner.id, event.id, request.id, { amountCents: 900 });
  await rejects(resolve(people.operator.id), 404);
  await rejects(resolve(), 503);
  assert.equal(transport.mock.callCount(), 0);
  process.env[orgKey] = organizationId;
  process.env[tokenKey] = '   ';
  await rejects(resolve(), 503);
  assert.equal(transport.mock.callCount(), 0);
  process.env[tokenKey] = 'fixture';
  transport.mock.mockImplementationOnce(async () => new Response('detalhe reservado', { status: 503 }));
  await assert.rejects(resolve(), error => {
    assert.equal(error.getStatus(), 503);
    assert.equal(error.cause, 'HTTP_503');
    assert.doesNotMatch(JSON.stringify(error.getResponse()), /HTTP_503|detalhe reservado/u);
    return true;
  });
  const member = await prisma.organizationMembership.findFirstOrThrow({where:{organizationId,userId:people.owner.id}});
  transport.mock.mockImplementationOnce(async url => {
    await prisma.organizationMembership.update({where:{id:member.id},data:{role:'VIEWER'}});
    return Response.json({totalCount:1, hasMore:false, data:[{id:paymentId,checkoutSession:providerCheckoutId}]});
  });
  try {
    await rejects(resolve(),409);
    assert.equal((await prisma.registrationRefundRequest.findUniqueOrThrow({where:{id:request.id}})).sandboxPaymentId,null);
  } finally {
    await prisma.organizationMembership.update({where:{id:member.id},data:{role:'OWNER'}});
  }
  const results = await Promise.all([resolve(), resolve()]);
  assert.deepEqual(results[0], { id: request.id, processingStatus: 'SANDBOX_PAYMENT_IDENTIFIED', moneyReturned: false });
  assert.deepEqual(results[0], results[1]);
  const count = transport.mock.callCount();
  assert.deepEqual(await resolve(), results[0]);
  assert.equal(transport.mock.callCount(), count);
  assert.equal((await prisma.registrationRefundRequest.findUniqueOrThrow({where:{id:request.id}})).sandboxPaymentId, paymentId);
  assert.equal(await prisma.auditLog.count({where:{entityId:request.id,action:'refund.sandbox_payment_identified'}}),1);
  assert.equal((await refunds.prepare(people.owner.id,event.id,request.id,{amountCents:900})).processingStatus,'SANDBOX_PAYMENT_IDENTIFIED');
});

test('estorno simulado integral e parcial concilia uma vez por pedido em evento suspenso', async t => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const key = 'EVOLVIA_REFUND_SIMULATION_ORGANIZATION_ID';
  const sandbox = 'ASAAS_REFUND_SANDBOX_ORGANIZATION_ID';
  const token = 'ASAAS_REFUND_SANDBOX_TOKEN';
  const previous = [key, sandbox, token].map(name => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  process.env[sandbox] = organizationId;
  process.env[token] = 'simulado';
  for (const amountCents of [1200, 750]) {
    const row = await reservation(event, lot, category, { status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest() });
    const paid = await checkout(row, 'PAID');
    const request = await prisma.registrationRefundRequest.create({ data: {
      organizationId, eventId: event.id, reservationId: row.id, status: 'APPROVED', reason,
    } });
    const reconciledAt = new Date('2026-11-19T19:15:00Z');
    const command = (action, actor = people.owner.id, now = reconciledAt) => refunds.mockRefund(actor,event.id,request.id,action,now);
    delete process.env[key];
    await rejects(command('ISSUE'),404);
    process.env[key] = organizationId;
    await rejects(command('ISSUE'),409);
    await refunds.prepare(people.owner.id,event.id,request.id,{amountCents});
    await rejects(command('ISSUE'),409);
    const paymentId = 'pay_' + digest();
    await prisma.registrationRefundRequest.update({where:{id:request.id},data:{sandboxPaymentId:paymentId}});
    await prisma.event.update({where:{id:event.id},data:{status:'SUSPENDED'}});
    await rejects(command('ISSUE',people.operator.id),404);
    await rejects(command('ISSUE',people.outsider.id),404);
    await rejects(command('RECONCILE'),409);
    process.env[sandbox] = otherOrganizationId;
    await rejects(command('ISSUE'),404);
    process.env[sandbox] = organizationId;
    assert.equal(await prisma.mockRefundReceipt.count({where:{requestId:request.id}}),0);
    const sends = await Promise.all(Array.from({length:8},()=>command('ISSUE')));
    assert.deepEqual(sends[0],{id:request.id, amountCents, simulated:true, moneyReturned:false, mockRefundStatus:'ISSUED'});
    assert.ok(sends.every(x=>x.mockRefundStatus==='ISSUED'));
    await prisma.mockRefundReceipt.update({where:{requestId:request.id},data:{amountCents:1}});
    await rejects(command('RECONCILE'),409);
    assert.equal((await prisma.mockRefundReceipt.findUniqueOrThrow({where:{requestId:request.id}})).reconciledAt,null);
    await prisma.mockRefundReceipt.update({where:{requestId:request.id},data:{amountCents}});
    process.env[token] = ' ';
    await rejects(command('RECONCILE'),404);
    assert.equal((await prisma.mockRefundReceipt.findUniqueOrThrow({where:{requestId:request.id}})).reconciledAt,null);
    process.env[token] = 'simulado';
    const confirmations = await Promise.all(Array.from({length:8},()=>command('RECONCILE')));
    assert.ok(confirmations.every(x=>x.moneyReturned===false && x.mockRefundStatus==='RECONCILED'));
    assert.deepEqual(await command('ISSUE'),confirmations[0]);
    await command('RECONCILE', people.owner.id, new Date('2026-11-20T19:15:00Z'));
    const stored = await prisma.mockRefundReceipt.findUniqueOrThrow({where:{requestId:request.id}});
    assert.equal(stored.reconciledAt.toISOString(), reconciledAt.toISOString());
    for(const action of ['refund.mock_issued','refund.mock_reconciled']) {
      assert.equal(await prisma.auditLog.count({where:{entityId:request.id,action}}),1);
    }
    assert.equal((await refunds.listRequests(people.owner.id,event.id)).items.find(x=>x.id===request.id).mockRefundStatus,'RECONCILED');
    assert.equal((await prisma.eventRegistrationCheckout.findUniqueOrThrow({where:{id:paid.id}})).status,'PAID');
  }
});

test('capacidade de simulação da página exige OWNER ativo e ambas as configurações da organização', async t => {
  const event = await insertEvent(organizationId);
  const other = await insertEvent(otherOrganizationId);
  const simulation = 'EVOLVIA_REFUND_SIMULATION_ORGANIZATION_ID';
  const sandbox = 'ASAAS_REFUND_SANDBOX_ORGANIZATION_ID';
  const token = 'ASAAS_REFUND_SANDBOX_TOKEN';
  const execution = 'ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID';
  const saved = [simulation, sandbox, token, execution].map(key => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env[simulation] = organizationId;
  process.env[sandbox] = organizationId;
  process.env[token] = 'token-sintetico';
  const list = () => refunds.listRequests(people.owner.id, event.id, { status: 'APPROVED' });
  delete process.env[execution];
  assert.deepEqual(await list(), { items: [], nextCursor: null, canSimulateRefund: true, canProcessSandboxRefund: false });
  process.env[execution] = organizationId;
  assert.equal((await list()).canProcessSandboxRefund, true);
  process.env[execution] = otherOrganizationId;
  assert.equal((await list()).canProcessSandboxRefund, false);
  process.env[execution] = organizationId;
  assert.equal((await refunds.listRequests(people.outsider.id, other.id)).canProcessSandboxRefund, false);
  assert.equal((await refunds.listRequests(people.outsider.id, other.id)).canSimulateRefund, false);
  await rejects(refunds.listRequests(people.outsider.id, event.id), 404);
  for (const role of ['ADMIN','MANAGER','OWNER']) {
    const member = await user('cap-' + role);
    await prisma.organizationMembership.create({data:{organizationId,userId:member.id,role,status:role==='OWNER'?'SUSPENDED':'ACTIVE'}});
    if (role === 'OWNER') await rejects(refunds.listRequests(member.id, event.id),404);
    else {
      const page = await refunds.listRequests(member.id,event.id);
      assert.equal(page.canSimulateRefund, false);
      assert.equal(page.canProcessSandboxRefund, false);
    }
  }
  for (const key of [simulation,sandbox,token]) {
    const original=process.env[key];
    process.env[key]=key===token?'   ':otherOrganizationId;
    assert.equal((await list()).canSimulateRefund,false);
    delete process.env[key];
    assert.equal((await list()).canSimulateRefund,false);
    process.env[key]=original;
  }
});

test('cancelar uma inscrição paga preserva a preparação do reembolso aprovado', async () => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest(),
  });
  const paid = await checkout(row, 'PAID');
  const request = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  await prisma.eventRegistrationReservation.update({ where: { id: row.id }, data: { status: 'CANCELLED' } });
  const prepare = () => refunds.prepare(people.owner.id, event.id, request.id, { amountCents: 1200 });
  await prisma.eventRegistrationCheckout.update({ where: { id: paid.id }, data: { paidAt: null } });
  await rejects(prepare(), 409);
  await prisma.eventRegistrationCheckout.update({ where: { id: paid.id }, data: { paidAt: paid.paidAt } });
  const first = await prepare();
  assert.equal(first.moneyReturned, false);
  assert.deepEqual(await prepare(), first);
  assert.equal(await prisma.auditLog.count({ where: { entityId: request.id, action: 'refund.prepared' } }), 1);
  const saved = await prisma.eventRegistrationReservation.findUniqueOrThrow({ where: { id: row.id } });
  assert.equal(saved.status, 'CANCELLED');
});

async function verifyRefundRecovery(t, amountCents, refundEvent) {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, { status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest() });
  const checkoutRow = await checkout(row, 'PAID');
  const checkoutId = 'checkout_' + digest();
  const paymentId = 'pay_' + digest();
  await prisma.eventRegistrationCheckout.update({ where: { id: checkoutRow.id }, data: { providerCheckoutId: checkoutId } });
  const req = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  await refunds.prepare(people.owner.id, event.id, req.id, { amountCents });
  await prisma.registrationRefundRequest.update({ where: { id: req.id }, data: { sandboxPaymentId: paymentId } });
  const config = { ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: organizationId, ASAAS_REFUND_SANDBOX_WEBHOOK_TOKEN: 'webhook-fixture', ASAAS_REFUND_SANDBOX_TOKEN: 'fixture' };
  for (const [key, value] of Object.entries(config)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  let posts = 0;
  let history = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api-sandbox.asaas.com');
    if (init.method === 'GET') {
      assert.equal(url.pathname, '/v3/payments/' + paymentId);
      return Response.json({ id: paymentId, checkoutSession: checkoutId, billingType: 'PIX', value: 12,
        status: 'RECEIVED', refunds: history });
    }
    assert.equal(url.pathname, '/v3/payments/' + paymentId + '/refund');
    posts++;
    const body = JSON.parse(init.body);
    assert.deepEqual(body, { value: amountCents / 100, description: 'Evolvia/' + req.id });
    history = [{ ...body, status: 'PENDING' }];
    throw new Error('timeout após recebimento');
  });
  const run = service => service.processSandboxRefund(people.owner.id, event.id, req.id);
  await rejects(refunds.processSandboxRefund(people.outsider.id, event.id, req.id), 404);
  const results = await Promise.all([run(refunds), run(refunds)]);
  assert.ok(results.every(result => result.processingStatus === 'PROCESSING'));
  const listed = async () => (await refunds.listRequests(people.owner.id, event.id)).items.find(row => row.id === req.id);
  assert.equal((await listed()).sandboxProcessingStatus, 'PROCESSING');
  assert.equal((await listed()).canRetrySandboxRefund, false);
  assert.equal(posts, 1);
  const restarted = new RegistrationRefundService(prisma, new AuthorizationService(prisma));
  const notification = { event: refundEvent, payment: { id: paymentId, status: 'REFUNDED' } };
  const notify = (header = 'webhook-fixture') => restarted.reconcileSandboxWebhook(header, notification);
  const { NestFactory } = await import('@nestjs/core');
  const { Module } = await import('@nestjs/common');
  const { RegistrationRefundPublicController } = await import('../dist/registration-refund.controller.js');
  const { request: httpRequest } = await import('node:http');
  class WebhookTestModule {}
  Module({ controllers: [RegistrationRefundPublicController], providers: [
    { provide: RegistrationRefundService, useValue: restarted },
  ] })(WebhookTestModule);
  const app = await NestFactory.create(WebhookTestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const webhookUrl = new URL('/public/integrations/asaas/sandbox/refunds/webhook', await app.getUrl());
  const postWebhook = header => new Promise((resolve, reject) => {
    const call = httpRequest(webhookUrl, { method: 'POST', headers: {
      'content-type': 'application/json', 'asaas-access-token': header,
    } }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    call.on('error', reject);
    call.end(JSON.stringify(notification));
  });
  assert.equal(await postWebhook('invalid'), 401);
  await notify();
  const localStatus = async () => (await prisma.$queryRaw`SELECT status FROM "SandboxRefundOperation" WHERE "requestId" = ${req.id}`)[0].status;
  assert.equal(await localStatus(), 'PROCESSING');
  history[0].status = 'DONE';
  process.env.ASAAS_REFUND_SANDBOX_ORGANIZATION_ID = 'org-other';
  process.env.ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID = 'org-other';
  await notify();
  assert.equal(await localStatus(), 'PROCESSING');
  process.env.ASAAS_REFUND_SANDBOX_ORGANIZATION_ID = organizationId;
  process.env.ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID = organizationId;
  assert.deepEqual(await Promise.all([postWebhook('webhook-fixture'), postWebhook('webhook-fixture')]), [200, 200]);
  assert.equal(await localStatus(), 'RECONCILED');
  assert.equal((await listed()).sandboxProcessingStatus, 'RECONCILED');
  assert.equal((await listed()).canRetrySandboxRefund, false);
  notification.event = 'PAYMENT_REFUND_IN_PROGRESS';
  history[0].status = 'PENDING';
  assert.equal(await postWebhook('webhook-fixture'), 200);
  assert.equal(await localStatus(), 'RECONCILED');
  for (let i = 0; i < 2; i++) {
    const result = await run(restarted);
    assert.equal(result.processingStatus, 'RECONCILED');
    assert.equal(result.sandboxRefundConfirmed, true);
    assert.equal(result.moneyReturned, false);
  }
  assert.equal(posts, 1);
  const [record] = await prisma.$queryRaw`SELECT * FROM "SandboxRefundOperation" WHERE "requestId" = ${req.id}`;
  assert.equal(record.amountCents, amountCents);
  assert.equal(record.attempts, 1);
  assert.ok(record.reconciledAt);
  const { verifySandboxRefund } = await import('../scripts/verify-sandbox-refund.mjs');
  await assert.rejects(verifySandboxRefund(prisma, event.id, req.id), /pendente/);
  await assert.rejects(verifySandboxRefund(prisma, 'outro-evento', req.id), /indisponível/);
  history[0].status = 'DONE';
  const proof = await verifySandboxRefund(prisma, event.id, req.id);
  assert.match(proof.evidenceHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(proof, { environment: 'SANDBOX', status: 'RECONCILED', amountCents, evidenceHash: proof.evidenceHash });
  assert.deepEqual(await verifySandboxRefund(prisma, event.id, req.id), proof);
  assert.equal(posts, 1);
  // Rebuild the local projection using the persisted provider history.
  await prisma.$executeRaw`DELETE FROM "SandboxRefundOperation" WHERE "requestId" = ${req.id}`;
  for (const invalid of [(amountCents + 0.1) / 100, (amountCents / 100).toFixed(2), (amountCents + 1) / 100, null]) {
    history[0].value = invalid;
    await rejects(run(restarted), 409);
  }
  history[0].value = amountCents / 100;
  const recovered = await Promise.all([run(restarted), run(refunds)]);
  assert.ok(recovered.every(result => result.sandboxRefundConfirmed));
  assert.equal(posts, 1);
  const [restored] = await prisma.$queryRaw`SELECT * FROM "SandboxRefundOperation" WHERE "requestId" = ${req.id}`;
  assert.equal(restored.attempts, 0);
  assert.ok(restored.reconciledAt);
}

test('sandbox Pix preserva uma tentativa após timeout, concorrência e reinício', t =>
  verifyRefundRecovery(t, 750, 'PAYMENT_PARTIALLY_REFUNDED'));

test('estorno integral de Pix concilia uma vez e resiste a webhook atrasado', t =>
  verifyRefundRecovery(t, 1200, 'PAYMENT_REFUNDED'));

test('uma notificação de Pix concilia dois participantes a partir da mesma consulta', async t => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const scope = { organizationId, eventId: event.id };
  const order = await prisma.eventRegistrationOrder.create({ data: {
    ...scope, idempotencyKeyHash: digest(), payloadHash: digest(), subtotalCents: 2000,
  } });
  const group = await prisma.eventRegistrationOrderCheckout.create({ data: {
    ...scope, orderId:order.id, idempotencyKeyHash:digest(), requestHash:digest(),
    providerCheckoutId: 'checkout_' + digest(), status:'PAID', paidAt:new Date(), expiresAt:new Date(), amountCents:1500,
  } });
  const requests = [];
  for (const position of [0, 1]) {
    const row = await reservation(event, lot, category, { status:'CONFIRMED', priceCents:1000, identityHash:digest(), emailHash:digest() });
    await prisma.eventRegistrationOrderEntry.create({ data: {
      ...scope, orderId:order.id, position, categoryId:category.id, lotId:lot.id,
      identityHash:row.identityHash, emailHash:row.emailHash, reservationId:row.id, basePriceCents:1000, finalPriceCents:1000,
    } });
    requests.push(await prisma.registrationRefundRequest.create({ data: { ...scope, reservationId:row.id, reason, status:'APPROVED' } }));
  }
  const paymentId = 'pay_' + digest();
  const config = { ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_WEBHOOK_TOKEN: 'fixture-hook', ASAAS_REFUND_SANDBOX_TOKEN: 'fixture-api' };
  for (const [key, value] of Object.entries(config)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  for (const req of requests) {
    await refunds.prepare(people.owner.id, event.id, req.id, { amountCents: 750 });
    await prisma.registrationRefundRequest.update({ where: { id: req.id }, data: { sandboxPaymentId: paymentId } });
    await prisma.$executeRaw`INSERT INTO "SandboxRefundOperation" ("requestId","organizationId","eventId","paymentId","amountCents")
      VALUES (${req.id},${organizationId},${event.id},${paymentId},750)`;
  }
  let reads = 0;
  let denied = false;
  let mismatch = true;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(url.pathname, '/v3/payments/' + paymentId);
    reads++;
    return Response.json({ id: paymentId, billingType: 'PIX', checkoutSession: group.providerCheckoutId, value: 15,
      refunds: requests.map((req, i) => ({ description: 'Evolvia/' + req.id, value: i && mismatch ? 8 : 7.5, status: i ? (denied ? 'CANCELLED' : 'PENDING') : 'DONE' })) });
  });
  await rejects(refunds.reconcileSandboxWebhook('fixture-hook', { event: 'PAYMENT_PARTIALLY_REFUNDED', payment: { id: paymentId } }), 409);
  mismatch = false;
  assert.equal(reads, 1);
  const rows = await prisma.$queryRaw`SELECT "requestId", status FROM "SandboxRefundOperation" WHERE "paymentId" = ${paymentId}`;
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.requestId, row.status])), {
    [requests[0].id]: 'RECONCILED', [requests[1].id]: 'PROCESSING',
  });
  // O Asaas envia PAYMENT_REFUND_DENIED ao cancelar estorno Pix. O evento
  // autenticado deve consultar o histórico, sem confiar no status do payload.
  denied = true;
  const denial = { event: 'PAYMENT_REFUND_DENIED', payment: { id: paymentId, status: 'REFUNDED' } };
  await refunds.reconcileSandboxWebhook('fixture-hook', denial);
  assert.equal(reads, 2, 'negação precisa consultar o Asaas antes de atualizar estados');
  const deniedRows = await prisma.$queryRaw`SELECT "requestId", status FROM "SandboxRefundOperation" WHERE "paymentId" = ${paymentId}`;
  assert.deepEqual(Object.fromEntries(deniedRows.map(row => [row.requestId, row.status])), {
    [requests[0].id]: 'RECONCILED', [requests[1].id]: 'FAILED',
  });
  await refunds.reconcileSandboxWebhook('fixture-hook', denial);
  assert.equal(reads, 3);
  const replay = await prisma.$queryRaw`SELECT "requestId", status FROM "SandboxRefundOperation" WHERE "paymentId" = ${paymentId}`;
  assert.deepEqual(Object.fromEntries(replay.map(row => [row.requestId, row.status])), {
    [requests[0].id]: 'RECONCILED', [requests[1].id]: 'FAILED',
  });
});

test('sem callback, duas conexões retomam uma confirmação tardia sem reenviar o Pix', async t => {
  const { id: organizationId } = await prisma.organization.create({ data: {
    name: 'Recuperação', slug: 'recuperacao-' + digest(), createdById: people.owner.id,
  } });
  await prisma.organizationMembership.create({ data: { organizationId, userId: people.owner.id, role: 'OWNER' } });
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, { status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest() });
  const checkoutRow = await checkout(row, 'PAID');
  const checkoutId = 'checkout_' + digest();
  const paymentId = 'pay_' + digest();
  await prisma.eventRegistrationCheckout.update({ where: { id: checkoutRow.id }, data: { providerCheckoutId: checkoutId } });
  const req = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  await refunds.prepare(people.owner.id, event.id, req.id, { amountCents: 750 });
  await prisma.registrationRefundRequest.update({ where: { id: req.id }, data: { sandboxPaymentId: paymentId } });
  const config = { ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: organizationId, ASAAS_REFUND_SANDBOX_WEBHOOK_TOKEN: 'webhook-fixture', ASAAS_REFUND_SANDBOX_TOKEN: 'fixture' };
  for (const [key, value] of Object.entries(config)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const independent = new PrismaClient();
  t.after(() => independent.$disconnect());
  const replacement = new RegistrationRefundService(independent, new AuthorizationService(independent));
  let posts = 0;
  let reads = 0;
  let confirmed = false;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    if (init.method === 'POST') {
      posts++;
      throw new Error('timeout depois do aceite');
    }
    reads++;
    return Response.json({ id: paymentId, checkoutSession: checkoutId, billingType: 'PIX', value: 12,
      status: 'RECEIVED', refunds: confirmed ? [{ description: 'Evolvia/' + req.id, value: 7.5, status: 'DONE' }] : [] });
  });
  assert.equal((await refunds.processSandboxRefund(people.owner.id, event.id, req.id)).processingStatus, 'PROCESSING');
  confirmed = true;
  await Promise.all([refunds.recoverSandboxRefund(), replacement.recoverSandboxRefund()]);
  await replacement.recoverSandboxRefund();
  assert.equal(posts, 1);
  assert.equal(reads, 2);
  const [stored] = await independent.$queryRaw`SELECT status, attempts FROM "SandboxRefundOperation" WHERE "requestId" = ${req.id}`;
  assert.deepEqual(stored, { status: 'RECONCILED', attempts: 1 });
});

test('sandbox Pix permite uma única reiteração explícita após HTTP 400 definitivo, sem duplicar POST concorrente', async t => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest(),
  });
  const checkoutRow = await checkout(row, 'PAID');
  const checkoutId = 'checkout_' + digest();
  const paymentId = 'pay_' + digest();
  await prisma.eventRegistrationCheckout.update({ where: { id: checkoutRow.id }, data: { providerCheckoutId: checkoutId } });
  const req = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  await refunds.prepare(people.owner.id, event.id, req.id, { amountCents: 750 });
  await prisma.registrationRefundRequest.update({ where: { id: req.id }, data: { sandboxPaymentId: paymentId } });
  const config = { ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: organizationId, ASAAS_REFUND_SANDBOX_TOKEN: 'fixture' };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  let posts = 0;
  let history = [];
  let reads = 0;
  const firstReading = Promise.withResolvers();
  const bothReading = Promise.withResolvers();
  const releaseSecond = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api-sandbox.asaas.com');
    if (init.method === 'GET') {
      const sequence = ++reads;
      if (sequence === 1) {
        firstReading.resolve();
        await bothReading.promise;
      }
      if (sequence === 2) {
        bothReading.resolve();
        await releaseSecond.promise;
      }
      assert.equal(url.pathname, '/v3/payments/' + paymentId);
      return Response.json({ id: paymentId, checkoutSession: checkoutId,
        billingType: 'PIX', value: 12, status: 'RECEIVED', refunds: history });
    }
    assert.equal(url.pathname, '/v3/payments/' + paymentId + '/refund');
    posts++;
    assert.deepEqual(JSON.parse(init.body), { value: 7.5, description: 'Evolvia/' + req.id });
    if (posts === 1) return new Response('saldo insuficiente - não expor', { status: 400 });
    return new Response(null, { status: 503 });
  });
  const execute = () => refunds.processSandboxRefund(people.owner.id, event.id, req.id);
  const initial = execute();
  await firstReading.promise;
  const duplicate = execute();
  const first = await initial;
  releaseSecond.resolve();
  assert.equal((await duplicate).processingStatus, 'FAILED');
  assert.equal(posts, 1);
  assert.equal(first.processingStatus, 'FAILED');
  assert.equal(first.moneyReturned, false);
  const failed = await prisma.sandboxRefundOperation.findUniqueOrThrow({ where: { requestId: req.id } });
  assert.equal(failed.attempts, 1);
  const listed = async () => (await refunds.listRequests(people.owner.id, event.id)).items.find(row => row.id === req.id);
  assert.equal((await listed()).sandboxProcessingStatus, 'FAILED');
  assert.equal((await listed()).canCheckSandboxRetry, true);
  assert.equal((await listed()).canRetrySandboxRefund, false);
  const eligibility = () => refunds.sandboxRetryEligibility(people.owner.id, event.id, req.id);
  await rejects(refunds.sandboxRetryEligibility(people.outsider.id, event.id, req.id), 404);
  history = [{ description: 'Evolvia/' + req.id, value: 7.5, status: 'CANCELLED' }];
  assert.deepEqual(await eligibility(), { requestId: req.id, environment: 'SANDBOX', eligible: false });
  assert.equal((await listed()).canRetrySandboxRefund, false);
  assert.equal(posts, 1, 'consulta de elegibilidade jamais envia POST');
  history = [];
  assert.deepEqual(await eligibility(), { requestId: req.id, environment: 'SANDBOX', eligible: true });
  assert.equal(posts, 1);
  // Two owners call simultaneously: only one may claim the second and final POST.
  const second = await Promise.all([execute(), execute()]);
  assert.ok(second.every(r => r.processingStatus === 'PROCESSING' && r.moneyReturned === false));
  assert.equal(posts, 2);
  assert.equal((await listed()).sandboxProcessingStatus, 'PROCESSING');
  assert.equal((await listed()).canRetrySandboxRefund, false);
  assert.equal((await prisma.sandboxRefundOperation.findUniqueOrThrow({ where: { requestId: req.id } })).attempts, 2);
  await execute();
  assert.equal(posts, 2);
  history = [{ description: 'Evolvia/' + req.id, value: 7.5, status: 'DONE' }];
  const reconciled = await execute();
  assert.equal(reconciled.processingStatus, 'RECONCILED');
  const readsAtConfirmation = reads;
  assert.deepEqual(await execute(), reconciled);
  assert.equal(reads, readsAtConfirmation);
  const audits = await prisma.auditLog.findMany({ where: { organizationId, eventId: event.id, entityId: req.id,
    action: { in: ['refund.sandbox_claimed', 'refund.sandbox_status'] } } });
  assert.ok(audits.every(log => log.actorUserId === people.owner.id));
  assert.deepEqual(audits.filter(log => log.action === 'refund.sandbox_claimed').map(log => log.metadata.attempt).sort(), [1, 2]);
  assert.deepEqual(audits.filter(log => log.action === 'refund.sandbox_status').map(log => log.metadata.status).sort(), ['FAILED', 'RECONCILED']);
  assert.equal(reconciled.moneyReturned, false);
  assert.equal(posts, 2);
});

test('sandbox Pix bloqueia terceira tentativa mesmo com dois erros 400 definitivos', async t => {
  const event = await insertEvent(organizationId);
  const { lot, category } = await catalog(event);
  const row = await reservation(event, lot, category, {
    status: 'CONFIRMED', priceCents: 1200, identityHash: digest(), emailHash: digest(),
  });
  const checkoutRow = await checkout(row, 'PAID');
  const checkoutId = 'checkout_' + digest();
  const paymentId = 'pay_' + digest();
  await prisma.eventRegistrationCheckout.update({ where: { id: checkoutRow.id }, data: { providerCheckoutId: checkoutId } });
  const req = await prisma.registrationRefundRequest.create({ data: {
    organizationId, eventId: event.id, reservationId: row.id, reason, status: 'APPROVED',
  } });
  await refunds.prepare(people.owner.id, event.id, req.id, { amountCents: 750 });
  await prisma.registrationRefundRequest.update({ where: { id: req.id }, data: { sandboxPaymentId: paymentId } });
  const config = { ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: organizationId,
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: organizationId, ASAAS_REFUND_SANDBOX_TOKEN: 'fixture' };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'GET') {
      return Response.json({ id: paymentId, checkoutSession: checkoutId,
        billingType: 'PIX', value: 12, status: 'RECEIVED', refunds: [] });
    }
    posts++;
    return new Response('sem saldo de teste', { status: 400 });
  });
  const execute = () => refunds.processSandboxRefund(people.owner.id, event.id, req.id);
  assert.equal((await execute()).processingStatus, 'FAILED');
  assert.equal((await execute()).processingStatus, 'FAILED');
  assert.equal((await execute()).processingStatus, 'FAILED');
  assert.equal(posts, 2);
  const op = await prisma.sandboxRefundOperation.findUniqueOrThrow({ where: { requestId: req.id } });
  assert.equal(op.status, 'FAILED');
  assert.equal(op.attempts, 2);
});

test('CLI de conciliação não expõe argumentos ou credenciais em falhas', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('../scripts/verify-sandbox-refund.mjs', import.meta.url));
  const env = { ...process.env, ASAAS_REFUND_SANDBOX_TOKEN: 'sensitive-fixture',
    ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: 'fixture', ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: 'fixture',
    DATABASE_URL: 'postgresql://test:sensitive-fixture@127.0.0.1:1/test?connect_timeout=1' };
  for (const [args, reason] of [
    [[], 'Configuração de homologação incompleta.'],
    [['event-fixture', 'private-request'], 'Consulta ao banco de homologação indisponível.'],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), reason);
  }
});
