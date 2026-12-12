import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// No estágio Docker de unitários só existem src/ e tests/ — não scripts/.
const source = await readFile(new URL('../src/verify-sandbox-evidence-config.ts', import.meta.url), 'utf8');

test('config do despachante cobre refund, inbox e nfse sem embutir segredos', () => {
  assert.match(source, /EvidenceChannel = 'refund' \| 'inbox' \| 'nfse'/u);
  assert.match(source, /inspectAllSandboxEvidenceConfigs/u);
  assert.match(source, /ASAAS_REFUND_SANDBOX_ORGANIZATION_ID/u);
  assert.match(source, /EVOLVIA_TEST_MAIL_JMAP_URL/u);
  assert.match(source, /EVOLVIA_NFSE_SANDBOX_PROVIDER/u);
  assert.doesNotMatch(source, /ghs_|sk_live|Bearer [A-Za-z0-9]/u);
});
