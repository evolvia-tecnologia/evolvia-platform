import assert from 'node:assert/strict';
import test from 'node:test';
import { EventPublicationService } from '../dist/event-publication/event-publication.service.js';
const termsStorage = { exists: async () => true };

const event = {
  id: 'evt_single_day',
  organizationId: 'org_single_day',
  name: 'Festival Evolvia',
  slug: 'festival-evolvia',
  status: 'SETUP',
  format: 'ONLINE',
  registrationMode: 'FREE',
  startDate: new Date('2026-10-10T12:00:00.000Z'),
  endDate: null,
  timeZone: 'America/Sao_Paulo',
  venue: null,
};

const publication = {
  id: 'pub_single_day',
  organizationId: event.organizationId,
  eventId: event.id,
  shortDescription: 'Evento de um dia.',
  fullDescription: null,
  publicContactEmail: null,
  publicContactPhone: null,
  logoAssetId: null,
  coverAssetId: 'asset_cover_single_day',
  seoTitle: null,
  seoDescription: null,
  socialImageAssetId: null,
  accessibilitySummary: null,
  themeConfig: null,
  revision: 1,
  createdAt: new Date('2026-08-11T00:00:00.000Z'),
  updatedAt: new Date('2026-08-11T00:00:00.000Z'),
};

test('checklist aceita evento de um dia com início definido e sem data de término', async () => {
  const prisma = {
    event: { findUnique: async () => event },
    eventRegistrationTermsDocument: {
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { eventId: event.id, organizationId: event.organizationId, state: 'ACTIVE' });
        return null;
      },
    },
    // O evento deste caso e ONLINE: com o item ONLINE_ACCESS no checklist, sem
    // transmissao configurada ele passaria a bloquear e o caso deixaria de medir
    // o que se propoe (datas e midia). A transmissao vai configurada de proposito.
    eventCapability: { findUnique: async () => ({ status: 'ACTIVE', config: { kind: 'VIDEOCONFERENCE', title: 'Sala principal', url: 'https://meet.example.com/qa' } }) },
  };
  const authorization = {
    requireMembership: async () => ({ role: 'OWNER' }),
  };
  const repository = {
    findByScope: async () => publication,
    findSectionsByScope: async () => [],
  };

  const service = new EventPublicationService(prisma, authorization, repository, termsStorage);
  const payload = await service.getAdmin('user_1', event.id);
  const dates = payload.checklist.items.find((item) => item.code === 'EVENT_DATES');

  assert.ok(dates);
  assert.equal(dates.ready, true);
  assert.equal(dates.required, true);
  const publicMedia = payload.checklist.items.find((item) => item.code === 'PUBLIC_MEDIA');

  assert.ok(publicMedia);
  assert.equal(publicMedia.ready, true);
  assert.equal(publicMedia.required, true);
  assert.equal(payload.checklist.blockingCount, 1);
  assert.equal(payload.permissions.canSubmitForHomologation, false);
  assert.equal(payload.checklist.items.find((item) => item.code === 'REGISTRATION_TERMS').ready, false);
  assert.equal(payload.registrationTermsReady, false);
  prisma.eventRegistrationTermsDocument.findFirst = async () => ({ id: 'term_1' });
  const ready = await service.getAdmin('user_1', event.id);
  assert.equal(ready.registrationTermsReady, true);
  assert.equal(ready.permissions.canSubmitForHomologation, true);
  const missing = new EventPublicationService(prisma, authorization, repository, { exists: async () => false });
  const unreadable = await missing.getAdmin('user_1', event.id);
  assert.equal(unreadable.registrationTermsReady, false);
  assert.equal(unreadable.checklist.items.find((item) => item.code === 'REGISTRATION_TERMS').ready, false);
});
