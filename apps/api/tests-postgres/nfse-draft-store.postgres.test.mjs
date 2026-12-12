import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { AuthGuard } from '../dist/auth.guard.js';
import { AuthorizationService } from '../dist/authorization.service.js';
import { PrismaService } from '../dist/prisma.service.js';
import { EventFinancialResponsibilityController } from '../dist/event-financial-responsibility.controller.js';
import { EventFinancialResponsibilityService } from '../dist/event-financial-responsibility.service.js';

async function fiscalFixture(t) {
  const db = new PrismaClient();
  t.after(() => db.$disconnect());
  class FiscalTestModule {}
  Module({
    imports: [JwtModule.register({ secret: randomUUID() })],
    controllers: [EventFinancialResponsibilityController],
    providers: [AuthGuard, AuthorizationService, EventFinancialResponsibilityService, { provide: PrismaService, useValue: db }],
  })(FiscalTestModule);
  const app = await NestFactory.create(FiscalTestModule, { logger: false });
  t.after(() => app.close());
  const server = await app.listen(0, '127.0.0.1');
  async function createOwner() {
    const slug = randomUUID();
    const owner = await db.user.create({ data: { name: 'Teste fiscal', email: slug + '@example.invalid', passwordHash: 'fixture' } });
    const org = await db.organization.create({ data: { name: 'Fiscal', slug, createdById: owner.id,
      memberships: { create: { userId: owner.id, role: 'OWNER', status: 'ACTIVE' } } } });
    return { owner, org, token: app.get(JwtService).sign({ sub: owner.id, email: owner.email }) };
  }
  const { owner, org, token } = await createOwner();
  const outsider = await createOwner();
  const event = await db.event.create({ data: { name: 'Teste fiscal', slug: randomUUID(), eventType: 'Outro',
    format: 'IN_PERSON', registrationMode: 'PAID', status: 'CANCELLED', ownerId: owner.id, organizationId: org.id } });
  const scope = { organizationId: org.id, eventId: event.id };
  const catalog = await db.eventRegistrationCatalog.create({ data: scope });
  const category = await db.eventRegistrationCategory.create({ data: { ...scope, catalogId: catalog.id, code: 'G', name: 'Geral' } });
  const lot = await db.eventRegistrationLot.create({ data: { ...scope, categoryId: category.id, code: 'L', name: 'Lote',
    startsAt: new Date('2026-01-01'), endsAt: new Date('2026-12-01'), priceCents: 750 } });
  const paidAt = new Date('2026-10-01');
  const reservation = await db.eventRegistrationReservation.create({ data: { ...scope, categoryId: category.id, lotId: lot.id,
    protocol: randomUUID().slice(0,16), idempotencyKeyHash: randomUUID(), payloadHash: randomUUID(), identityHash: randomUUID(), emailHash: randomUUID(),
    registrationData: {}, billingSnapshot: {
      payer: { kind: 'COMPANY', name: 'Pagador Homologacao', document: '00000000000191', email: 'pagador@example.invalid' },
      recipient: { kind: 'COMPANY', name: 'Tomador Homologacao Ltda', document: '00000000000191', email: 'tomador@example.invalid' },
    }, basePriceCents: 750, finalPriceCents: 750, status: 'CONFIRMED', confirmedAt: paidAt } });
  const checkout = await db.eventRegistrationCheckout.create({ data: { ...scope, reservationId: reservation.id,
    idempotencyKeyHash: randomUUID(), requestHash: randomUUID(), amountCents: 750, expiresAt: paidAt, paidAt, status: 'PAID' } });
  const receipt = await db.eventRegistrationPaymentReceipt.create({ data: { ...scope, reservationId: reservation.id, checkoutId: checkout.id,
    number: randomUUID().slice(0,20), sellerSnapshot: {}, amountCents: 750, paidAt } });
  const url = 'http://127.0.0.1:' + server.address().port + '/events/' + event.id + '/financial-responsibility/receipts/' + receipt.id + '/nfse-draft';
  const setup = { issuerId: org.id, recipientId: 'recipient', serviceCode: '12.01', municipalityIbgeCode: '3550308' };
  const send = (auth, body) => fetch(url, { method: body === undefined ? 'GET' : 'PUT',
    headers: { 'content-type': 'application/json', ...(auth && { authorization: 'Bearer ' + auth }) }, body: JSON.stringify(body) });
  return { db, org, owner, token, outsider, checkout, receipt, url, setup, send };
}

test('prévia fiscal HTTP persiste uma vez e revalida organização, recibo e pagamento', async t => {
  const { db, token, outsider, checkout, receipt, url, setup, send } = await fiscalFixture(t);
  assert.equal((await send(null)).status, 401);
  assert.equal((await send(outsider.token, setup)).status, 404);
  assert.equal((await send(token)).status, 404);
  assert.equal((await send(token, {})).status, 400);
  assert.equal((await send(token, { ...setup, issuerId: outsider.org.id })).status, 400);
  assert.equal((await send(token, { ...setup, serviceCode: '.-.' })).status, 400);
  assert.equal(await db.fiscalReceiptDraft.count({ where: { receiptId: receipt.id } }), 0);
  const sibling = await db.event.create({ data: { organizationId: receipt.organizationId, ownerId: (await db.organization.findUniqueOrThrow({ where: { id: receipt.organizationId } })).createdById,
    name: 'Outro evento', slug: randomUUID(), eventType: 'Outro', registrationMode: 'PAID', format: 'IN_PERSON' } });
  const otherEventUrl = url.replace('/events/' + receipt.eventId + '/', '/events/' + sibling.id + '/');
  assert.equal((await fetch(otherEventUrl, { method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(setup) })).status, 404);
  const requests = await Promise.all(Array.from({ length: 6 }, () => send(token, { ...setup, amountCents: 1, issueAuthorized: true })));
  for (const response of requests) {
    assert.equal(response.status, 200);
    const draft = await response.json();
    assert.equal(draft.amountCents, 750);
    assert.equal(draft.issueAuthorized, false);
    assert.equal(draft.status, 'AWAITING_MUNICIPAL_ADAPTER');
  }
  const audits = await db.auditLog.findMany({ where: { entityId: receipt.id, action: 'nfse.draft_prepared' } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].metadata, null);
  assert.equal(audits[0].organizationId, receipt.organizationId);
  assert.equal(await db.fiscalReceiptDraft.count({ where: { receiptId: receipt.id } }), 1);
  assert.equal((await send(token, { ...setup, recipientId: 'other' })).status, 409);
  assert.equal((await (await send(token)).json()).recipientId, setup.recipientId);
  assert.equal((await send(outsider.token)).status, 404);
  const headers = { authorization: 'Bearer ' + token };
  for (const provider of ['enotas', 'notazz']) {
    const adapterUrl = url + '/adapters/' + provider;
    assert.equal((await fetch(adapterUrl, { headers: { authorization: 'Bearer ' + outsider.token } })).status, 404);
    const response = await fetch(adapterUrl, { headers });
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(preview.provider, provider);
    assert.equal(preview.operation, 'PREVIEW');
    assert.equal(preview.issueAuthorized, false);
    assert.equal(preview.service.amountCents, 750);
    assert.equal(preview.source.receiptId, receipt.id);
    assert.equal(preview.idempotencyKey, (await (await send(token)).json()).idempotencyKey);
  }
  assert.equal((await fetch(url + '/adapters/unknown', { headers })).status, 404);
  await db.eventRegistrationCheckout.update({ where: { id: checkout.id }, data: { status: 'CANCELED' } });
  assert.equal((await send(token)).status, 404);
});

test('dois tomadores concorrentes e revogação do OWNER preservam a primeira prévia', async t => {
  const { db, org, owner, token, receipt, url, setup, send } = await fiscalFixture(t);
  const proposals = [setup, { ...setup, recipientId: 'segundo-tomador' }];
  const responses = await Promise.all(proposals.map(body => send(token, body)));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const winner = responses.findIndex(response => response.status === 200);
  const draft = await responses[winner].json();
  assert.equal(draft.recipientId, proposals[winner].recipientId);
  assert.deepEqual(await (await send(token, proposals[winner])).json(), draft);
  const membership = await db.organizationMembership.findFirstOrThrow({ where: { userId: owner.id, organizationId: org.id } });
  await db.organizationMembership.update({ where: { id: membership.id }, data: { role: 'ADMIN' } });
  assert.equal((await send(token)).status, 404);
  assert.equal((await send(token, proposals[winner])).status, 404);
  for (const provider of ['enotas', 'notazz']) {
    assert.equal((await fetch(url + '/adapters/' + provider, { headers: { authorization: 'Bearer ' + token } })).status, 404);
  }
  const stored = await db.fiscalReceiptDraft.findUniqueOrThrow({ where: { receiptId: receipt.id } });
  assert.equal(stored.recipientId, proposals[winner].recipientId);
  assert.equal(stored.idempotencyKey, draft.idempotencyKey);
});

test('revogação confirmada depois da leitura impede gravar rascunho e auditoria', async t => {
  const { db, org, owner, receipt, setup } = await fiscalFixture(t);
  const { readOrPrepareFiscalDraft } = await import('../dist/nfse-draft-store.js');
  let revoked = false;
  const instrumented = db.$extends({ query: { eventRegistrationPaymentReceipt: {
    async findFirst({ args, query }) {
      const result = await query(args);
      if (result && !revoked) {
        const change = await db.organizationMembership.updateMany({ where: { userId: owner.id, organizationId: org.id }, data: { role: 'ADMIN' } });
        assert.equal(change.count, 1);
        revoked = true;
      }
      return result;
    },
  } } });
  await assert.rejects(readOrPrepareFiscalDraft(instrumented, owner.id, receipt.eventId, receipt.id, { setup }),
    error => error.getStatus?.() === 404);
  assert.equal(revoked, true);
  assert.equal(await db.fiscalReceiptDraft.count({ where: { receiptId: receipt.id } }), 0);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.draft_prepared' } }), 0);
});

test('cancelamento do checkout após a leitura impede persistir prévia e auditoria', async t => {
  const { db, owner, checkout, receipt, setup } = await fiscalFixture(t);
  const { readOrPrepareFiscalDraft } = await import('../dist/nfse-draft-store.js');
  let cancelled = false;
  const instrumented = db.$extends({ query: { eventRegistrationPaymentReceipt: {
    async findFirst({ args, query }) {
      const result = await query(args);
      if (result && !cancelled) {
        await db.eventRegistrationCheckout.update({ where: { id: checkout.id }, data: { status: 'CANCELED' } });
        cancelled = true;
      }
      return result;
    },
  } } });
  await assert.rejects(readOrPrepareFiscalDraft(instrumented, owner.id, receipt.eventId, receipt.id, { setup }),
    error => error.getStatus?.() === 404);
  assert.equal(cancelled, true);
  assert.equal(await db.fiscalReceiptDraft.count({ where: { receiptId: receipt.id } }), 0);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.draft_prepared' } }), 0);
});

test('preparação sandbox persiste um único vínculo por recibo sob concorrência', async t => {
  const { db, token, outsider, org, owner, receipt, url, setup, send } = await fiscalFixture(t);
  const endpoint = url.replace(/nfse-draft$/, 'nfse-sandbox/preparation');
  const prepare = auth => fetch(endpoint, { method: 'PUT', headers: { authorization: 'Bearer ' + auth } });
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  assert.equal((await prepare(token)).status, 404);
  const draft = await (await send(token, setup)).json();
  const read = auth => fetch(endpoint, { headers: { authorization: 'Bearer ' + auth } });
  assert.equal((await read(token)).status, 404);
  assert.equal((await prepare(outsider.token)).status, 404);
  process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY = '0000000';
  assert.equal((await prepare(token)).status, 503);
  process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY = setup.municipalityIbgeCode;
  const responses = await Promise.all(Array.from({ length: 5 }, () => prepare(token)));
  const records = [];
  for (const response of responses) {
    assert.equal(response.status, 200);
    records.push(await response.json());
  }
  for (const record of records) {
    assert.deepEqual(record, records[0]);
    assert.equal(record.idempotencyKey, draft.idempotencyKey);
    assert.equal(record.issueAuthorized, false);
    assert.equal(record.status, 'PREPARED');
  }
  process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER = 'notazz';
  // notazz não tem transporte SANDBOX: preparação falha fechado (503), sem trocar o provedor persistido.
  assert.equal((await prepare(token)).status, 503);
  const persisted = await read(token);
  assert.equal(persisted.status, 200);
  assert.deepEqual(await persisted.json(), records[0]);
  await db.$transaction([
    db.eventRegistrationCheckout.update({ where: { id: receipt.checkoutId }, data: { amountCents: 900 } }),
    db.eventRegistrationPaymentReceipt.update({ where: { id: receipt.id }, data: { amountCents: 900 } }),
  ]);
  assert.equal((await read(token)).status, 409);
  await db.eventRegistrationCheckout.update({ where: { id: receipt.checkoutId }, data: { status: 'CANCELED' } });
  assert.equal((await read(token)).status, 404);
  await db.$transaction([
    db.eventRegistrationCheckout.update({ where: { id: receipt.checkoutId }, data: { amountCents: 750, status: 'PAID' } }),
    db.eventRegistrationPaymentReceipt.update({ where: { id: receipt.id }, data: { amountCents: 750 } }),
  ]);
  assert.deepEqual(await (await read(token)).json(), records[0]);
  assert.equal((await read(outsider.token)).status, 404);
  await db.organizationMembership.updateMany({
    where: { userId: owner.id, organizationId: org.id }, data: { role: 'ADMIN' },
  });
  assert.equal((await read(token)).status, 404);
  const logs = await db.auditLog.findMany({ where: { entityId: receipt.id, action: 'nfse.sandbox_prepared' } });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].metadata, null);
});

test('preparação sandbox falha fechado sem API_KEY/EMPRESA_ID mesmo com org/município', async t => {
  const { org, token, receipt, url, setup, send } = await fiscalFixture(t);
  const endpoint = url.replace(/nfse-draft$/, 'nfse-sandbox/preparation');
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
  };
  for (const [key, value] of Object.entries(config)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  for (const key of ['EVOLVIA_NFSE_SANDBOX_API_KEY', 'EVOLVIA_NFSE_SANDBOX_EMPRESA_ID']) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  assert.equal((await send(token, setup)).status, 200);
  assert.equal((await fetch(endpoint, { method: 'PUT', headers: { authorization: 'Bearer ' + token } })).status, 503);
});

test('valor alterado no recibo e checkout invalida o rascunho antes de preparar no sandbox', async t => {
  const { db, org, token, receipt, checkout, send, setup, url } = await fiscalFixture(t);
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  assert.equal((await send(token, setup)).status, 200);
  await db.$transaction([
    db.eventRegistrationCheckout.update({ where: { id: checkout.id }, data: { amountCents: 900 } }),
    db.eventRegistrationPaymentReceipt.update({ where: { id: receipt.id }, data: { amountCents: 900 } }),
  ]);
  const response = await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(response.status, 409);
  const [stored] = await db.$queryRaw`SELECT "sandboxPreparedAt" FROM "FiscalReceiptDraft" WHERE "receiptId" = ${receipt.id}`;
  assert.equal(stored.sandboxPreparedAt, null);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.sandbox_prepared' } }), 0);
});

test('emissão fiscal interna: autorização única, claim concorrente e lease expirado nunca reenviam', async t => {
  const { db, org, owner, outsider, receipt, setup, token, send, url } = await fiscalFixture(t);
  const { authorizeFiscalEmission, claimFiscalEmission, expireFiscalEmissionClaim } = await import('../dist/nfse-emission-store.js');
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const scope = { userId: owner.id, eventId: receipt.eventId, receiptId: receipt.id };
  const draft = await (await send(token, setup)).json();
  const command = { confirmation: 'EMITIR_NFSE', environment: 'SANDBOX', provider: 'enotas', idempotencyKey: draft.idempotencyKey };
  await assert.rejects(authorizeFiscalEmission(db, scope, command), error => error.getStatus?.() === 503);
  const prepared = await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), { method: 'PUT', headers: { authorization: 'Bearer ' + token } });
  assert.equal(prepared.status, 200);
  await assert.rejects(authorizeFiscalEmission(db, scope, { ...command, confirmation: true }), error => error.getStatus?.() === 409);
  await assert.rejects(authorizeFiscalEmission(db, { ...scope, userId: outsider.owner.id }, command), error => error.getStatus?.() === 404);
  await db.organization.update({ where: { id: org.id }, data: { status: 'SUSPENDED' } });
  assert.equal((await send(token)).status, 404);
  await assert.rejects(authorizeFiscalEmission(db, scope, command), error => error.getStatus?.() === 404);
  await db.organization.update({ where: { id: org.id }, data: { status: 'ACTIVE' } });
  const authorizations = await Promise.allSettled([authorizeFiscalEmission(db, scope, command), authorizeFiscalEmission(db, scope, command)]);
  assert.equal(authorizations.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(authorizations.find(x => x.status === 'rejected').reason.getStatus?.(), 409);
  const claims = await Promise.allSettled([claimFiscalEmission(db, scope), claimFiscalEmission(db, scope)]);
  assert.equal(claims.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(claims.find(x => x.status === 'rejected').reason.getStatus?.(), 409);
  assert.equal((await expireFiscalEmissionClaim(db, scope)).state, 'SENDING');
  await db.fiscalInvoiceEmission.update({ where: { receiptId: receipt.id }, data: { claimUntil: new Date(0) } });
  const expired = await expireFiscalEmissionClaim(db, scope);
  assert.equal(expired.state, 'UNKNOWN');
  assert.equal(expired.claimUntil, null);
  assert.equal(expired.attempts, 1);
  await assert.rejects(claimFiscalEmission(db, scope), error => error.getStatus?.() === 409);
  assert.equal((await expireFiscalEmissionClaim(db, scope)).version, expired.version);
  for (const action of ['nfse.emission_authorized', 'nfse.emission_claimed', 'nfse.emission_claim_expired']) {
    assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action } }), 1);
  }
});

test('orquestração fiscal interna mantém claim durável, concilia por chave e bloqueia reenvio', async t => {
  const { db, org, owner, outsider, receipt, setup, token, send, url } = await fiscalFixture(t);
  const { authorizeFiscalEmission, executeFiscalEmission, reconcileFiscalEmission } = await import('../dist/nfse-emission-store.js');
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const scope = { userId: owner.id, eventId: receipt.eventId, receiptId: receipt.id };
  const draft = await (await send(token, setup)).json();
  assert.equal((await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token },
  })).status, 200);
  await authorizeFiscalEmission(db, scope, { confirmation: 'EMITIR_NFSE', environment: 'SANDBOX',
    provider: 'enotas', idempotencyKey: draft.idempotencyKey });
  await assert.rejects(executeFiscalEmission(db, scope, []), error => error.getStatus?.() === 503);
  assert.equal((await db.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: receipt.id } })).state, 'AUTHORIZED');
  let sends = 0, inquiries = 0;
  let finding = { finding: 'ABSENT' };
  const adapter = { provider: 'enotas', environment: 'SANDBOX',
    async send(contract) {
      sends++;
      const row = await db.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: receipt.id } });
      assert.equal(row.state, 'SENDING');
      assert.equal(row.version, contract.version);
      assert.equal(row.idempotencyKey, contract.idempotencyKey);
      throw new Error('secret-upstream-error');
    },
    async inquire(key) {
      inquiries++; assert.equal(key, draft.idempotencyKey); return finding;
    },
  };
  const results = await Promise.allSettled([executeFiscalEmission(db, scope, [adapter]), executeFiscalEmission(db, scope, [adapter])]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(sends, 1);
  const uncertain = results.find(x => x.status === 'fulfilled').value;
  assert.equal(uncertain.state, 'UNKNOWN');
  assert.equal(uncertain.lastReason, 'transport_uncertain');
  await assert.rejects(reconcileFiscalEmission(db, { ...scope, userId: outsider.owner.id }, [adapter]));
  assert.equal(inquiries, 0);
  await db.fiscalInvoiceEmission.update({ where: { receiptId: receipt.id }, data: { lastTransitionAt: new Date(0) } });
  assert.equal((await reconcileFiscalEmission(db, scope, [adapter])).state, 'UNKNOWN');
  finding = { finding: 'ISSUED', providerReference: 'sandbox-fixture-123' };
  const settled = await Promise.all([reconcileFiscalEmission(db, scope, [adapter]), reconcileFiscalEmission(db, scope, [adapter])]);
  for (const row of settled) {
    assert.equal(row.state, 'ISSUED');
    assert.equal(row.providerReference, 'sandbox-fixture-123');
  }
  await assert.rejects(executeFiscalEmission(db, scope, [adapter]), error => error.getStatus?.() === 409);
  assert.equal(sends, 1);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.emission_reconciled' } }), 1);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.emission_transport_result' } }), 1);
});

test('resposta tardia e falha de consulta concorrente não sobrescrevem conciliação fiscal', async t => {
  const { db, org, owner, receipt, setup, token, send, url } = await fiscalFixture(t);
  const { authorizeFiscalEmission, executeFiscalEmission, expireFiscalEmissionClaim, reconcileFiscalEmission } =
    await import('../dist/nfse-emission-store.js');
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const scope = { userId: owner.id, eventId: receipt.eventId, receiptId: receipt.id };
  const draft = await (await send(token, setup)).json();
  assert.equal((await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token },
  })).status, 200);
  await authorizeFiscalEmission(db, scope, { confirmation: 'EMITIR_NFSE', environment: 'SANDBOX',
    provider: 'enotas', idempotencyKey: draft.idempotencyKey });
  let sends = 0, recovered, reconciled, failedInquiry;
  const success = { provider: 'enotas', environment: 'SANDBOX',
    async send() { throw new Error('unexpected send'); },
    async inquire() { return { finding: 'ISSUED', providerReference: 'sandbox-canonical' }; },
  };
  const failingInquiry = { ...success, async inquire() {
    reconciled = await reconcileFiscalEmission(db, scope, [success]);
    throw new Error('upstream-inquiry-failed');
  } };
  const late = { ...success, async send() {
    sends++;
    await db.fiscalInvoiceEmission.update({ where: { receiptId: receipt.id }, data: { claimUntil: new Date(0) } });
    recovered = await expireFiscalEmissionClaim(db, scope);
    failedInquiry = await reconcileFiscalEmission(db, scope, [failingInquiry]);
    return { outcome: 'accepted', providerReference: 'sandbox-late' };
  } };
  const result = await executeFiscalEmission(db, scope, [late]);
  assert.equal(sends, 1);
  assert.equal(recovered?.state, 'UNKNOWN');
  assert.equal(reconciled?.state, 'ISSUED');
  assert.equal(failedInquiry?.state, 'ISSUED');
  assert.equal(result.state, 'ISSUED');
  assert.equal(result.providerReference, 'sandbox-canonical');
  assert.equal(result.version, reconciled.version);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.emission_transport_result' } }), 0);
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.emission_reconciled' } }), 1);
  await assert.rejects(executeFiscalEmission(db, scope, [late]), error => error.getStatus?.() === 409);
  assert.equal(sends, 1);
});

test('consulta HTTP de estado fiscal é somente leitura, minimizada e restrita ao OWNER ativo', async t => {
  const { db, org, owner, outsider, receipt, setup, token, send, url } = await fiscalFixture(t);
  const { authorizeFiscalEmission, claimFiscalEmission } = await import('../dist/nfse-emission-store.js');
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const statusUrl = url.replace(/nfse-draft$/, 'nfse-sandbox/emission');
  const get = (auth, target = statusUrl) => fetch(target, { headers: auth ? { authorization: 'Bearer ' + auth } : {} });
  assert.equal((await get(null)).status, 401);
  assert.equal((await get(token)).status, 404);
  const draft = await (await send(token, setup)).json();
  assert.equal((await get(outsider.token)).status, 404);
  assert.equal((await get(token, statusUrl.replace(receipt.eventId, 'other-event'))).status, 404);
  const before = await get(token);
  assert.equal(before.status, 200);
  assert.match(before.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await before.json(), { environment: 'SANDBOX', state: 'NOT_AUTHORIZED', prepared: false,
    attempts: 0, lastTransitionAt: null, recoveryRequired: false, documentIssuanceAvailable: false });
  assert.equal((await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token },
  })).status, 200);
  const scope = { userId: owner.id, eventId: receipt.eventId, receiptId: receipt.id };
  await authorizeFiscalEmission(db, scope, { confirmation: 'EMITIR_NFSE', environment: 'SANDBOX',
    provider: 'enotas', idempotencyKey: draft.idempotencyKey });
  const authorized = await (await get(token)).json();
  assert.equal(authorized.state, 'AUTHORIZED');
  assert.equal(authorized.prepared, true);
  assert.equal(authorized.documentIssuanceAvailable, false);
  assert.equal('idempotencyKey' in authorized, false);
  assert.equal('authorizedByUserId' in authorized, false);
  assert.equal('providerReference' in authorized, false);
  await claimFiscalEmission(db, scope);
  await db.fiscalInvoiceEmission.update({ where: { receiptId: receipt.id }, data: { claimUntil: new Date(0) } });
  const expired = await (await get(token)).json();
  assert.equal(expired.state, 'SENDING');
  assert.equal(expired.recoveryRequired, true);
  assert.equal(expired.attempts, 1);
  assert.equal((await db.fiscalInvoiceEmission.findUniqueOrThrow({ where: { receiptId: receipt.id } })).state, 'SENDING');
  assert.equal(await db.auditLog.count({ where: { entityId: receipt.id, action: 'nfse.emission_claim_expired' } }), 0);
  await db.organization.update({ where: { id: org.id }, data: { status: 'SUSPENDED' } });
  assert.equal((await get(token)).status, 404);
});

test('rotas HTTP sandbox autorizam, processam e conciliam com adaptador enotas mockado', async t => {
  const { db, org, outsider, receipt, setup, token, send, url } = await fiscalFixture(t);
  const config = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: org.id,
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: setup.municipalityIbgeCode,
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
  };
  for (const [key, value] of Object.entries(config)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const draft = await (await send(token, setup)).json();
  assert.equal((await fetch(url.replace(/nfse-draft$/, 'nfse-sandbox/preparation'), {
    method: 'PUT', headers: { authorization: 'Bearer ' + token },
  })).status, 200);
  const authorizeUrl = url.replace(/nfse-draft$/, 'nfse-sandbox/emission/authorization');
  const processUrl = url.replace(/nfse-draft$/, 'nfse-sandbox/emission/processing');
  const reconcileUrl = url.replace(/nfse-draft$/, 'nfse-sandbox/emission/reconciliation');
  const command = {
    confirmation: 'EMITIR_NFSE', environment: 'SANDBOX', provider: 'enotas', idempotencyKey: draft.idempotencyKey,
  };
  assert.equal((await fetch(authorizeUrl, {
    method: 'POST', headers: { authorization: 'Bearer ' + outsider.token, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  })).status, 404);
  assert.equal((await fetch(authorizeUrl, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ ...command, environment: 'PRODUCTION' }),
  })).status, 400);
  const authorized = await fetch(authorizeUrl, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  assert.equal(authorized.status, 201);
  assert.equal((await authorized.json()).state, 'AUTHORIZED');
  const originalFetch = globalThis.fetch;
  let mode = 'accept';
  globalThis.fetch = async (resource, init = {}) => {
    const target = String(resource);
    if (!target.includes('/v1/empresas/')) return originalFetch(resource, init);
    if (init.method === 'POST') {
      assert.equal(JSON.parse(init.body).ambienteEmissao, 'Homologacao');
      return new Response(JSON.stringify({ nfeId: 'nfe_http_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (mode === 'pending') {
      return new Response(JSON.stringify({ nfeId: 'nfe_http_1', status: 'EmProcessoDeAutorizacao' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ nfeId: 'nfe_http_1', status: 'Autorizada' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  mode = 'pending';
  const processing = await fetch(processUrl, { method: 'POST', headers: { authorization: 'Bearer ' + token } });
  assert.equal(processing.status, 201);
  assert.equal((await processing.json()).state, 'UNKNOWN');
  const stillUnknown = await fetch(reconcileUrl, { method: 'POST', headers: { authorization: 'Bearer ' + token } });
  assert.equal(stillUnknown.status, 201);
  assert.equal((await stillUnknown.json()).state, 'UNKNOWN');
  mode = 'authorized';
  const reconciled = await fetch(reconcileUrl, { method: 'POST', headers: { authorization: 'Bearer ' + token } });
  assert.equal(reconciled.status, 201);
  const issued = await reconciled.json();
  assert.equal(issued.state, 'ISSUED');
  assert.equal(issued.documentIssuanceAvailable, true);
  assert.equal((await fetch(processUrl, { method: 'POST', headers: { authorization: 'Bearer ' + token } })).status, 409);
});

test('lista HTTP de recibos fiscais Sandbox exige OWNER e omite PII', async t => {
  const { receipt, token, outsider, url } = await fiscalFixture(t);
  const listUrl = url.replace(/\/receipts\/[^/]+\/nfse-draft$/, '/receipts');
  assert.equal((await fetch(listUrl)).status, 401);
  assert.equal((await fetch(listUrl, { headers: { authorization: 'Bearer ' + outsider.token } })).status, 404);
  const response = await fetch(listUrl, { headers: { authorization: 'Bearer ' + token } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const body = await response.json();
  assert.equal(body.environment, 'SANDBOX');
  assert.equal(typeof body.transportAvailable, 'boolean');
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].id, receipt.id);
  assert.equal(body.items[0].number, receipt.number);
  assert.equal(body.items[0].amountCents, receipt.amountCents);
  assert.equal(body.items[0].draftReady, false);
  assert.equal(body.items[0].prepared, false);
  assert.equal(body.items[0].emissionState, null);
  assert.equal(body.items[0].documentIssuanceAvailable, false);
  assert.equal('billingSnapshot' in body.items[0], false);
  assert.equal('taxId' in body.items[0], false);
  assert.equal('email' in body.items[0], false);
});

test('G2.14: recibo de pedido agrupado PAID entra na lista e aceita prévia fiscal', async t => {
  const { db, org, owner, receipt, setup } = await fiscalFixture(t);
  const paidAt = new Date('2026-10-02');
  const event = await db.event.findFirstOrThrow({ where: { id: receipt.eventId, organizationId: org.id } });
  const category = await db.eventRegistrationCategory.findFirstOrThrow({ where: { eventId: event.id } });
  const lot = await db.eventRegistrationLot.findFirstOrThrow({ where: { eventId: event.id } });
  const scope = { organizationId: org.id, eventId: event.id };
  const reservations = [];
  for (let i = 0; i < 2; i += 1) {
    reservations.push(await db.eventRegistrationReservation.create({
      data: {
        ...scope, categoryId: category.id, lotId: lot.id,
        protocol: randomUUID().slice(0, 16), idempotencyKeyHash: randomUUID(),
        payloadHash: randomUUID(), identityHash: randomUUID(), emailHash: randomUUID(),
        registrationData: {}, basePriceCents: 750, finalPriceCents: 750,
        status: 'CONFIRMED', confirmedAt: paidAt,
      },
    }));
  }
  const order = await db.eventRegistrationOrder.create({
    data: {
      ...scope, idempotencyKeyHash: randomUUID(), payloadHash: randomUUID(),
      status: 'CONFIRMED', subtotalCents: 1500, expiresAt: null,
    },
  });
  for (const [position, reservation] of reservations.entries()) {
    await db.eventRegistrationOrderEntry.create({
      data: {
        ...scope, orderId: order.id, position, categoryId: category.id, lotId: lot.id,
        reservationId: reservation.id, identityHash: randomUUID(), emailHash: randomUUID(),
        basePriceCents: 750, finalPriceCents: 750,
      },
    });
  }
  const orderCheckout = await db.eventRegistrationOrderCheckout.create({
    data: {
      ...scope, orderId: order.id, idempotencyKeyHash: randomUUID(), requestHash: randomUUID(),
      amountCents: 1500, expiresAt: paidAt, paidAt, status: 'PAID',
      sellerSnapshot: { kind: 'COMPANY', legalName: 'Fiscal', taxId: '00000000000191', revision: 1 },
      commissionLines: reservations.map((reservation) => ({ reservationId: reservation.id, buyerCents: 750 })),
    },
  });
  const orderReceipts = [];
  for (const reservation of reservations) {
    orderReceipts.push(await db.eventRegistrationPaymentReceipt.create({
      data: {
        ...scope, reservationId: reservation.id, orderCheckoutId: orderCheckout.id,
        number: randomUUID().slice(0, 20), sellerSnapshot: {}, amountCents: 750, paidAt,
      },
    }));
  }

  const { listSandboxFiscalReceipts } = await import('../dist/nfse-sandbox-receipt-list.js');
  const listed = await listSandboxFiscalReceipts(db, owner.id, event.id);
  const listedIds = new Set(listed.items.map((item) => item.id));
  assert.equal(listedIds.has(receipt.id), true, 'recibo individual permanece elegível');
  assert.equal(orderReceipts.every((row) => listedIds.has(row.id)), true);

  const { readOrPrepareFiscalDraft } = await import('../dist/nfse-draft-store.js');
  const draft = await readOrPrepareFiscalDraft(db, owner.id, event.id, orderReceipts[0].id, { setup });
  assert.equal(draft.amountCents, 750);
  assert.equal(await db.fiscalReceiptDraft.count({ where: { receiptId: orderReceipts[0].id } }), 1);

  await db.eventRegistrationOrderCheckout.update({
    where: { id: orderCheckout.id }, data: { status: 'CANCELED' },
  });
  await assert.rejects(
    readOrPrepareFiscalDraft(db, owner.id, event.id, orderReceipts[1].id, { setup }),
    (error) => error.getStatus?.() === 404,
  );
});
