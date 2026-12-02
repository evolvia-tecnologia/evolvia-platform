import assert from 'node:assert/strict';
import test from 'node:test';
import { ExhibitorService } from '../dist/exhibitor.service.js';

function fixture({ forbidden = false, active = true } = {}) {
  const calls = [];
  const scope = { id: 'event-a', organizationId: 'org-a', name: 'Feira', slug: 'feira', status: 'PUBLISHED',
    capabilities: active ? [{ id: 'cap-a' }] : [] };
  const prisma = {
    event: { findUnique: async ({ where }) => { assert.deepEqual(where, { id: scope.id }); return scope; } },
    eventExhibitorCredential: { findMany: async (args) => {
      calls.push(args);
      return Array.from({ length: 101 }, (_, i) => ({
        id: 'credential-' + i, companyId: 'company-a', kind: 'ASSEMBLER',
        fullName: 'Pessoa ' + i, badgeName: 'Pessoa', role: 'Montador',
        credentialedAt: null, printedAt: new Date('2026-12-01T00:00:00Z'),
        company: { tradeName: 'Empresa', kind: 'PROVIDER' },
      }));
    } },
  };
  const authorization = { requireRole: async (userId, orgId, roles) => {
    assert.equal(userId, 'user-a'); assert.equal(orgId, 'org-a');
    assert.ok(roles.includes('OWNER')); assert.ok(!roles.includes('OPERATOR'));
    if (forbidden) throw Error('forbidden');
    return { role: 'OWNER' };
  } };
  return { calls, service: new ExhibitorService(prisma, authorization) };
}
test('global CAEX search scopes company and credentials, paginates and minimizes projection', async () => {
  const { calls, service } = fixture();
  const result = await service.caexCredentials('user-a', 'event-a', ' Pessoa ', 'PROVIDER', 'ASSEMBLER', '21');
  assert.equal(calls.length, 1);
  const { where, skip, take, orderBy, select } = calls[0];
  assert.equal(where.eventId, 'event-a'); assert.equal(where.organizationId, 'org-a');
  assert.deepEqual(where.company, { eventId: 'event-a', organizationId: 'org-a', kind: 'PROVIDER' });
  assert.equal(where.kind, 'ASSEMBLER');
  assert.deepEqual(where.OR, [
    { fullName: { contains: 'Pessoa', mode: 'insensitive' } },
    { badgeName: { contains: 'Pessoa', mode: 'insensitive' } },
    { company: { eventId: 'event-a', organizationId: 'org-a', tradeName: { contains: 'Pessoa', mode: 'insensitive' } } },
  ]);
  assert.equal(skip, 2100); assert.equal(take, 101);
  assert.deepEqual(orderBy, [{ fullName: 'asc' }, { id: 'asc' }]);
  assert.equal(select.document, undefined); assert.equal(select.phone, undefined);
  assert.equal(result.page, 21); assert.equal(result.hasMore, true); assert.equal(result.items.length, 100);
  assert.equal(result.items[0].printedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(result.items[0].companyKind, 'PROVIDER'); assert.equal(result.items[0].company, undefined);
});
test('CAEX rejects invalid filters before credential query', async () => {
  for (const args of [['x'.repeat(121), 'PROVIDER', 'ALL', '0'], ['', 'OTHER', 'ALL', '0'], ['', 'PROVIDER', 'OTHER', '0'], ['', 'PROVIDER', 'ALL', '-1']]) {
    const { calls, service } = fixture();
    await assert.rejects(() => service.caexCredentials('user-a', 'event-a', ...args), e => e.getStatus?.() === 400);
    assert.equal(calls.length, 0);
  }
});
test('CAEX denies unauthorized organization and inactive module before credential query', async () => {
  for (const options of [{ forbidden: true }, { active: false }]) {
    const { calls, service } = fixture(options);
    await assert.rejects(() => service.caexCredentials('user-a', 'event-a'));
    assert.equal(calls.length, 0);
  }
});
