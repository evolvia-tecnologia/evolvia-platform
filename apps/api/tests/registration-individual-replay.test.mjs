import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { RegistrationReservationsService, canonicalPayload } from '../dist/registration-reservations.service.js';
import { normalizePublicRegistration } from '../dist/registration-reservations-policy.js';
const readableTerms = { exists: async () => true };

const input = { categoryId: 'category_001', lotId: 'lot_0001', answers: {
  full_name: 'Participante Ficticio', preferred_name: 'Participante',
  identity_document: 'PASSPORT12345', email: 'test@example.test', phone: '11999999999', terms_acceptance: true,
}};
const key = 'replay-g083-key-12345';
const hash = value => createHash('sha256').update(value).digest('hex');
const event = { id:'event_001', organizationId:'org_001', status:'PUBLISHED', profileCode:null, eventType:null };
function fixture(mode) {
  let notifications = 0;
  let reads = 0;
  const winner = { organizationId: mode === 'foreign' ? 'org_other' : event.organizationId, protocol:'EVO-0123456789ABCDEF', status:'CONFIRMED', basePriceCents:15000,
    discountPercent:100, finalPriceCents:0, expiresAt:null, confirmedAt:new Date('2026-12-01T00:00:00Z'),
    payloadHash: mode === 'different' ? 'different' : hash(canonicalPayload(normalizePublicRegistration(input))) };
  const prisma = {
    $transaction: async () => { throw new Prisma.PrismaClientKnownRequestError('unique', { code:'P2002', clientVersion:'6.19.3' }); },
    event: { findUnique: async ({where}) => { assert.equal(where.slug,'evento-teste'); return event; } },
    eventRegistrationReservation: { findUnique: async ({where}) => {
      reads++;
      assert.deepEqual(where,{eventId_idempotencyKeyHash:{eventId:event.id,idempotencyKeyHash:hash(key)}});
      return mode === 'missing' ? null : winner;
    }},
  };
  const service = new RegistrationReservationsService(prisma,{isConfigured:()=>false},{notifyRegistrationConfirmed:async()=>{notifications++;}},{}, readableTerms);
  return { service, counts:()=>({notifications,reads}) };
}
test('individual P2002 replays scoped winner without notification', async () => {
  const f = fixture('same');
  const result = await f.service.reserve('evento-teste',input,key);
  assert.equal(result.protocol,'EVO-0123456789ABCDEF');
  assert.equal(result.finalPriceCents,0);
  assert.deepEqual(f.counts(),{notifications:0,reads:1});
});
for (const mode of ['different','missing','foreign']) {
  test('individual P2002 rejects '+mode+' winner', async () => {
    const f = fixture(mode);
    await assert.rejects(()=>f.service.reserve('evento-teste',input,key),error=>error.getStatus?.()===409);
    assert.deepEqual(f.counts(),{notifications:0,reads:1});
  });
}

test('individual existing replay rejects a foreign tenant before any writes', async () => {
  let transactions = 0;
  let notifications = 0;
  const prisma = {
    $transaction: async (callback) => {
      transactions++;
      return callback({
        event: { findUnique: async () => event },
        // #691: `reserve` revalida a moderação dentro da transação.
        platformEventModeration: { findUnique: async () => null },
        eventRegistrationReservation: { findUnique: async ({ where }) => {
          assert.deepEqual(where, { eventId_idempotencyKeyHash: { eventId: event.id, idempotencyKeyHash: hash(key) } });
          return { organizationId: 'org_other', payloadHash: hash(canonicalPayload(normalizePublicRegistration(input))) };
        } },
      });
    },
  };
  const service = new RegistrationReservationsService(prisma, { isConfigured: () => false },
    { notifyRegistrationConfirmed: async () => { notifications++; } }, {}, readableTerms);
  await assert.rejects(() => service.reserve('evento-teste', input, key), error => error.getStatus?.() === 409);
  assert.equal(transactions, 1);
  assert.equal(notifications, 0);
});
