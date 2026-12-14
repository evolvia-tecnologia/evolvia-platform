import assert from 'node:assert/strict';
import test from 'node:test';
import { EventDeskService } from '../dist/event-desk.service.js';

test('sorteios concorrentes usam todo o grupo e todo o histórico dentro do lock do evento', async () => {
  const queries = [];
  const drawn = new Set(Array.from({ length: 201 }, (_, i) => `old-${i}`));
  let tail = Promise.resolve();
  const prisma = {
    async $transaction(callback) {
      let release;
      try {
        return await callback({
          // #691: o sorteio revalida a moderação depois do SELECT ... FOR UPDATE.
          platformEventModeration: { findUnique: async () => null },
          async $queryRaw(queryOrStrings, ...values) {
            // Prisma.sql do sorteio, ou tagged template da revalidação (#691 TOCTOU).
            const query = queryOrStrings?.sql != null
              ? queryOrStrings
              : { sql: queryOrStrings.join('?'), values };
            queries.push(query);
            if (query.sql.includes('FROM "Event"')) {
              // A trava extra de revalidarModeracao (só eventId) não serializa o grupo.
              if (!query.sql.includes('organizationId')) return [{ id: 'event' }];
              const preceding = tail;
              tail = new Promise((resolve) => { release = resolve; });
              await preceding;
              return [{ id: 'event' }];
            }
            assert.match(query.sql, /NOT EXISTS/u);
            assert.match(query.sql, /d\."entityId" = r\."id"/u);
            assert.match(query.sql, /d\."organizationId" = r\."organizationId"/u);
            assert.match(query.sql, /d\."eventId" = r\."eventId"/u);
            assert.doesNotMatch(query.sql, /LIMIT 200|LIMIT 5000/u);
            if (query.sql.includes('COUNT(*)')) return [{ total: 6001n }];
            assert.match(query.sql, /OFFSET.*LIMIT 1 FOR UPDATE OF r/u);
            const offset = query.values.at(-1);
            assert.ok(Number.isInteger(offset) && offset >= 0 && offset < 6001);
            return [{ id: drawn.has('last-6001') ? 'next-6000' : 'last-6001' }];
          },
          eventRegistrationReservation: {
            findFirst: async ({ where }) => ({ id: where.id, protocol: `EVO-${where.id}`, registrationData: {}, category: { name: 'Participante' } }),
          },
          auditLog: { create: async ({ data }) => { assert.ok(!drawn.has(data.entityId)); drawn.add(data.entityId); } },
        });
      } finally { release?.(); }
    },
  };
  const service = new EventDeskService(prisma, {});
  service.eventFor = async () => ({ id: 'event', organizationId: 'org', status: 'PUBLISHED', capabilities: [{ code: 'credential' }] });
  const results = await Promise.all([1, 2].map(() => service.draw('operator', 'event', { scope: 'ALL', allowRepeat: false })));
  assert.deepEqual(results.map((result) => result.winner.reservationId), ['last-6001', 'next-6000']);
  // Trava do sorteio (com organizationId); a de revalidarModeracao é aparte.
  const locks = queries.filter((q) => q.sql.includes('FROM "Event"') && q.sql.includes('organizationId'));
  assert.equal(locks.length, 2);
  assert.deepEqual(locks[0].values, ['event', 'org']);
  assert.ok(queries.some((q) => /FROM "Event".*FOR UPDATE/u.test(q.sql) && !q.sql.includes('organizationId')),
    'revalidarBalcao com travarEvento tem de travar Event antes de ler a moderação');
});
