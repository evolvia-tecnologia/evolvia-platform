import assert from 'node:assert/strict';
import test from 'node:test';
import { RegistrationOrderCheckoutService } from '../dist/registration-order-checkout.service.js';
import { asaasStubPaidWebhook } from '../dist/asaas-checkout-policy.js';

const token = 'g2-10-webhook-test-token-long-enough-123456789';
const providerCheckoutId = 'chk_grouped_20261029_01';

function fixture({ amount = 6000, eventType = 'CHECKOUT_PAID', secondExpired = false, orderExpired = false, checkoutInitiallyMissing = false } = {}) {
  const now = Date.now();
  const notices = [];
  const audit = [];
  const rows = [
    { id: 'r_1', protocol: 'EVO-0000000000000001', status: 'PENDING_PAYMENT', expiresAt: new Date(now + 600_000), benefitId: null },
    { id: 'r_2', protocol: 'EVO-0000000000000002', status: 'PENDING_PAYMENT', expiresAt: new Date(now + (secondExpired ? -60_000 : 600_000)), benefitId: null },
  ];
  const checkout = {
    id: 'checkout_grouped', provider: 'ASAAS', providerCheckoutId,
    eventId: 'event_1', organizationId: 'tenant_1', orderId: 'order_1',
    amountCents: 6000, status: 'ACTIVE', paidAt: null,
    sellerSnapshot: { kind: 'COMPANY', legalName: 'Org', taxId: '00000000000191', revision: 1 },
    commissionLines: [
      { reservationId: 'r_1', buyerCents: 3000 },
      { reservationId: 'r_2', buyerCents: 3000 },
    ],
    order: { status: 'PENDING_PAYMENT', expiresAt: new Date(now + (orderExpired ? -60_000 : 600_000)), entries: rows.map((reservation) => ({ reservation })) },
  };
  const events = new Map();
  const receipts = [];
  let isolation;
  let checkoutVisible = !checkoutInitiallyMissing;
  const reservationUpdates = [];
  const tx = {
    eventRegistrationOrderCheckout: {
      findFirst: async ({ where }) => {
        assert.equal(where.providerCheckoutId, providerCheckoutId);
        return checkoutVisible ? checkout : null;
      },
      update: async ({ data }) => Object.assign(checkout, data),
    },
    asaasCheckoutWebhookEvent: {
      findUnique: async ({ where }) => events.get(where.providerEventId) ?? null,
      create: async ({ data }) => {
        const stored = { ...data, id: 'webhook_1', processedAt: null };
        events.set(data.providerEventId, stored);
        return stored;
      },
      update: async ({ where, data }) => {
        const stored = [...events.values()].find((item) => item.id === where.id);
        Object.assign(stored, data);
      },
    },
    eventRegistrationReservation: {
      updateMany: async ({ where, data }) => {
        assert.equal(where.eventId, 'event_1');
        assert.equal(where.organizationId, 'tenant_1');
        reservationUpdates.push({ where, data });
        const ids = Array.isArray(where.id?.in) ? where.id.in : [where.id];
        let count = 0;
        for (const row of rows.filter((item) => ids.includes(item.id))) {
          if (row.status !== where.status) continue;
          if (where.expiresAt && row.expiresAt <= where.expiresAt.gt) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    eventRegistrationOrder: {
      update: async ({ data }) => Object.assign(checkout.order, data),
      updateMany: async ({ where, data }) => {
        assert.equal(where.id, checkout.orderId);
        assert.equal(where.eventId, checkout.eventId);
        assert.equal(where.organizationId, checkout.organizationId);
        if (checkout.order.status !== where.status) return { count: 0 };
        Object.assign(checkout.order, data);
        return { count: 1 };
      },
    },
    eventRegistrationPaymentReceipt: {
      createMany: async ({ data, skipDuplicates }) => {
        assert.equal(skipDuplicates, true);
        const batch = Array.isArray(data) ? data : [data];
        let count = 0;
        for (const row of batch) {
          assert.equal(row.orderCheckoutId, checkout.id);
          assert.equal(row.checkoutId, undefined);
          if (receipts.some((item) => item.reservationId === row.reservationId)) continue;
          receipts.push(row);
          count += 1;
        }
        return { count };
      },
    },
    event: { findFirst: async ({ where }) => {
      assert.equal(where.organizationId, 'tenant_1');
      return { slug: 'congresso' };
    } },
    auditLog: { create: async ({ data }) => audit.push(data) },
  };
  const prisma = {
    $transaction: async (fn, options) => {
      isolation = options.isolationLevel;
      return fn(tx);
    },
  };
  const service = new RegistrationOrderCheckoutService(
    prisma, {}, {}, { notifyRegistrationConfirmed: async (notice) => notices.push(notice) },
  );
  const payload = asaasStubPaidWebhook(providerCheckoutId, amount);
  payload.event = eventType;
  return { service, payload, rows, checkout, notices, audit, events, receipts, reservationUpdates,
    revealCheckout: () => { checkoutVisible = true; }, isolation: () => isolation };
}

test('G2.10: one authenticated paid webhook confirms all entries in Serializable transaction', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture();
  const result = await f.service.receiveWebhook(token, f.payload);
  assert.equal(result.accepted, true);
  assert.equal(f.isolation(), 'Serializable');
  assert.deepEqual(f.rows.map((row) => row.status), ['CONFIRMED', 'CONFIRMED']);
  assert.equal(f.reservationUpdates.length, 1, 'all reservations must be confirmed in one conditional update');
  assert.deepEqual(f.reservationUpdates[0].where.id.in, ['r_1', 'r_2']);
  assert.equal(f.checkout.order.status, 'CONFIRMED');
  assert.equal(f.checkout.status, 'PAID');
  assert.equal(f.notices.length, 2);
  assert.equal(f.receipts.length, 2);
  assert.deepEqual(f.receipts.map((row) => row.reservationId).sort(), ['r_1', 'r_2']);
  assert.equal(f.audit.length, 2);
  assert.equal(f.audit[0].action, 'registration.order_payment_confirmed');
  assert.equal(f.audit[1].action, 'registration.order_payment_receipts_issued');
  const inbox = [...f.events.values()][0];
  assert.equal(inbox.orderCheckoutId, f.checkout.id);
  assert.equal(inbox.checkoutId, undefined, 'legacy checkout relation must remain untouched');
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload), { accepted: true, queued: false, duplicate: true });
  assert.equal(f.notices.length, 2);
  assert.equal(f.receipts.length, 2);
  assert.equal(f.audit.length, 2);
});


test('G2.10: failed confirmation dispatch is logged without PII and never rolls back payment', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture();
  const logs = [];
  f.service.logger.warn = (message) => logs.push(message);
  f.service.foundation.notifyRegistrationConfirmed = async () => {
    throw new Error('private@example.org token=must-not-appear');
  };
  const result = await f.service.receiveWebhook(token, f.payload);
  assert.deepEqual(result, { accepted: true, queued: false, duplicate: false });
  assert.deepEqual(f.rows.map((row) => row.status), ['CONFIRMED', 'CONFIRMED']);
  assert.equal(f.checkout.status, 'PAID', 'failure after commit must not revert provider payment');
  assert.equal(f.receipts.length, 2);
  assert.equal(f.audit.length, 2);
  assert.equal(logs.length, 1, 'failed notification dispatch must be observable');
  assert.match(logs[0], /2 notificação\(ões\)/u);
  assert.doesNotMatch(logs[0], /private@example\.org|must-not-appear/u);
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload),
    { accepted: true, queued: false, duplicate: true });
  assert.equal(logs.length, 1, 'webhook replay must not dispatch notifications twice');
});

test('G2.10: amount mismatch and late participant never partially confirm', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  for (const opts of [{ amount: 6100 }, { secondExpired: true }, { orderExpired: true }]) {
    const f = fixture(opts);
    await f.service.receiveWebhook(token, f.payload);
    assert.deepEqual(f.rows.map((row) => row.status), ['PENDING_PAYMENT', 'PENDING_PAYMENT']);
    assert.equal(f.checkout.status, 'PAID_REVIEW');
    assert.equal(f.checkout.order.status, 'PENDING_PAYMENT', 'webhook tardio não confirma pedido pai');
    assert.equal(f.reservationUpdates.length, 0, 'sem confirmação parcial ou escrita nas reservas');
    assert.equal(f.notices.length, 0);
    assert.equal(f.receipts.length, 0);
    assert.equal(f.audit.length, 1);
  }
});

test('G2.10: canceled grouped checkout releases all pending reservations, no notification', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture({ eventType: 'CHECKOUT_CANCELED' });
  await f.service.receiveWebhook(token, f.payload);
  assert.deepEqual(f.rows.map((row) => row.status), ['CANCELLED', 'CANCELLED']);
  assert.equal(f.reservationUpdates.length, 1, 'all pending reservations must be cancelled in one update');
  assert.deepEqual(f.reservationUpdates[0].where.id.in, ['r_1', 'r_2']);
  assert.equal(f.checkout.order.status, 'CANCELLED');
  assert.equal(f.checkout.status, 'CANCELED');
  assert.equal(f.notices.length, 0);
});

test('G2.10: invalid token rejected before transaction and changed webhook payload rejected', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture();
  await assert.rejects(() => f.service.receiveWebhook('invalid', f.payload), (error) => error.getStatus?.() === 401);
  assert.equal(f.isolation(), undefined);
  await f.service.receiveWebhook(token, f.payload);
  const tampered = structuredClone(f.payload);
  tampered.checkout.items[0].value = 61;
  await assert.rejects(() => f.service.receiveWebhook(token, tampered), (error) => error.getStatus?.() === 409);
});


test('G2.10: early webhook is durably queued and reconciled once checkout is visible', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture({ checkoutInitiallyMissing: true });
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload), {
    accepted: true, queued: true, duplicate: false,
  });
  assert.equal(f.events.size, 1, 'early callback must be persisted, not dropped');
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload), {
    accepted: true, queued: true, duplicate: true,
  });
  f.revealCheckout();
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload), {
    accepted: true, queued: false, duplicate: true,
  });
  assert.deepEqual(f.rows.map((row) => row.status), ['CONFIRMED', 'CONFIRMED']);
  assert.equal(f.notices.length, 2);
  assert.equal(f.receipts.length, 2);
  const inbox = [...f.events.values()][0];
  assert.equal(inbox.orderCheckoutId, f.checkout.id);
  assert.equal(inbox.processedAt instanceof Date, true);
});

test('G2.14: pedido agrupado PAID emite um recibo por inscrição e replay é idempotente', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture();
  await f.service.receiveWebhook(token, f.payload);
  assert.equal(f.receipts.length, 2);
  assert.equal(f.receipts.every((row) => row.amountCents === 3000), true);
  assert.equal(f.receipts.every((row) => row.orderCheckoutId === f.checkout.id), true);
  assert.equal(f.audit.filter((row) => row.action === 'registration.order_payment_receipts_issued').length, 1);
  // Second provider event for the same paid checkout still backfills without duplicates.
  const second = structuredClone(f.payload);
  second.id = 'evt_grouped_paid_replay_2';
  f.checkout.status = 'PAID';
  f.checkout.order.status = 'CONFIRMED';
  f.rows.forEach((row) => { row.status = 'CONFIRMED'; });
  assert.deepEqual(await f.service.receiveWebhook(token, second), { accepted: true, queued: false, duplicate: false });
  assert.equal(f.receipts.length, 2);
  assert.equal(f.audit.filter((row) => row.action === 'registration.order_payment_receipts_issued').length, 1);
});

test('G2.10: webhook pago tardio não reabre pedido agrupado expirado nem confirma inscrições', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  const f = fixture();
  // A limpeza Serializable já persistiu EXPIRED no pedido pai. Mesmo que uma
  // réplica ainda mostre reservas pendentes, o webhook não pode reabrir o lote.
  f.checkout.order.status = 'EXPIRED';
  const result = await f.service.receiveWebhook(token, f.payload);
  assert.deepEqual(result, { accepted: true, queued: false, duplicate: false });
  assert.equal(f.checkout.order.status, 'EXPIRED');
  assert.deepEqual(f.rows.map((row) => row.status), ['PENDING_PAYMENT', 'PENDING_PAYMENT']);
  assert.equal(f.reservationUpdates.length, 0, 'não pode confirmar parcialmente pedido expirado');
  assert.equal(f.checkout.status, 'PAID_REVIEW', 'pagamento tardio exige conciliação, nunca baixa automática');
  assert.equal(f.notices.length, 0);
  assert.equal(f.audit.length, 1);
  assert.equal(f.audit[0].action, 'registration.order_payment_requires_reconciliation');
  assert.deepEqual(await f.service.receiveWebhook(token, f.payload),
    { accepted: true, queued: false, duplicate: true });
  assert.equal(f.audit.length, 1, 'webhook repetido não pode duplicar auditoria');
});


test('G2.10: cancelamento tardio não sobrescreve status terminal do pedido pai', async () => {
  process.env.ASAAS_MODE = 'ci_stub';
  process.env.EVOLVIA_CI_MODE = '1';
  process.env.NODE_ENV = 'test';
  process.env.ASAAS_WEBHOOK_TOKEN = token;
  for (const previous of ['EXPIRED', 'CANCELLED', 'CONFIRMED']) {
    const f = fixture({ eventType: 'CHECKOUT_CANCELED' });
    f.checkout.order.status = previous;
    if (previous === 'CONFIRMED') {
      f.rows.forEach((row) => { row.status = 'CONFIRMED'; });
    }
    await f.service.receiveWebhook(token, f.payload);
    assert.equal(f.checkout.order.status, previous, 'callback não reclassifica pedido terminal');
    assert.equal(f.checkout.status, previous === 'CONFIRMED' ? 'ACTIVE' : 'CANCELED',
      'pedido confirmado não pode ter checkout rebaixado por callback tardio');
    assert.equal(f.notices.length, 0);
    if (previous === 'CONFIRMED') {
      assert.deepEqual(f.rows.map((row) => row.status), ['CONFIRMED', 'CONFIRMED']);
    }
  }
});
