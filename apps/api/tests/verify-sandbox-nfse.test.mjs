import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { SandboxNfseVerificationError, verifySandboxNfse } from '../dist/verify-sandbox-nfse.js';

const KEY = createHash('sha256').update('nfse-verify').digest('hex');
const env = {
  EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
  EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: 'org_sandbox',
  EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: '3550308',
  EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture-123456',
  EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-sandbox-01',
};

test('verificador exige configuração sandbox completa', async () => {
  await assert.rejects(
    () => verifySandboxNfse({ $queryRaw: async () => [] }, 'evt', 'rec', { ...env, EVOLVIA_NFSE_SANDBOX_API_KEY: '' }),
    (error) => error instanceof SandboxNfseVerificationError && error.message === 'Configuração de homologação incompleta.',
  );
});

test('verificador comprova ISSUED local e Autorizada no provedor', async () => {
  const lastTransitionAt = new Date('2026-12-09T22:00:00.000Z');
  const db = {
    async $queryRaw() {
      return [{
        idempotencyKey: KEY,
        providerReference: 'nfe_verify_1',
        state: 'ISSUED',
        amountCents: 750,
        lastTransitionAt,
      }];
    },
  };
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /\/nfes\/porIdExterno\//);
    assert.equal(init.headers.Authorization, 'Basic encoded-api-key-fixture-123456');
    return new Response(JSON.stringify({ nfeId: 'nfe_verify_1', status: 'Autorizada' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };
  const result = await verifySandboxNfse(db, 'evt_1', 'rec_1', env, fetchImpl);
  assert.equal(result.environment, 'SANDBOX');
  assert.equal(result.status, 'ISSUED');
  assert.equal(result.amountCents, 750);
  assert.equal(typeof result.evidenceHash, 'string');
  assert.equal(result.evidenceHash.length, 64);
});

test('verificador rejeita status não autorizado no provedor', async () => {
  const db = {
    async $queryRaw() {
      return [{
        idempotencyKey: KEY,
        providerReference: 'nfe_verify_1',
        state: 'ISSUED',
        amountCents: 750,
        lastTransitionAt: new Date(),
      }];
    },
  };
  await assert.rejects(
    () => verifySandboxNfse(db, 'evt_1', 'rec_1', env, async () => new Response(JSON.stringify({
      nfeId: 'nfe_verify_1', status: 'EmProcessoDeAutorizacao',
    }), { status: 200, headers: { 'content-type': 'application/json' } })),
    (error) => error instanceof SandboxNfseVerificationError && error.message === 'Confirmação do provedor pendente.',
  );
});
