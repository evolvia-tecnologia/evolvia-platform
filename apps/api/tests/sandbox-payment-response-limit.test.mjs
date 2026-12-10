import assert from 'node:assert/strict';
import test from 'node:test';
import { readSandboxPayment } from '../dist/asaas-sandbox-refund.js';

const limit = 64 * 1024;
const payload = { id: 'pay_fixture', status: 'RECEIVED' };
const json = JSON.stringify(payload);

test('Pix sandbox lê a resposta válida de exatamente 64 KiB', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(json.padEnd(limit)));
  assert.deepEqual(await readSandboxPayment(payload.id, 'fixture'), payload);
});

test('Pix sandbox recusa JSON válido acima do limite mesmo sem Content-Length', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(json.padEnd(limit + 1)));
  await assert.rejects(readSandboxPayment(payload.id, 'fixture'), error =>
    error.getStatus() === 503 && error.message === 'Consulta ao sandbox indisponível.');
});
