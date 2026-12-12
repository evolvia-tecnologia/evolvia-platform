import assert from 'node:assert/strict';
import test from 'node:test';
import { issueBarcodeValue, verifyBarcodeValue } from '../../api/src/check-in-policy.ts';
import { code128Codewords, code128Modules } from '../lib/code128.ts';

function decodeCodewords(codewords) {
  const start = codewords[0];
  assert.ok([103, 104, 105].includes(start));
  assert.equal(codewords.at(-1), 106);
  const expectedChecksum = codewords.slice(0, -2)
    .reduce((sum, codeword, index) => sum + codeword * (index || 1), 0) % 103;
  assert.equal(codewords.at(-2), expectedChecksum);

  let set = start === 103 ? 'A' : start === 104 ? 'B' : 'C';
  let decoded = '';
  for (const codeword of codewords.slice(1, -2)) {
    if (set === 'C') {
      if (codeword === 100) { set = 'B'; continue; }
      if (codeword === 101) { set = 'A'; continue; }
      decoded += String(codeword).padStart(2, '0');
      continue;
    }
    if (set === 'A' && codeword === 100) { set = 'B'; continue; }
    if (set === 'A' && codeword === 99) { set = 'C'; continue; }
    if (set === 'B' && codeword === 101) { set = 'A'; continue; }
    if (set === 'B' && codeword === 99) { set = 'C'; continue; }
    decoded += String.fromCharCode(codeword + 32);
  }
  return decoded;
}

test('o código de barras Code 128 B começa no start B e fecha no stop', () => {
  const modules = code128Modules('HI');
  assert.match(modules, /^211214/u);
  assert.match(modules, /2331112$/u);
  assert.equal(modules.length > 20, true);
});

test('otimização Code128 C preserva exatamente credenciais autenticadas emitidas pelo backend', () => {
  const secret = 'test-secret-with-at-least-32-characters';
  const eventId = 'event-test-741';
  const reservations = [
    '1234567890',
    'clx2z4q6m8n0p1r3t5v7x9bc',
  ];

  for (const reservationId of reservations) {
    const token = issueBarcodeValue(eventId, reservationId, secret);
    assert.equal(verifyBarcodeValue(eventId, token, secret), reservationId);
    const codewords = code128Codewords(token);
    assert.equal(decodeCodewords(codewords), token);
  }

  const numericToken = issueBarcodeValue(eventId, reservations[0], secret);
  const optimizedUnits = [...code128Modules(numericToken)]
    .reduce((total, width) => total + Number(width), 0);
  const setBOnlyUnits = 11 * (numericToken.length + 2) + 13;
  assert.ok(optimizedUnits < setBOnlyUnits, 'pares numéricos devem usar Code Set C');
  assert.ok(code128Codewords(numericToken).includes(99), 'a codificação troca para Code Set C');
});
