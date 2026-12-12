import assert from 'node:assert/strict';
import test from 'node:test';
import { readPostEventReport } from '../dist/post-event-report-reader.js';

test('grouped entry without group checkout never inherits an individual paid checkout', async () => {
  const event = { id: 'event', organizationId: 'org', name: 'Test', profileCode: null, status: 'PUBLISHED', startDate: null, endDate: null, timeZone: 'UTC', registrationMode: 'PAID' };
  const paid = { status: 'PAID', amountCents: 1500, paidAt: new Date('2026-12-03T10:00:00Z') };
  const row = { id: 'r', status: 'CONFIRMED', expiresAt: null, categoryId: 'c', category: { name: 'Geral' }, finalPriceCents: 1500, registrationData: {}, registrationFormVersion: null, checkIn: null, checkout: paid };
  const tx = {
    eventRegistrationForm: { findUnique: async () => null },
    eventRegistrationFormVersion: { findMany: async () => [] },
    eventCapability: { findMany: async () => [] },
    $queryRaw: async () => [{ issued: 0, confirmed: 0 }],
    sandboxRefundOperation: { aggregate: async () => ({ _sum: { amountCents: null } }) },
    eventPublicPageView: { findMany: async () => [] },
    eventRegistrationReservation: { findMany: async ({ where }) => { assert.deepEqual(where, { eventId: 'event', organizationId: 'org' }); return [{ ...row, orderEntry: { finalPriceCents: 1500, order: { checkout: null } } }, { ...row, id: 'individual', orderEntry: null }]; } },
  };
  const report = await readPostEventReport({ $transaction: async (callback) => callback(tx) }, event);
  assert.equal(report.payment.paid, 1);
  assert.equal(report.payment.receivedCents, 1500);
});
