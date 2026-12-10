import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const script = await readFile(new URL('../scripts/verify-sandbox-evidence.mjs', import.meta.url), 'utf8');
const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');

test('script despacha refund, inbox e nfse e oferece --check-config', () => {
  assert.match(script, /--check-config/u);
  assert.match(script, /verify-sandbox-refund\.mjs/u);
  assert.match(script, /verify-confirmation-inbox\.mjs/u);
  assert.match(script, /verify-sandbox-nfse\.mjs/u);
  assert.match(script, /Configuração de homologação incompleta/u);
  assert.doesNotMatch(script, /ASAAS_REFUND_SANDBOX_TOKEN|EVOLVIA_TEST_MAIL_TOKEN|EVOLVIA_NFSE_SANDBOX_API_KEY/u);
});

test('imagem da API copia e valida o despachante', () => {
  assert.match(dockerfile, /verify-sandbox-evidence\.mjs/u);
  assert.match(dockerfile, /inspectSandboxEvidenceConfig/u);
});
