// G2.10: PostgreSQL real descartável, migrations aplicadas pelo CI.
// Não chama Asaas, não cria cobranças e não usa credenciais de produção.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { readPostEventReport } from '../dist/post-event-report-reader.js';
import { postEventBiReport } from '../dist/post-event-bi-report.js';
import { PrismaClient } from '@prisma/client';
import { RegistrationReservationsService } from '../dist/registration-reservations.service.js';
import { RegistrationOrderCheckoutService } from '../dist/registration-order-checkout.service.js';
import { asaasStubPaidWebhook } from '../dist/asaas-checkout-policy.js';

import { RegistrationRefundService } from '../dist/registration-refund.service.js';
import { requirePersistedGroupRefundConsent } from '../dist/registration-order-refund-acceptance.js';
const readableTerms = { exists: async () => true };

const prisma = new PrismaClient();
const refunds = new RegistrationRefundService(prisma, {});
const reservations = new RegistrationReservationsService(
  prisma, { isConfigured: () => false }, { notifyRegistrationConfirmed: async () => {} }, refunds, readableTerms);
const grouped = new RegistrationOrderCheckoutService(prisma, {}, {}, {});
const run = randomBytes(8).toString('hex');
after(() => prisma.$disconnect());

async function fixture(label, capacity = 2) {
  const suffix = randomBytes(5).toString('hex');
  const user = await prisma.user.create({ data: {
    name: 'G2.10 QA ' + label, email: 'g210-' + suffix + '@evolvia-ci.local', passwordHash: 'x',
  } });
  const organization = await prisma.organization.create({ data: {
    name: 'G2.10 QA ' + label, slug: 'g210-' + suffix, createdById: user.id,
  } });
  const event = await prisma.event.create({ data: {
    ownerId: user.id, organizationId: organization.id, name: 'G2.10 QA ' + label,
    slug: 'g210-event-' + suffix, eventType: 'Outro tipo de evento',
    format: 'IN_PERSON', registrationMode: 'PAID', status: 'PUBLISHED',
  } });
  const scope = { organizationId: organization.id, eventId: event.id };
  const catalog = await prisma.eventRegistrationCatalog.create({ data: scope });
  const category = await prisma.eventRegistrationCategory.create({ data: {
    ...scope, catalogId: catalog.id, code: 'GENERAL', name: 'Geral', capacity,
  } });
  const lot = await prisma.eventRegistrationLot.create({ data: {
    ...scope, categoryId: category.id, code: 'LOT', name: 'Lote',
    startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(Date.now() + 86400_000),
    quantity: capacity, priceCents: 3000,
  } });
  await prisma.eventRegistrationTermsDocument.create({ data: {
    ...scope, storageKey: 'terms/g210/' + suffix + '.pdf', fileName: 'termos.pdf',
    byteSize: 10, checksumSha256: 'a'.repeat(64), version: 1, createdByUserId: user.id,
  } });
  await prisma.eventRefundPolicy.create({ data: {
    ...scope, window: 'ANYTIME', version: 1, updatedByUserId: user.id,
    versions: { create: { version: 1, window: 'ANYTIME' } },
  } });
  return { event, organization, category, lot };
}

function order(ctx, label) {
  const entries = [0, 1].map((index) => {
    const id = 'PASS' + run + label + index;
    return {
      categoryId: ctx.category.id, lotId: ctx.lot.id,
      answers: {
        full_name: 'Participante ' + label + index, preferred_name: 'Pessoa ' + label,
        identity_document: id, email: 'g210-' + label + index + '-' + run + '@evolvia-ci.local',
        phone: '11999999999', terms_acceptance: true, registration_type: ctx.category.id,
        refund_policy_acceptance: true, refund_policy_version: 1,
      },
    };
  });
  const first = entries[0].answers;
  const party = { kind: 'PERSON', name: first.full_name, document: first.identity_document, email: first.email };
  return { entries, billing: { payer: party, recipient: party } };
}

test('G2.10 PostgreSQL Serializable: two concurrent 2-entry orders never oversell 2 seats', async () => {
  for (let round = 0; round < 2; round += 1) {
    const ctx = await fixture('race-' + round);
    const keyA = randomUUID();
    const keyB = randomUUID();
    const outcomes = await Promise.allSettled([
      reservations.reserveOrder(ctx.event.slug, order(ctx, 'A' + round), keyA),
      reservations.reserveOrder(ctx.event.slug, order(ctx, 'B' + round), keyB),
    ]);
    const success = outcomes.filter((item) => item.status === 'fulfilled');
    assert.equal(success.length, 1, 'exactly one atomic order wins');
    const failed = outcomes.find((item) => item.status === 'rejected');
    // A raw Prisma/transaction exception was previously reported only as
    // "undefined !== 409"; identify the error class/code without PII.
    const cause = failed.reason;
    const diagnosis = [cause?.constructor?.name ?? 'unknown', typeof cause?.code === 'string' ? cause.code : 'no-code'].join('/');
    assert.equal(cause?.getStatus?.(), 409, 'unexpected concurrent loser exception: ' + diagnosis);
    const rows = await prisma.eventRegistrationReservation.findMany({
      where: { eventId: ctx.event.id, organizationId: ctx.organization.id },
    });
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.status === 'PENDING_PAYMENT'));
    assert.equal(await prisma.eventRegistrationOrder.count({
      where: { eventId: ctx.event.id, organizationId: ctx.organization.id },
    }), 1);
    const winnerIndex = outcomes.findIndex((item) => item.status === 'fulfilled');
    const winnerKey = winnerIndex === 0 ? keyA : keyB;
    const winnerBody = order(ctx, (winnerIndex === 0 ? 'A' : 'B') + round);
    const replay = await reservations.reserveOrder(ctx.event.slug, winnerBody, winnerKey);
    assert.equal(replay.orderId, success[0].value.orderId, 'idempotent replay cannot create more seats');
    assert.equal(await prisma.eventRegistrationReservation.count({ where: { eventId: ctx.event.id } }), 2);
  }
});

test('G2.10 PostgreSQL: raw SQLSTATE 40001 rolls back every write and retries the whole reservation', async () => {
  const ctx = await fixture('serialization-retry');
  let attempts = 0;
  const client = new Proxy(prisma, {
    get(target, prop) {
      if (prop === '$transaction') return (work, options) => target.$transaction(async (tx) => {
      assert.equal(options.isolationLevel, 'Serializable');
      attempts += 1;
      const result = await work(tx);
      if (attempts === 1) {
        await tx.$executeRaw`DO $body$ BEGIN RAISE EXCEPTION 'serialization regression' USING ERRCODE = '40001'; END; $body$`;
      }
      return result;
      }, options);
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const service = new RegistrationReservationsService(client, {}, {}, refunds, readableTerms);
  const result = await service.reserveOrder(ctx.event.slug, order(ctx, 'retry'), randomUUID());
  assert.equal(attempts, 2);
  assert.equal(result.entryCount, 2);
  const where = { eventId: ctx.event.id, organizationId: ctx.organization.id };
  assert.equal(await prisma.eventRegistrationOrder.count({ where }), 1);
  assert.equal(await prisma.eventRegistrationReservation.count({ where }), 2);
});

test('G2.10 PostgreSQL: status capability is scoped to event and organization', async () => {
  const first = await fixture('tenant-a');
  const second = await fixture('tenant-b');
  const key = randomUUID();
  const created = await reservations.reserveOrder(first.event.slug, order(first, 'tenant-a'), key);
  const storedOrder = await prisma.eventRegistrationOrder.findUniqueOrThrow({ where: { id: created.orderId } });
  const originalBilling = order(first, 'tenant-a').billing;
  const expectedBilling = Object.fromEntries(Object.entries(originalBilling).map(([role, party]) => [
    role, { ...party, document: party.document.replace(/[^A-Za-z0-9]/g, '').toUpperCase() },
  ]));
  assert.deepEqual(storedOrder.billingSnapshot, expectedBilling,
    'dados de cobrança normalizados devem residir somente no pedido agrupado');
  const participantRows = await prisma.eventRegistrationReservation.findMany({
    where: { eventId: first.event.id, organizationId: first.organization.id },
    select: { billingSnapshot: true },
  });
  assert.equal(participantRows.length, 2);
  assert.ok(participantRows.every((row) => row.billingSnapshot === null),
    'nenhuma cópia do pagador nas reservas individuais');
  const own = await grouped.getStatus(first.event.slug, created.orderId, key);
  assert.equal(own.orderId, created.orderId);
  assert.equal(own.entries.length, 2);
  await assert.rejects(
    grouped.getStatus(second.event.slug, created.orderId, key),
    (error) => error.getStatus?.() === 404,
  );
  await assert.rejects(
    grouped.getStatus(first.event.slug, created.orderId, randomUUID()),
    (error) => error.getStatus?.() === 404,
  );
  assert.doesNotMatch(JSON.stringify(own), /g210-tenant-a0|PASS/u);
});

test('G2.10 PostgreSQL: webhook pago reverte toda a transação se a confirmação agrupada falhar após a escrita', async () => {
  // Somente banco descartável do CI e evento Asaas simulado: nenhuma cobrança ou e-mail real.
  const names = ['ASAAS_MODE', 'EVOLVIA_CI_MODE', 'NODE_ENV', 'ASAAS_WEBHOOK_TOKEN'];
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const token = 'g210-postgres-webhook-token-test-123456789';
  Object.assign(process.env, {
    ASAAS_MODE: 'ci_stub', EVOLVIA_CI_MODE: '1',
    NODE_ENV: 'test', ASAAS_WEBHOOK_TOKEN: token,
  });
  try {
    const ctx = await fixture('paid-rollback', 2);
    const key = randomUUID();
    const scope = { eventId: ctx.event.id, organizationId: ctx.organization.id };
    const category = await prisma.eventRegistrationCategory.create({ data: {
      ...scope, catalogId: ctx.category.catalogId, code: 'PLUS', name: 'Plus', capacity: 2,
    } });
    const lot = await prisma.eventRegistrationLot.create({ data: {
      ...scope, categoryId: category.id, code: 'PLUS', name: 'Plus', quantity: 2,
      startsAt: ctx.lot.startsAt, endsAt: ctx.lot.endsAt, priceCents: 4500,
    } });
    await prisma.eventRegistrationLot.update({ where: { id: ctx.lot.id }, data: { priceCents: 1500 } });
    const body = order(ctx, 'paid-rollback');
    body.entries[1].categoryId = category.id;
    body.entries[1].lotId = lot.id;
    body.entries[1].answers.registration_type = category.id;
    const reserved = await reservations.reserveOrder(ctx.event.slug, body, key);
    const providerCheckoutId = 'chk_g210_' + randomBytes(10).toString('hex');
    const providerEventId = 'stub_' + providerCheckoutId;
    const checkout = await prisma.eventRegistrationOrderCheckout.create({ data: {
      organizationId: ctx.organization.id, eventId: ctx.event.id,
      orderId: reserved.orderId, provider: 'ASAAS', providerCheckoutId,
      idempotencyKeyHash: createHash('sha256').update(key).digest('hex'),
      requestHash: 'a'.repeat(64), status: 'ACTIVE', amountCents: 6000,
      expiresAt: new Date(Date.now() + 20 * 60_000),
    } });
    const payload = asaasStubPaidWebhook(providerCheckoutId, 6000);
    const injectedPrisma = {
      $transaction: (callback, options) => prisma.$transaction(async (tx) => {
        let confirmations = 0;
        const intercepted = new Proxy(tx, {
          get(target, property) {
            if (property === 'eventRegistrationReservation') return {
              updateMany: async (input) => {
                confirmations += 1;
                // A confirmação é agrupada: falhar DEPOIS da escrita prova rollback real.
                const result = await target.eventRegistrationReservation.updateMany(input);
                assert.equal(confirmations, 1, 'deve haver uma única atualização agrupada');
                assert.equal(result.count, 2, 'ambas as reservas devem ser alcançadas');
                throw new Error('simulated_post_batch_confirmation_failure');
              },
            };
            return target[property];
          },
        });
        return callback(intercepted);
      }, options),
    };
    const blocked = new RegistrationOrderCheckoutService(injectedPrisma, {}, {}, {
      notifyRegistrationConfirmed: async () => assert.fail('Notificação não pode sair de transação revertida'),
    });
    await assert.rejects(
      () => blocked.receiveWebhook(token, payload),
      /simulated_post_batch_confirmation_failure/,
    );
    const afterFailure = await prisma.eventRegistrationReservation.findMany({
      where: scope, select: { status: true, confirmedAt: true },
    });
    assert.equal(afterFailure.length, 2);
    assert.ok(afterFailure.every((row) => row.status === 'PENDING_PAYMENT' && row.confirmedAt === null));
    assert.equal((await prisma.eventRegistrationOrder.findUniqueOrThrow({
      where: { id: reserved.orderId },
    })).status, 'PENDING_PAYMENT');
    assert.equal((await prisma.eventRegistrationOrderCheckout.findUniqueOrThrow({
      where: { id: checkout.id },
    })).status, 'ACTIVE');
    assert.equal(await prisma.asaasCheckoutWebhookEvent.count({
      where: { providerEventId },
    }), 0, 'Inbox do webhook também precisa reverter');

    const notices = [];
    const live = new RegistrationOrderCheckoutService(prisma, {}, {}, {
      notifyRegistrationConfirmed: async (notice) => notices.push(notice),
    });
    const confirmed = await live.receiveWebhook(token, payload);
    assert.equal(confirmed.accepted, true);
    const afterSuccess = await prisma.eventRegistrationReservation.findMany({
      where: scope, select: { status: true, confirmedAt: true },
    });
    assert.ok(afterSuccess.every((row) => row.status === 'CONFIRMED' && row.confirmedAt));
    assert.equal((await prisma.eventRegistrationOrder.findUniqueOrThrow({
      where: { id: reserved.orderId },
    })).status, 'CONFIRMED');
    assert.equal((await prisma.eventRegistrationOrderCheckout.findUniqueOrThrow({
      where: { id: checkout.id },
    })).status, 'PAID');
    const webhookInbox = await prisma.asaasCheckoutWebhookEvent.findUniqueOrThrow({
      where: { providerEventId },
    });
    assert.equal(webhookInbox.checkoutId, null, 'legacy checkout FK must remain unused');
    assert.equal(webhookInbox.orderCheckoutId, checkout.id, 'grouped webhook must bind to the order checkout');
    assert.equal(webhookInbox.eventId, ctx.event.id, 'webhook must retain event scope');
    assert.equal(webhookInbox.organizationId, ctx.organization.id, 'webhook must retain tenant scope');
    assert.ok(webhookInbox.processedAt, 'webhook inbox must be committed with confirmations');
    assert.equal(notices.length, 2);
    assert.deepEqual(await live.receiveWebhook(token, payload), {
      accepted: true, queued: false, duplicate: true,
    });
    assert.equal(notices.length, 2, 'Replay não pode duplicar notificações');
    const report = await readPostEventReport(prisma, ctx.event);
    assert.equal(report.payment.paid, 2);
    assert.equal(report.payment.receivedCents, 6000);
    assert.deepEqual(Object.fromEntries(report.payment.categories.map(row => [row.label, row.receivedCents])),
      { Geral: 1500, Plus: 4500 });
    assert.equal(report.salesByDay.length, 1);
    assert.equal(report.salesByDay[0].receivedCents, 6000);

  } finally {
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
});


test('G2.10/G2.11: paid order persists consent for every entry before checkout can pass', async () => {
  const ctx = await fixture('consent-persisted');
  const result = await reservations.reserveOrder(ctx.event.slug, order(ctx, 'consent-persisted'), randomUUID());
  const scope = { orderId: result.orderId, eventId: ctx.event.id, organizationId: ctx.organization.id };
  await requirePersistedGroupRefundConsent(prisma, scope);
  const acceptances = await prisma.registrationRefundAcceptance.findMany({ where: {
    eventId: ctx.event.id, organizationId: ctx.organization.id,
  } });
  assert.equal(acceptances.length, 2);
  assert.ok(acceptances.every((entry) => entry.version === 1 && entry.window === 'ANYTIME'));
});

test('G2.10/G2.11: missing or stale consent leaves no order, reservation or acceptance', async () => {
  for (const kind of ['missing', 'stale']) {
    const ctx = await fixture('consent-' + kind);
    const body = order(ctx, 'consent-' + kind);
    if (kind === 'missing') body.entries[1].answers.refund_policy_acceptance = false;
    else body.entries[1].answers.refund_policy_version = 2;
    await assert.rejects(() => reservations.reserveOrder(ctx.event.slug, body, randomUUID()),
      (error) => error.getStatus?.() === (kind === 'missing' ? 400 : 409));
    const where = { eventId: ctx.event.id, organizationId: ctx.organization.id };
    assert.equal(await prisma.eventRegistrationOrder.count({ where }), 0);
    assert.equal(await prisma.eventRegistrationReservation.count({ where }), 0);
    assert.equal(await prisma.registrationRefundAcceptance.count({ where }), 0);
  }
});


test('G2.10/G2.11: failure after consent persistence rolls back order, entries, acceptances and audit', async () => {
  const ctx = await fixture('consent-rollback');
  const failAfterPersistence = {
    recordOrderAcceptances: async (tx, scope, now) => {
      await refunds.recordOrderAcceptances(tx, scope, now);
      throw new Error('forced-consent-persistence-failure');
    },
  };
  const service = new RegistrationReservationsService(prisma,
    { isConfigured: () => false }, { notifyRegistrationConfirmed: async () => {} }, failAfterPersistence, readableTerms);
  await assert.rejects(
    () => service.reserveOrder(ctx.event.slug, order(ctx, 'consent-rollback'), randomUUID()),
    /forced-consent-persistence-failure/u,
  );
  const where = { eventId: ctx.event.id, organizationId: ctx.organization.id };
  assert.equal(await prisma.eventRegistrationOrder.count({ where }), 0);
  assert.equal(await prisma.eventRegistrationOrderEntry.count({ where }), 0);
  assert.equal(await prisma.eventRegistrationReservation.count({ where }), 0);
  assert.equal(await prisma.registrationRefundAcceptance.count({ where }), 0);
  assert.equal(await prisma.auditLog.count({ where }), 0);
});

test('G2.10 reinicia a transação inteira após SQLSTATE 40001 de uma leitura com lock', async () => {
  const ctx = await fixture('raw-conflict');
  let attempts = 0;
  const coordinated = {
    $transaction: (callback, options) => prisma.$transaction(async tx => {
      attempts++;
      if (attempts === 1) {
        await tx.eventRegistrationLot.findUniqueOrThrow({ where: { id: ctx.lot.id } });
        // Another connection commits after this Serializable snapshot was established.
        await prisma.eventRegistrationLot.update({ where: { id: ctx.lot.id }, data: { quantity: 3 } });
        await tx.$queryRaw`SELECT id FROM "EventRegistrationLot" WHERE id = ${ctx.lot.id} FOR UPDATE`;
      }
      return callback(tx);
    }, options),
  };
  const service = new RegistrationReservationsService(coordinated, {}, {}, refunds, readableTerms);
  const result = await service.reserveOrder(ctx.event.slug, order(ctx, 'raw'), randomUUID());
  assert.equal(attempts, 2);
  assert.equal(result.entryCount, 2);
  assert.equal(await prisma.eventRegistrationOrder.count({ where: { eventId: ctx.event.id } }), 1);
});

test('cupom de 100% confirma a inscrição sem checkout e sem receita no relatório', async () => {
  const ctx = await fixture('full-discount');
  const scope = { organizationId: ctx.organization.id, eventId: ctx.event.id };
  const catalog = await prisma.eventRegistrationBenefitCatalog.create({ data: scope });
  const benefit = await prisma.eventRegistrationBenefit.create({ data: {
    ...scope, catalogId: catalog.id, name: 'Isenção integral', code: 'ISENTO100',
    kind: 'COUPON', discountPercent: 100, maxUses: 1, validFrom: new Date(Date.now() - 60000),
    validUntil: new Date(Date.now() + 3600000),
  } });
  const entry = order(ctx, 'full-discount').entries[0];
  const { refund_policy_acceptance, refund_policy_version, ...answers } = entry.answers;
  const input = { ...entry, answers, benefitCode: benefit.code };
  const key = randomUUID();
  await reservations.reserve(ctx.event.slug, input, key);
  await reservations.reserve(ctx.event.slug, input, key);
  const row = await prisma.eventRegistrationReservation.findFirstOrThrow({ where: scope });
  assert.equal(row.status, 'CONFIRMED');
  assert.equal(row.basePriceCents, 3000);
  assert.equal(row.finalPriceCents, 0);
  assert.equal(await prisma.eventRegistrationCheckout.count({ where: scope }), 0);
  assert.equal((await prisma.eventRegistrationBenefit.findUniqueOrThrow({ where: { id: benefit.id } })).usedCount, 1);
  const report = await readPostEventReport(prisma, ctx.event);
  assert.equal(report.payment.exempt, 1);
  assert.equal(report.payment.receivedCents, 0);
});

test('G08.5 dez inscrições, quatro isenções e um checkout agrupado', async () => {
  const ctx = await fixture('finance10', 10);
  await prisma.eventRegistrationLot.update({where:{id:ctx.lot.id},data:{priceCents:15000}});
  const scope = {organizationId:ctx.organization.id,eventId:ctx.event.id};
  const now = new Date();
  const hashed = () => createHash('sha256').update(randomUUID()).digest('hex');
  const paid = () => ({...scope,idempotencyKeyHash:hashed(),requestHash:hashed(),status:'PAID',
    amountCents:15000,paidAt:now,expiresAt:new Date(+now+3600000)});
  const group = await reservations.reserveOrder(ctx.event.slug,order(ctx,'group10'),randomUUID());
  await prisma.eventRegistrationOrderCheckout.create({data:{...paid(),amountCents:30000,orderId:group.orderId}});
  await prisma.eventRegistrationReservation.updateMany({where:scope,data:{status:'CONFIRMED',confirmedAt:now,expiresAt:null}});
  const catalog = await prisma.eventRegistrationBenefitCatalog.create({data:scope});
  for (const kind of ['COUPON','COURTESY']) {
    await prisma.eventRegistrationBenefit.create({data:{...scope,catalogId:catalog.id,name:kind,code:kind,
      kind,discountPercent:100,maxUses:2,validFrom:new Date(+now-60000),validUntil:new Date(+now+3600000)}});
  }
  for(let i=0;i<8;i++){
    const entry=order(ctx,'person'+i).entries[0];
    const {refund_policy_acceptance,refund_policy_version,...answers}=entry.answers;
    const benefitCode=i<4?undefined:i<6?'COUPON':'COURTESY';
    await reservations.reserve(ctx.event.slug,{...entry,answers,benefitCode},randomUUID());
    const row=await prisma.eventRegistrationReservation.findFirstOrThrow({where:{...scope,registrationData:{path:['email'],equals:answers.email}}});
    if(i<4){
      await prisma.eventRegistrationCheckout.create({data:{...paid(),reservationId:row.id}});
      await prisma.eventRegistrationReservation.update({where:{id:row.id},data:{status:'CONFIRMED',confirmedAt:now,expiresAt:null}});
    } else {
      assert.equal(row.status,'CONFIRMED');assert.equal(row.finalPriceCents,0);
    }
  }
  const rows=await prisma.eventRegistrationReservation.findMany({where:scope});
  assert.equal(rows.length,10);
  assert.equal(rows.reduce((n,r)=>n+r.basePriceCents,0),150000);
  assert.equal(rows.reduce((n,r)=>n+r.basePriceCents-r.finalPriceCents,0),60000);
  await prisma.eventCapability.create({ data: { eventId: scope.eventId, code: 'credential' } });
  await prisma.eventRegistrationCheckIn.createMany({ data: rows.slice(0, 8).map(row => ({
    ...scope, reservationId: row.id,
  })) });
  const print = (row, kind, sequence = 1) => ({
    ...scope, reservationId: row.id, actorUserId: ctx.event.ownerId, kind, sequence,
  });
  await prisma.eventCredentialPrint.createMany({ data: [
    ...rows.slice(0, 7).map(row => print(row, 'ISSUED')),
    ...rows.slice(0, 6).map(row => print(row, 'CONFIRMED')),
    print(rows[0], 'ISSUED', 2),
    print(rows[0], 'CONFIRMED', 2),
  ] });
  const report = await readPostEventReport(prisma, ctx.event);
  assert.equal(report.payment.listPriceCents, 150000);
  assert.equal(report.payment.discountCents, 60000);
  assert.equal(report.payment.sandboxRefundedCents, 0);
  assert.equal(report.payment.settledFeesCents, null);
  assert.equal(report.payment.settledRefundedCents, null);
  assert.equal(report.payment.settledNetRevenueCents, null);
  assert.equal(report.registration.present, 8);
  assert.equal(report.registration.absent, 2);
  assert.equal(report.registration.attendancePercent, 80);
  assert.deepEqual(report.credentialPrints, { issued: 7, confirmed: 6 });
  const bi = postEventBiReport(report);
  assert.equal(bi.schemaVersion, 1);
  assert.ok(bi.rows.every(row => ['count', 'BRL_cents'].includes(row.unit) && Number.isSafeInteger(row.value)));
  const metrics = Object.fromEntries(bi.rows.map(row => [row.metric, row.value]));
  for (const [key, value] of Object.entries({
    'registration.confirmed': 10, 'registration.list_price': 150000, 'registration.discount': 60000,
    'registration.confirmed_price': 90000, 'payment.received': 90000, 'payment.paid': 6, 'payment.exempt': 4,
    'attendance.present': 8, 'attendance.absent': 2, 'credential.issued': 7,
    'credential.print_confirmed': 6,
  })) {
    assert.equal(metrics[key], value, key);
  }
  assert.equal(report.payment.confirmedPriceCents,90000);
  assert.equal(report.payment.receivedCents,90000);
  assert.equal(report.payment.paid,6);assert.equal(report.payment.exempt,4);
  assert.equal(await prisma.eventRegistrationCheckout.count({where:scope}),4);
});
