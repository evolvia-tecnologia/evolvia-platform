import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EMPTY_LEGAL_PROFILE, legalProfilePayload } from '../lib/organization-legal-profile.ts';

test('o salvamento de dados legais já gravados envia somente os campos aceitos pela API', () => {
  const stored = {
    ...EMPTY_LEGAL_PROFILE,
    legalName: 'Organização de Teste',
    complement: null,
    asaasWalletId: null,
    organizationId: 'org-1',
    country: 'BR',
    revision: 3,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const payload = legalProfilePayload(stored, 3);
  assert.deepEqual(Object.keys(payload).sort(), [...Object.keys(EMPTY_LEGAL_PROFILE), 'expectedRevision'].sort());
  assert.equal(payload.expectedRevision, 3);
  assert.equal(payload.legalName, 'Organização de Teste');
  assert.equal(payload.complement, '');
  assert.equal(payload.asaasWalletId, '');

  const dto = readFileSync(new URL('../../api/src/organization-legal.dto.ts', import.meta.url), 'utf8');
  const accepted = [...dto.matchAll(/ (\w+)[!?]: /gu)].map((match) => match[1]).sort();
  assert.deepEqual(Object.keys(payload).sort(), accepted);
});

test('a página de dados legais usa o corpo filtrado', () => {
  const page = readFileSync(new URL('../app/organizacoes/[id]/dados-fiscais/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /JSON\.stringify\(legalProfilePayload\(profile, revision\)\)/u);
});
