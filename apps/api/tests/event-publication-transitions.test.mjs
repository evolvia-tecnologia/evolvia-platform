import assert from 'node:assert/strict';
import test from 'node:test';
import { EventPublicationService } from '../dist/event-publication/event-publication.service.js';
const termsStorage = { exists: async () => true };

const baseEvent = {
  id: 'evt_transition_1',
  organizationId: 'org_transition_1',
  name: 'Congresso Evolvia',
  slug: 'congresso-evolvia',
  status: 'SETUP',
  registrationMode: 'FREE',
  format: 'ONLINE',
  startDate: new Date('2026-10-10T12:00:00.000Z'),
  endDate: null,
  timeZone: 'America/Sao_Paulo',
  venue: null,
  updatedAt: new Date('2026-08-15T06:00:00.000Z'),
};

const basePublication = {
  id: 'pub_transition_1',
  organizationId: baseEvent.organizationId,
  eventId: baseEvent.id,
  shortDescription: 'Evento pronto para homologação.',
  fullDescription: null,
  publicContactEmail: null,
  publicContactPhone: null,
  logoAssetId: null,
  coverAssetId: 'asset_cover_transition',
  seoTitle: null,
  seoDescription: null,
  socialImageAssetId: null,
  accessibilitySummary: null,
  themeConfig: null,
  revision: 3,
  createdAt: new Date('2026-08-15T05:00:00.000Z'),
  updatedAt: new Date('2026-08-15T06:00:00.000Z'),
};

function makeHarness({ role = 'OWNER', event = baseEvent, publication = basePublication, responsibility = null, seller = null, terms = { id: 'terms_1' }, capability = { status: 'ACTIVE', config: { kind: 'VIDEOCONFERENCE', title: 'Sala principal', url: 'https://meet.example.com/qa' } } } = {}) {
  let transitionCalls = 0;
  const audits = [];
  const prisma = {
    event: { findUnique: async () => event },
    $transaction: async (callback) => callback({
      event: { findUnique: async () => event },
      eventRegistrationTermsDocument: { findFirst: async () => terms },
      eventCapability: { findUnique: async () => capability },
      eventFinancialResponsibility: { findUnique: async () => responsibility },
      organizationLegalProfile: { findUnique: async () => seller },
      auditLog: { create: async (entry) => { audits.push(entry); return entry; } },
    }),
  };
  const authorization = { requireMembership: async () => ({ role }) };
  const repository = {
    lockEventScope: async () => event,
    findByScope: async () => publication,
    findSectionsByScope: async () => [],
    transitionEventStatus: async (_tx, _organizationId, _eventId, _fromStatus, toStatus) => {
      transitionCalls += 1;
      return { status: toStatus, updatedAt: new Date('2026-08-15T06:30:00.000Z') };
    },
  };
  return {
    service: new EventPublicationService(prisma, authorization, repository, termsStorage),
    audits,
    get transitionCalls() { return transitionCalls; },
  };
}

test('MANAGER envia SETUP para HOMOLOGATION com checklist pronto e auditoria', async () => {
  const harness = makeHarness({ role: 'MANAGER' });
  const result = await harness.service.transitionStatus('user_manager', baseEvent.id, {
    targetStatus: 'HOMOLOGATION',
    publicationRevision: 3,
  });

  assert.equal(result.event.status, 'HOMOLOGATION');
  assert.equal(result.permissions.canEdit, true);
  assert.equal(result.permissions.canEditSections, true);
  assert.equal(result.permissions.canReturnToSetup, true);
  assert.equal(harness.transitionCalls, 1);
  assert.equal(harness.audits.length, 1);
  assert.equal(harness.audits[0].data.action, 'event.publication.status_changed');
  assert.deepEqual(harness.audits[0].data.metadata, {
    fromStatus: 'SETUP',
    toStatus: 'HOMOLOGATION',
    publicationRevision: 3,
    requiredChecklistReady: true,
    explicitPublicationConfirmation: false,
  });
});

test('checklist bloqueante impede entrada em homologação', async () => {
  const harness = makeHarness({ publication: { ...basePublication, shortDescription: null } });
  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION',
      publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'PUBLICATION_NOT_READY'
      && error.response.context.pendingCodes.includes('SHORT_DESCRIPTION'),
  );
  assert.equal(harness.transitionCalls, 0);
});

test('ausência de logo e capa bloqueia a entrada em homologação', async () => {
  const harness = makeHarness({
    publication: {
      ...basePublication,
      logoAssetId: null,
      coverAssetId: null,
    },
  });

  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION',
      publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'PUBLICATION_NOT_READY'
      && error.response.context.pendingCodes.includes('PUBLIC_MEDIA'),
  );
  assert.equal(harness.transitionCalls, 0);
});

test('revisão editorial obsoleta bloqueia a transição', async () => {
  const harness = makeHarness();
  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION',
      publicationRevision: 2,
    }),
    (error) => error?.response?.code === 'STALE_PUBLICATION_REVISION',
  );
  assert.equal(harness.transitionCalls, 0);
});

test('MANAGER não aprova homologação', async () => {
  const harness = makeHarness({ role: 'MANAGER', event: { ...baseEvent, status: 'HOMOLOGATION' } });
  await assert.rejects(
    () => harness.service.transitionStatus('user_manager', baseEvent.id, {
      targetStatus: 'READY_TO_PUBLISH',
      publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'INVALID_PUBLICATION_TRANSITION',
  );
  assert.equal(harness.transitionCalls, 0);
});

test('publicação exige confirmação literal e OWNER publica após READY_TO_PUBLISH', async () => {
  const readyEvent = { ...baseEvent, status: 'READY_TO_PUBLISH' };
  const harness = makeHarness({ event: readyEvent });

  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'PUBLISHED',
      publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'PUBLICATION_CONFIRMATION_REQUIRED',
  );
  assert.equal(harness.transitionCalls, 0);

  const result = await harness.service.transitionStatus('user_owner', baseEvent.id, {
    targetStatus: 'PUBLISHED',
    publicationRevision: 3,
    confirmation: 'PUBLICAR',
  });
  assert.equal(result.event.status, 'PUBLISHED');
  assert.equal(harness.transitionCalls, 1);
  assert.equal(harness.audits[0].data.metadata.explicitPublicationConfirmation, true);
});

test('VIEWER é negado antes de abrir transação de estado', async () => {
  let transactionCalled = false;
  const prisma = {
    event: { findUnique: async () => baseEvent },
    $transaction: async () => { transactionCalled = true; },
  };
  const service = new EventPublicationService(
    prisma,
    { requireMembership: async () => ({ role: 'VIEWER' }) },
    {}, termsStorage);

  await assert.rejects(
    () => service.transitionStatus('user_viewer', baseEvent.id, {
      targetStatus: 'HOMOLOGATION',
      publicationRevision: 3,
    }),
    /Evento não encontrado/,
  );
  assert.equal(transactionCalled, false);
});


test('repetir a mesma intenção de homologação é idempotente e não duplica auditoria', async () => {
  const eventInHomologation = { ...baseEvent, status: 'HOMOLOGATION' };
  const harness = makeHarness({ role: 'MANAGER', event: eventInHomologation });

  const result = await harness.service.transitionStatus('user_manager', baseEvent.id, {
    targetStatus: 'HOMOLOGATION',
    publicationRevision: 3,
  });

  assert.equal(result.event.status, 'HOMOLOGATION');
  assert.equal(harness.transitionCalls, 0);
  assert.equal(harness.audits.length, 0);
});

test('repetir publicação exige a confirmação original e não grava nova transição', async () => {
  const publishedEvent = { ...baseEvent, status: 'PUBLISHED' };
  const harness = makeHarness({ event: publishedEvent });

  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'PUBLISHED',
      publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'PUBLICATION_CONFIRMATION_REQUIRED',
  );

  const result = await harness.service.transitionStatus('user_owner', baseEvent.id, {
    targetStatus: 'PUBLISHED',
    publicationRevision: 3,
    confirmation: 'PUBLICAR',
  });

  assert.equal(result.event.status, 'PUBLISHED');
  assert.equal(harness.transitionCalls, 0);
  assert.equal(harness.audits.length, 0);
});

test('evento pago exige responsável financeiro vigente antes de homologar', async () => {
  const event = { ...baseEvent, registrationMode: 'PAID' };
  const seller = { revision: 2 };
  const noTerms = makeHarness({ event: baseEvent, terms: null });
  await assert.rejects(
    () => noTerms.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.context?.pendingCodes?.includes('REGISTRATION_TERMS'),
  );
  assert.equal(noTerms.transitionCalls, 0);

  const incomplete = makeHarness({ event, seller });
  await assert.rejects(
    () => incomplete.service.transitionStatus('user_owner', event.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'FINANCIAL_RESPONSIBILITY_REQUIRED',
  );
  assert.equal(incomplete.transitionCalls, 0);

  const stale = makeHarness({
    event, seller,
    responsibility: { organizationId: event.organizationId, sellerLegalProfileRevision: 1 },
  });
  await assert.rejects(
    () => stale.service.transitionStatus('user_owner', event.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.code === 'FINANCIAL_RESPONSIBILITY_REQUIRED',
  );

  const ready = makeHarness({
    event, seller,
    responsibility: { organizationId: event.organizationId, sellerLegalProfileRevision: 2 },
  });
  const result = await ready.service.transitionStatus('user_owner', event.id, {
    targetStatus: 'HOMOLOGATION', publicationRevision: 3,
  });
  assert.equal(result.event.status, 'HOMOLOGATION');
});

// A-03. O portao dava o item LOCATION por satisfeito pelo formato ONLINE
// sozinho, e em HYBRID exigia apenas o local fisico. Nenhum dos dois era
// obrigado a ter onde o participante entra: evento online podia ser publicado
// sem link, sem plataforma, sem nada. O item ONLINE_ACCESS fecha isso.
test('evento online nao homologa sem acesso online configurado', async () => {
  const semAcesso = makeHarness({ capability: null });
  await assert.rejects(
    () => semAcesso.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.context?.pendingCodes?.includes('ONLINE_ACCESS'),
  );
  assert.equal(semAcesso.transitionCalls, 0);
});

test('capability desligada ou sem link valido nao conta como acesso online', async () => {
  const desligada = makeHarness({ capability: { status: 'DISABLED', config: { kind: 'LIVE', title: 'Sala', url: 'https://meet.example.com/x' } } });
  await assert.rejects(
    () => desligada.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.context?.pendingCodes?.includes('ONLINE_ACCESS'),
  );

  const semLink = makeHarness({ capability: { status: 'ACTIVE', config: {} } });
  await assert.rejects(
    () => semLink.service.transitionStatus('user_owner', baseEvent.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.context?.pendingCodes?.includes('ONLINE_ACCESS'),
  );
});

test('evento hibrido com local fisico ainda precisa do acesso online', async () => {
  const hibrido = { ...baseEvent, format: 'HYBRID', venue: 'Centro de Convencoes, Sao Paulo' };
  const harness = makeHarness({ event: hibrido, capability: null });
  await assert.rejects(
    () => harness.service.transitionStatus('user_owner', hibrido.id, {
      targetStatus: 'HOMOLOGATION', publicationRevision: 3,
    }),
    (error) => error?.response?.context?.pendingCodes?.includes('ONLINE_ACCESS'),
  );
  assert.equal(harness.transitionCalls, 0);
});

test('evento presencial nao ganha item de acesso online', async () => {
  const presencial = { ...baseEvent, format: 'IN_PERSON', venue: 'Centro de Convencoes, Sao Paulo' };
  const harness = makeHarness({ event: presencial, capability: null });
  const resultado = await harness.service.transitionStatus('user_owner', presencial.id, {
    targetStatus: 'HOMOLOGATION', publicationRevision: 3,
  });
  assert.equal(resultado.event.status, 'HOMOLOGATION');
});
