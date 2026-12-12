import assert from 'node:assert/strict';
import test from 'node:test';
import { compactCredentialAlias, isCompactCredentialAlias } from '../dist/compact-credential-policy.js';

const secret = 'test-secret-with-at-least-32-characters';
test('compact alias is deterministic, numeric and separated by tenant, event, reservation and key', () => {
  const args = ['event-a', 'org-a', 'reservation-a', secret];
  const value = compactCredentialAlias(...args);
  assert.match(value, /^92[0-9]{30}$/u);
  assert.equal(isCompactCredentialAlias(value), true);
  assert.equal(compactCredentialAlias(...args), value);
  for (let i = 0; i < args.length; i++) {
    const other = [...args]; other[i] += '-other';
    assert.notEqual(compactCredentialAlias(...other), value);
  }
});
test('compact alias rejects malformed values and weak configuration', () => {
  for (const value of [null, 123, '', '92' + '9'.repeat(30), '93' + '0'.repeat(30), '92' + '0'.repeat(29)]) {
    assert.equal(isCompactCredentialAlias(value), false);
  }
  assert.throws(() => compactCredentialAlias('event-a', '', 'reservation-a', secret));
  assert.throws(() => compactCredentialAlias('event-a', 'org-a', 'reservation-a', 'short'));
});
