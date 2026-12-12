import assert from 'node:assert/strict';
import test from 'node:test';
import { interpretKioskDocument } from '../lib/kiosk-copy.ts';

test('o totem lê CPF só com 11 números válidos e passaporte numérico ou alfanumérico', () => {
  assert.deepEqual(interpretKioskDocument('529.982.247-25'), { ok: true, value: '52998224725' });
  assert.deepEqual(interpretKioskDocument('111.111.111-11'), { ok: false, error: 'cpf' });
  assert.deepEqual(interpretKioskDocument('12345678901'), { ok: false, error: 'cpf' });
  assert.deepEqual(interpretKioskDocument('123456789'), { ok: true, value: '123456789' });
  assert.deepEqual(interpretKioskDocument('AB123456789'), { ok: true, value: 'AB123456789' });
  assert.equal(interpretKioskDocument('AB123456789').value.length, 11);
  assert.deepEqual(interpretKioskDocument('ab-12'), { ok: false, error: 'short' });
  assert.deepEqual(interpretKioskDocument(''), { ok: false, error: 'empty' });
});
