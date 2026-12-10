import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../src/nfse-sandbox-receipt-list.ts', import.meta.url), 'utf8');
const controller = await readFile(new URL('../src/event-financial-responsibility.controller.ts', import.meta.url), 'utf8');

test('lista fiscal exige OWNER ativo e recibo pago confirmado', () => {
  assert.match(source, /m\.role = 'OWNER'/u);
  assert.match(source, /NotFoundException\('Recibos fiscais indisponíveis\.'\)/u);
  assert.match(source, /c\.status = 'PAID'/u);
  assert.match(source, /oc\.status = 'PAID'/u);
  assert.match(source, /EventRegistrationOrderCheckout/u);
  assert.match(source, /s\.status = 'CONFIRMED'/u);
  assert.match(source, /LIMIT 50/u);
});

test('DTO da lista não expõe PII do pagador nem segredo', () => {
  assert.match(source, /transportAvailable/u);
  assert.match(source, /documentIssuanceAvailable/u);
  assert.doesNotMatch(source, /billingSnapshot|taxId|email|apiKey|EVOLVIA_NFSE_SANDBOX_API_KEY/u);
});

test('rota GET receipts fica antes das rotas com receiptId', () => {
  const listAt = controller.indexOf("@Get('receipts')");
  const draftAt = controller.indexOf("@Get('receipts/:receiptId/nfse-draft')");
  assert.ok(listAt >= 0 && draftAt > listAt);
  assert.match(controller, /listSandboxReceipts/u);
  assert.match(controller, /Cache-Control', 'private, no-store/u);
});
