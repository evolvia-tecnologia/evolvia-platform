import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureCompactCredential, resolveCredentialScan } from '../dist/compact-credential-store.js';
import { compactCredentialAlias } from '../dist/compact-credential-policy.js';
import { issueBarcodeValue, issueCheckInCode } from '../dist/check-in-policy.js';

const scope = { organizationId: 'org-a', eventId: 'event-a' };
const id = 'clx2z4q6m8n0p1r3t5v7x9bc';
const secret = 'test-secret-with-at-least-32-characters';
function fixture(status = 'CONFIRMED') {
  const row = { ...scope, id, status, compactCredentialAlias: null };
  const calls = [];
  const matches = where => Object.entries(where).every(([key, value]) => row[key] === value);
  const store = { eventRegistrationReservation: {
    findFirst: async ({ where, select }) => {
      calls.push({ where, select });
      return matches(where) ? Object.fromEntries(Object.keys(select).map(k => [k, row[k]])) : null;
    },
    updateMany: async ({ where, data }) => {
      calls.push({ where, data });
      if (!matches(where)) return { count: 0 };
      Object.assign(row, data); return { count: 1 };
    },
  }};
  return { store, row, calls };
}
test('concurrent issue preserves one alias, including reissue after key change', async () => {
  const { store, row, calls } = fixture();
  const results = await Promise.all(Array.from({ length: 8 }, () => ensureCompactCredential(store, scope, id, secret)));
  const expected = compactCredentialAlias(scope.eventId, scope.organizationId, id, secret);
  assert.deepEqual(results, Array(8).fill(expected));
  assert.equal(row.compactCredentialAlias, expected);
  assert.equal(await ensureCompactCredential(store, scope, id, secret + '-new'), expected);
  for (const call of calls) {
    assert.equal(call.where.eventId, scope.eventId);
    assert.equal(call.where.organizationId, scope.organizationId);
    assert.equal(call.where.status, 'CONFIRMED');
  }
});
test('compact scan rejects other tenant, event, unknown and cancelled reservation', async () => {
  const { store, row } = fixture();
  const alias = await ensureCompactCredential(store, scope, id, secret);
  assert.equal(await resolveCredentialScan(store, scope, alias, secret), id);
  assert.equal(await resolveCredentialScan(store, { ...scope, organizationId: 'org-b' }, alias, secret), null);
  assert.equal(await resolveCredentialScan(store, { ...scope, eventId: 'event-b' }, alias, secret), null);
  assert.equal(await resolveCredentialScan(store, scope, '92' + '0'.repeat(30), secret), null);
  row.status = 'CANCELLED';
  assert.equal(await resolveCredentialScan(store, scope, alias, secret), null);
  await assert.rejects(() => ensureCompactCredential(store, scope, id, secret));
});
test('legacy signed QR and barcode still resolve without alias lookup', async () => {
  const { store, calls } = fixture();
  for (const code of [issueBarcodeValue(scope.eventId, id, secret), issueCheckInCode(scope.eventId, id, secret)]) {
    assert.equal(await resolveCredentialScan(store, scope, code, secret), id);
    assert.equal(await resolveCredentialScan(store, { ...scope, eventId: 'event-b' }, code, secret), null);
  }
  assert.equal(calls.length, 0);
});
