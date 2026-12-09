import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createEnotasSandboxTransport } from '../dist/nfse-enotas-sandbox-transport.js';

const KEY = createHash('sha256').update('nfse-fixture').digest('hex');
const invoice = {
  amountCents: 750,
  serviceCode: '12.01',
  municipalityIbgeCode: '3550308',
  customer: { kind: 'COMPANY', name: 'Cliente Homologacao Ltda', document: '00000000000191', email: 'cliente@example.invalid' },
  serviceDescription: 'Inscrição em evento — serviço 12.01',
};

function transport(fetchImpl, loadInvoice = async () => invoice) {
  return createEnotasSandboxTransport({
    apiKey: 'encoded-api-key-fixture-123456',
    empresaId: 'empresa-sandbox-01',
    loadInvoice,
    fetchImpl,
  });
}

test('adaptador enotas sandbox emite só em Homologacao e concilia por idExterno', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (init.method === 'POST') {
      return new Response(JSON.stringify({ nfeId: 'nfe_sandbox_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ nfeId: 'nfe_sandbox_1', status: 'Autorizada' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const adapter = transport(fetchImpl);
  assert.equal(adapter.provider, 'enotas');
  assert.equal(adapter.environment, 'SANDBOX');
  const sent = await adapter.send({ idempotencyKey: KEY, version: 1 }, { timeoutMs: 1000 });
  assert.deepEqual(sent, { outcome: 'uncertain', reason: 'awaiting_authorization' });
  assert.equal(calls[0].body.ambienteEmissao, 'Homologacao');
  assert.equal(calls[0].body.idExterno, KEY);
  assert.equal(calls[0].body.valorTotal, 7.5);
  assert.match(calls[0].headers.Authorization, /^Basic /);
  assert.equal(calls[0].headers['User-Agent'], 'Evolvia');
  const inquiry = await adapter.inquire(KEY, { timeoutMs: 1000 });
  assert.deepEqual(inquiry, { finding: 'ISSUED', providerReference: 'nfe_sandbox_1' });
  assert.match(calls[1].url, /\/nfes\/porIdExterno\//);
});

test('adaptador rejeita antes da rede quando a fatura ou o cliente faltam', async () => {
  let called = 0;
  const adapter = transport(async () => { called++; return new Response('{}'); }, async () => null);
  assert.deepEqual(await adapter.send({ idempotencyKey: KEY, version: 1 }, { timeoutMs: 1000 }), {
    outcome: 'rejected', reason: 'invoice_unavailable',
  });
  assert.equal(called, 0);
});

test('consulta ausente vira ABSENT e status Negada vira REJECTED', async () => {
  const absent = transport(async () => new Response('', { status: 404 }));
  assert.deepEqual(await absent.inquire(KEY, { timeoutMs: 1000 }), { finding: 'ABSENT' });
  const denied = transport(async () => new Response(JSON.stringify({ nfeId: 'nfe_x', status: 'Negada' }), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  assert.deepEqual(await denied.inquire(KEY, { timeoutMs: 1000 }), { finding: 'REJECTED', reason: 'provider_rejected' });
});

test('URL e credenciais fora do contrato oficial não montam o adaptador', () => {
  assert.throws(() => createEnotasSandboxTransport({
    apiKey: 'short', empresaId: 'empresa-sandbox-01', loadInvoice: async () => invoice, apiUrl: 'https://evil.example',
  }));
  assert.throws(() => createEnotasSandboxTransport({
    apiKey: 'encoded-api-key-fixture-123456', empresaId: 'bad id', loadInvoice: async () => invoice,
  }));
});
