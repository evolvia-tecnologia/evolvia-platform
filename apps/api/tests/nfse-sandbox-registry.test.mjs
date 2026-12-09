import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSandboxFiscalRegistry, readSandboxFiscalCredentials } from '../dist/nfse-sandbox-registry.js';

test('registro sandbox permanece vazio sem credenciais completas do enotas', () => {
  const previous = { ...process.env };
  for (const key of [
    'EVOLVIA_NFSE_SANDBOX_PROVIDER',
    'EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID',
    'EVOLVIA_NFSE_SANDBOX_MUNICIPALITY',
    'EVOLVIA_NFSE_SANDBOX_API_KEY',
    'EVOLVIA_NFSE_SANDBOX_EMPRESA_ID',
  ]) delete process.env[key];
  try {
    assert.deepEqual(buildSandboxFiscalRegistry({ $queryRaw: async () => [] }), []);
    process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER = 'enotas';
    process.env.EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID = 'org_1';
    process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY = '3550308';
    assert.deepEqual(buildSandboxFiscalRegistry({ $queryRaw: async () => [] }), []);
    process.env.EVOLVIA_NFSE_SANDBOX_API_KEY = 'encoded-api-key-fixture-123456';
    process.env.EVOLVIA_NFSE_SANDBOX_EMPRESA_ID = 'empresa-sandbox-01';
    const registry = buildSandboxFiscalRegistry({ $queryRaw: async () => [] });
    assert.equal(registry.length, 1);
    assert.equal(registry[0].provider, 'enotas');
    assert.equal(registry[0].environment, 'SANDBOX');
    assert.equal(readSandboxFiscalCredentials().provider, 'enotas');
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
});
