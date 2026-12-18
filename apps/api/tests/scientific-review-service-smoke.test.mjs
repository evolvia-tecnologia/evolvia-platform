import assert from 'node:assert/strict';
import test from 'node:test';
import { ScientificReviewsService } from '../dist/scientific-reviews.service.js';

function makeService({ people = [], submissions = [] } = {}) {
  const event = {
    id: 'event-1',
    name: 'Congresso Evolvia',
    organizationId: 'org-1',
    profileCode: 'SCIENTIFIC_EVENT',
    status: 'SETUP',
  };
  const prisma = {
    event: { findUnique: async () => event },
    scientificSubmissionConfig: { findUnique: async () => ({ reviewMode: 'DOUBLE_BLIND' }) },
    scientificReviewCriterion: { findMany: async () => [] },
    scientificReviewAssignment: { findMany: async () => [] },
    scientificPerson: { findMany: async () => people },
    scientificSubmission: { findMany: async () => submissions },
  };
  const authorization = { requireRole: async () => ({ role: 'OWNER' }) };
  const mutationPolicy = { assertFoundationMutable: () => undefined };
  return new ScientificReviewsService(prisma, authorization, mutationPolicy);
}

test('smoke A7: painel da comissão expõe somente administração e acompanhamento', async () => {
  const management = await makeService().getManagement('owner-1', 'event-1');

  assert.equal(management.reviewMode, 'DOUBLE_BLIND');
  assert.equal(management.actorBoundary.management, 'ORGANIZER_COMMITTEE');
  assert.equal(management.actorBoundary.reviewerActionsAvailableHere, false);
  assert.match(management.actorBoundary.message, /avaliador em área própria/i);
  assert.match(management.nextAction, /critérios de avaliação/i);
  assert.equal(management.summary.criteria, 0);
  assert.equal(management.summary.assigned, 0);
});

test('painel sinaliza conflito por pessoa, e-mail da autoria e e-mail da inscrição', async () => {
  const people = [
    { id: 'author', email: 'changed@example.test' },
    { id: 'coauthor-contact', email: ' COAUTHOR@example.test ' },
    { id: 'owner-contact', email: 'owner@example.test' },
    { id: 'independent', email: 'reviewer@example.test' },
  ];
  const submissions = [
    {
      id: 'work-1',
      authors: [
        { personId: 'author', person: { email: 'original@example.test' } },
        { personId: 'coauthor', person: { email: 'coauthor@example.test' } },
      ],
      ownerReservation: { registrationData: { email: 'Owner@example.test', privateField: 'private' } },
    },
    {
      id: 'work-2',
      authors: [{ personId: 'independent', person: { email: 'reviewer@example.test' } }],
      ownerReservation: null,
    },
  ];
  const management = await makeService({ people, submissions }).getManagement('owner-1', 'event-1');

  assert.deepEqual(management.submissions.map((work) => work.conflictingReviewerIds), [
    ['author', 'coauthor-contact', 'owner-contact'],
    ['independent'],
  ]);
  assert.ok(management.submissions.every((work) => !Object.hasOwn(work, 'ownerReservation')));
});
