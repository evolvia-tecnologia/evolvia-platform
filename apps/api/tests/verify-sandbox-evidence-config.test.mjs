import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectAllSandboxEvidenceConfigs,
  inspectSandboxEvidenceConfig,
} from '../dist/verify-sandbox-evidence-config.js';

test('sem secrets todos os canais ficam fail-closed', () => {
  const report = inspectAllSandboxEvidenceConfigs({});
  assert.equal(report.length, 3);
  for (const row of report) {
    assert.equal(row.ready, false);
    assert.ok(row.missing.length > 0);
  }
});

test('NFS-e exige provedor enotas e URL autorizada', () => {
  const env = {
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'notazz',
    EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID: 'org',
    EVOLVIA_NFSE_SANDBOX_MUNICIPALITY: '3550308',
    EVOLVIA_NFSE_SANDBOX_API_KEY: 'encoded-api-key-fixture',
    EVOLVIA_NFSE_SANDBOX_EMPRESA_ID: 'empresa-1',
    EVOLVIA_NFSE_SANDBOX_API_URL: 'https://evil.example',
  };
  const bad = inspectSandboxEvidenceConfig('nfse', env);
  assert.equal(bad.ready, false);
  assert.ok(bad.missing.includes('EVOLVIA_NFSE_SANDBOX_PROVIDER'));
  assert.ok(bad.missing.includes('EVOLVIA_NFSE_SANDBOX_API_URL'));

  const good = inspectSandboxEvidenceConfig('nfse', {
    ...env,
    EVOLVIA_NFSE_SANDBOX_PROVIDER: 'enotas',
    EVOLVIA_NFSE_SANDBOX_API_URL: 'https://api.notagateway.com.br',
  });
  assert.equal(good.ready, true);
  assert.deepEqual(good.missing, []);
});

test('Pix Sandbox exige organização de execução idêntica', () => {
  const report = inspectSandboxEvidenceConfig('refund', {
    ASAAS_REFUND_SANDBOX_ORGANIZATION_ID: 'org-a',
    ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID: 'org-b',
    ASAAS_REFUND_SANDBOX_TOKEN: 'token-sandbox',
  });
  assert.equal(report.ready, false);
  assert.ok(report.missing.includes('ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID'));
});

test('caixa JMAP rejeita endpoint não HTTPS', () => {
  const report = inspectSandboxEvidenceConfig('inbox', {
    EVOLVIA_TEST_MAIL_ORGANIZATION_ID: 'org',
    EVOLVIA_TEST_MAIL_RECIPIENT: 'caixa@example.invalid',
    EVOLVIA_TEST_MAIL_ACCOUNT_ID: 'acc',
    EVOLVIA_TEST_MAIL_INBOX_ID: 'inbox',
    EVOLVIA_TEST_MAIL_JMAP_URL: 'http://mail.example.invalid/jmap',
    EVOLVIA_TEST_MAIL_TOKEN: 'token',
    EVOLVIA_EMAIL_FROM: 'noreply@example.invalid',
    EVOLVIA_PUBLIC_BASE_URL: 'https://app.example.invalid',
  });
  assert.equal(report.ready, false);
  assert.ok(report.missing.includes('EVOLVIA_TEST_MAIL_JMAP_URL'));
});
