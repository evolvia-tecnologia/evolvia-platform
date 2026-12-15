import assert from 'node:assert/strict';
import test from 'node:test';
import { EventProfileCode, EventStatus, MembershipRole } from '@prisma/client';
import { EventMutationPolicy } from '../dist/event-mutation-policy.service.js';

import { ScientificStructureService } from '../dist/scientific-structure.service.js';

const policy = new EventMutationPolicy();

for (const status of Object.values(EventStatus)) {
  test(`permite editar a fundação no estado ${status}`, () => {
    assert.doesNotThrow(() => policy.assertFoundationMutable(status));
    const expected = status === EventStatus.DRAFT ? EventStatus.SETUP : status;
    assert.equal(policy.statusAfterFoundationCompletion(status), expected);
  });
}

test('rejeita estado de evento desconhecido', () => {
  assert.throws(
    () => policy.assertFoundationMutable('UNKNOWN'),
    (error) => {
      assert.equal(error.getStatus(), 409);
      assert.equal(error.getResponse().code, 'INVALID_EVENT_STATE');
      return true;
    },
  );
});

test('organizador cadastra avaliadora na grade de evento publicado com auditoria', async () => {
  const event = {
    id: 'congresso',
    organizationId: 'organizacao',
    status: EventStatus.PUBLISHED,
    profileCode: EventProfileCode.SCIENTIFIC_EVENT,
  };
  let person;
  let audit;
  const prisma = {
    event: { findUnique: async () => event },
    scientificPerson: { findMany: async () => [person] },
    scientificRole: { findMany: async () => [] },
    scientificCommittee: { findMany: async () => [] },
    scientificTaxonomyNode: { findMany: async () => [] },
    $transaction: async (write) => write({
      scientificPerson: {
        create: async ({ data }) => (person = { id: 'avaliadora', ...data }),
      },
      auditLog: { create: async ({ data }) => { audit = data; } },
    }),
  };
  const authorization = {
    requireRole: async (userId, organizationId, roles) => {
      assert.equal(userId, 'organizador');
      assert.equal(organizationId, event.organizationId);
      assert.ok(roles.includes(MembershipRole.MANAGER));
    },
  };
  const service = new ScientificStructureService(prisma, authorization, policy);
  const result = await service.createPerson('organizador', event.id, { name: 'Avaliadora QA' });

  assert.equal(result.event.status, EventStatus.PUBLISHED);
  assert.equal(result.people[0].name, 'Avaliadora QA');
  assert.equal(person.eventId, event.id);
  assert.equal(person.organizationId, event.organizationId);
  assert.equal(audit.eventId, event.id);
  assert.equal(audit.action, 'scientific.structure.person_created');
  assert.equal(audit.actorUserId, 'organizador');
});
