import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultLotEnd } from '../lib/registration-lot-period.ts';

const start = new Date('2027-01-01T12:00:00.000Z');

test('lote novo encerra em sete dias quando o evento termina depois', () => {
  assert.equal(defaultLotEnd(start, '2027-02-01T00:00:00.000Z').toISOString(), '2027-01-08T12:00:00.000Z');
  assert.equal(defaultLotEnd(start, null).toISOString(), '2027-01-08T12:00:00.000Z');
});

test('lote novo não ultrapassa o fim de um evento próximo', () => {
  assert.equal(defaultLotEnd(start, '2027-01-03T18:30:00.000Z').toISOString(), '2027-01-03T18:30:00.000Z');
});

test('evento já encerrado mantém o período padrão para a validação explicar', () => {
  assert.equal(defaultLotEnd(start, '2026-12-01T00:00:00.000Z').toISOString(), '2027-01-08T12:00:00.000Z');
});
