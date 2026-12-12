import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventCommunicationAudienceService } from '../dist/event-communication-audience.service.js';
import { hasCommunicationOptIn } from '../dist/event-communication-audience.policy.js';
import {
  communicationBatchPayloadHash, communicationOutboxKey, normalizeCommunicationBatch,
  sealCommunicationRecipient, openCommunicationRecipient,
} from '../dist/event-communication-batch.policy.js';

const batchId = randomUUID();
const draftId = randomUUID();
const input = () => ({ id: batchId, draftId, draftRevision: 1,
  filters: { audience: 'CONFIRMED_REGISTRATIONS', payment: 'ALL' } });

test('G6.8 só prepara lote com UUID, versão e filtro permitidos; nenhum campo externo de destinatário', () => {
  const normalized = normalizeCommunicationBatch(input());
  assert.equal(normalized.filters.page, 1);
  assert.equal(normalized.filters.audience, 'CONFIRMED_REGISTRATIONS');
  assert.equal(communicationBatchPayloadHash('org-a','event-a',normalized).length,64);
  assert.notEqual(communicationBatchPayloadHash('org-a','event-a',normalized),
    communicationBatchPayloadHash('org-b','event-a',normalized));
  for (const patch of [
    { id: 'not-id' }, { draftId: '../other' }, { draftRevision: -1 },
    { draftRevision: 1.5 },
    { filters: { page: 2 } }, { emails: ['outside@example.test'] },
    { organizationId: 'other' }, { send: true }, { body: 'unsafe' },
  ]) assert.throws(() => normalizeCommunicationBatch({ ...input(), ...patch }));
  // AUTORES ENTRAM NO LOTE, junto da conferência de consentimento que decide
  // QUEM entra. Este portão deixou de recusá-los por público; a recusa por
  // falta de base legal passou para a seleção, onde é auditável e diz o motivo.
  // Paginação continua recusada, inclusive para autores.
  for (const audience of ['CORRESPONDING_AUTHORS', 'ALL_SCIENTIFIC_AUTHORS']) {
    const autores = normalizeCommunicationBatch({ ...input(), filters: { audience } });
    assert.equal(autores.filters.audience, audience);
    assert.equal(autores.filters.page, 1);
    assert.throws(() => normalizeCommunicationBatch({ ...input(), filters: { audience, page: 2 } }));
  }
  assert.throws(() => normalizeCommunicationBatch({ ...input(), filters: { audience: 'OUTRO_PUBLICO' } }));
});

test('G6.8 criptografa destinatários com envelope autenticado, sem email em texto ou HMAC reversível', () => {
  const key = communicationOutboxKey(randomBytes(32).toString('base64'));
  const scope = { organizationId: 'org-a', eventId: 'event-a', batchId };
  const email = 'Pessoa.Exemplo@example.test';
  const first = sealCommunicationRecipient(email, scope, key);
  const second = sealCommunicationRecipient(email, scope, key);
  assert.equal(first.emailFingerprint, second.emailFingerprint, 'dedup estável no mesmo lote');
  assert.notEqual(first.emailEnvelope, second.emailEnvelope, 'cada mensagem deve usar nonce aleatório');
  assert.doesNotMatch(JSON.stringify(first), /Pessoa|Exemplo|@example.test/u);
  assert.equal(openCommunicationRecipient(first.emailEnvelope, scope, key), email.toLowerCase());
  assert.throws(() => openCommunicationRecipient(first.emailEnvelope,
    { ...scope, organizationId: 'org-b' }, key), 'vínculo por tenant é obrigatório');
  assert.throws(() => openCommunicationRecipient(first.emailEnvelope, scope, randomBytes(32)));
  assert.throws(() => communicationOutboxKey('not-a-real-key'));
});

test('G6.8 opt-in é estritamente boolean true: ausente, string e recusado nunca autorizam lote', () => {
  for (const input of [null,undefined,[],{}, {event_communications_consent:false},
    {event_communications_consent:'true'}, {event_communications_consent:1}]) {
    assert.equal(hasCommunicationOptIn(input),false);
  }
  assert.equal(hasCommunicationOptIn({ email:'one@example.test', event_communications_consent:true }), true);
});

test('G6.8 snapshot completo conserva prévia, mas lote só usa inscrições consentidas no evento', async () => {
  const rows = [
    { registrationData: { full_name:'Ana', email:'ana@example.test', event_communications_consent:true } },
    { registrationData: { full_name:'Sem aceite', email:'nao@example.test' } },
    { registrationData: { full_name:'Recusou', email:'recusou@example.test', event_communications_consent:false } },
    { registrationData: { full_name:'Duplicada', email:'ANA@example.test', event_communications_consent:true } },
  ];
  let reads=0;
  const consentimentos = [];
  const service = new EventCommunicationAudienceService({
    event: { findUnique:async()=>({id:'event-a',organizationId:'org-a'}) },
    eventRegistrationReservation: {findMany:async({where,select,take})=>{
      assert.deepEqual(where.AND.slice(0,2),[{eventId:'event-a',organizationId:'org-a'},{status:'CONFIRMED'}]);
      assert.deepEqual(select,{id:true,registrationData:true});assert.equal(take,5001);reads++;return rows.map((row,index)=>({id:`reservation-${index}`, ...row}));
    }},
    scientificSubmissionAuthor: {findMany:async({select,take})=>{
      // A seleção por consentimento precisa do TITULAR, não só do nome e do
      // e-mail: é ele que casa com o registro e é ele que o despacho trava.
      assert.deepEqual(select,{personId:true,nameSnapshot:true,person:{select:{name:true,email:true}}});
      assert.equal(take,5001);
      return [{personId:'pessoa-1', nameSnapshot:'Autora Um', person:{name:'Autora', email:'autora@example.test'}}];
    }},
    eventAuthorCommunicationConsent: {findMany:async({where})=>{
      assert.deepEqual(where,{eventId:'event-a',organizationId:'org-a',purpose:'EVENT_BULK_AUTHORS'});
      return consentimentos;
    }},
  }, {requireRole:async()=>{}});
  const audience = await service.snapshot('owner','event-a',{},true);
  assert.deepEqual(audience.contacts.map(x=>x.email), ['ana@example.test']);
  assert.equal(audience.excludedWithoutConsent,2);
  assert.deepEqual(audience.registrationIdsByEmail.get('ana@example.test'), ['reservation-0','reservation-3']);
  assert.equal(audience.registrationIdsByEmail.size,1);
  const preview = await service.preview('owner','event-a',{});
  assert.equal(preview.total,3, 'prévia ainda indica contatos encontrados antes do consentimento');
  assert.equal(preview.sendingAvailable,false);
  assert.equal(Object.hasOwn(preview,'registrationIdsByEmail'),false);
  assert.equal(reads,2);
  // A RECUSA CEGA VIROU CONFERÊNCIA. Antes, qualquer público de autor recebia
  // 400 e o lote nem nascia: o controle protegia por não existir. Agora a
  // decisão é por titular, auditável, e continua negando por omissão — sem
  // registro de consentimento o lote segue vazio, mas com o motivo contado.
  const semConsentimento = await service.snapshot('owner','event-a',{audience:'ALL_SCIENTIFIC_AUTHORS'},true);
  assert.deepEqual(semConsentimento.contacts, []);
  assert.equal(semConsentimento.excludedByReason.sem_registro, 1);
  assert.equal(semConsentimento.matchedAuthors, 1);
  assert.equal(semConsentimento.personIdsByEmail.size, 0);

  consentimentos.push({ organizationId:'org-a', eventId:'event-a', personId:'pessoa-1', purpose:'EVENT_BULK_AUTHORS',
    grantedAt:new Date('2026-11-01T00:00:00.000Z'), revokedAt:null, expiresAt:null, source:'OPERATOR' });
  const autorizado = await service.snapshot('owner','event-a',{audience:'ALL_SCIENTIFIC_AUTHORS'},true);
  assert.deepEqual(autorizado.contacts.map(x=>x.email), ['autora@example.test']);
  assert.deepEqual(autorizado.personIdsByEmail.get('autora@example.test'), ['pessoa-1']);
  assert.equal(Object.hasOwn(autorizado,'registrationIdsByEmail'), false,
    'autor não tem inscrição, e não se inventa uma para ele');

  consentimentos[0] = { ...consentimentos[0], revokedAt:new Date('2026-11-02T00:00:00.000Z') };
  const revogado = await service.snapshot('owner','event-a',{audience:'ALL_SCIENTIFIC_AUTHORS'},true);
  assert.deepEqual(revogado.contacts, []);
  assert.equal(revogado.excludedByReason.revogado, 1);

  consentimentos[0] = { ...consentimentos[0], revokedAt:null, source:null };
  const semProcedencia = await service.snapshot('owner','event-a',{audience:'ALL_SCIENTIFIC_AUTHORS'},true);
  assert.deepEqual(semProcedencia.contacts, []);
  assert.equal(semProcedencia.excludedByReason.procedencia_desconhecida, 1);

  assert.equal(reads,2,'o caminho de autores não toca em inscrições');
});


test('G6.8 accepts canonical UUIDv4/v7 while normalizing case for idempotency', () => {
  const lower = input();
  const upper = { ...lower, id: lower.id.toUpperCase(), draftId: lower.draftId.toUpperCase() };
  assert.deepEqual(normalizeCommunicationBatch(lower), normalizeCommunicationBatch(upper));
  const next = { ...lower, id: lower.id.replace(/^([0-9a-f]{8}-[0-9a-f]{4}-)4/u,'$17') };
  // Version 7 identifiers should remain valid if generated by a future client.
  assert.equal(normalizeCommunicationBatch(next).id, next.id);
});
