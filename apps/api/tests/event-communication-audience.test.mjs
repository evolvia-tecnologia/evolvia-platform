import assert from 'node:assert/strict';
import test from 'node:test';
import { communicationAudienceInput, uniqueCommunicationContacts } from '../dist/event-communication-audience.policy.js';
import { EventCommunicationAudienceService } from '../dist/event-communication-audience.service.js';
function harness(rows=[]) {
  const queries=[];let allowed=true, categoryCount=1;
  const scope={eventId:'evt-a',organizationId:'org-a'};
  const prisma={event:{findUnique:async()=>({id:'evt-a',organizationId:'org-a'})},eventRegistrationCategory:{count:async({where})=>{assert.equal(where.eventId,scope.eventId);assert.equal(where.organizationId,scope.organizationId);return categoryCount;},findMany:async({where})=>{assert.deepEqual(where,scope);return []; }},eventRegistrationReservation:{findMany:async(query)=>{queries.push(query);assert.deepEqual(query.where.AND[0],scope);assert.deepEqual(query.where.AND[1],{status:'CONFIRMED'});assert.deepEqual(query.select,{id:true,registrationData:true});return rows;}}};
  const service=new EventCommunicationAudienceService(prisma,{requireRole:async(_user,org,roles)=>{assert.equal(org,'org-a');assert.ok(!roles.includes('OPERATOR'));if(!allowed)throw Error('forbidden');}});
  return {service,queries,deny:()=>allowed=false,crossCategory:()=>categoryCount=0};
}
test('filtros têm defaults explícitos, categorias únicas e limites',()=>{
  assert.deepEqual(communicationAudienceInput({}),{audience:'CONFIRMED_REGISTRATIONS',submissionStatus:'ALL',categoryIds:[],payment:'ALL',page:1});
  assert.deepEqual(communicationAudienceInput({categoryIds:['a','a']}),{audience:'CONFIRMED_REGISTRATIONS',submissionStatus:'ALL',categoryIds:['a'],payment:'ALL',page:1});
  for(const raw of [null,[],{organizationId:'org-b'},{payment:'CONFIRMED'},{categoryIds:['../x']},{categoryIds:Array(51).fill('a')},{page:0},{page:101},{page:'1'}]) assert.throws(()=>communicationAudienceInput(raw));
});
test('normaliza e-mails, agrupa duplicatas e informa contatos inválidos sem expor ficha',()=>{
  const result=uniqueCommunicationContacts([{registrationData:{email:' ANA@EXAMPLE.TEST ',full_name:'Ana',cpf:'secret'}},{registrationData:{email:'ana@example.test',full_name:'Duplicata'}},{registrationData:{}},{registrationData:{email:'a\n@b.test'}},{registrationData:{email:'a\u0000@b.test'}},{registrationData:{email:'b@example.test',full_name:'<Beto>'}}]);
  assert.equal(result.contacts.length,2);assert.equal(result.duplicates,1);assert.equal(result.missingEmail,3);assert.equal(result.contacts[1].name,'Beto');assert.doesNotMatch(JSON.stringify(result),/cpf|secret|Duplicata/);
});
test('PAID admite checkout individual OU pedido agrupado pago, com preço próprio positivo e escopo em todas as relações', async () => {
  const h = harness();
  await h.service.preview('u', 'evt-a', { payment: 'PAID', categoryIds: ['cat-a'] });
  const paidCheckout = {
    eventId: 'evt-a', organizationId: 'org-a', status: 'PAID',
    paidAt: { not: null }, amountCents: { gt: 0 },
  };
  assert.deepEqual(h.queries[0].where.AND, [
    { eventId: 'evt-a', organizationId: 'org-a' },
    { status: 'CONFIRMED' },
    {
      finalPriceCents: { gt: 0 },
      OR: [
        { checkout: { is: paidCheckout } },
        { orderEntry: { is: {
          eventId: 'evt-a', organizationId: 'org-a', finalPriceCents: { gt: 0 },
          order: { is: {
            eventId: 'evt-a', organizationId: 'org-a',
            checkout: { is: paidCheckout },
          } },
        } } },
      ],
    },
    { categoryId: { in: ['cat-a'] } },
  ], 'G2.10: o pagamento agrupado não pode escapar do filtro, nem misturar eventos e organizações');
});
test('valor zero não é marcado como pagamento no checkout',async()=>{
  const h=harness();await h.service.preview('u','evt-a',{payment:'ZERO'});assert.deepEqual(h.queries[0].where.AND[2],{finalPriceCents:0});
});
test('categoria de outro evento recusa antes de consultar inscrições',async()=>{
  const h=harness();h.crossCategory();await assert.rejects(h.service.preview('u','evt-a',{categoryIds:['cat-b']}),/não pertence/);assert.equal(h.queries.length,0);
});
test('sem permissão não lista categorias ou destinatários',async()=>{
  const h=harness();h.deny();await assert.rejects(h.service.categories('u','evt-a'),/forbidden/);await assert.rejects(h.service.preview('u','evt-a',{}),/forbidden/);assert.equal(h.queries.length,0);
});
test('prévia pagina contatos únicos e reconcilia contagens sem enviar',async()=>{
  const rows=Array.from({length:55},(_,i)=>({registrationData:{email:`p${i}@example.test`,full_name:`Pessoa ${i}`}}));rows.push(rows[0],{registrationData:{}});const h=harness(rows);
  const result=await h.service.preview('u','evt-a',{page:2});assert.equal(result.items.length,5);assert.equal(result.total,55);assert.equal(result.matchedRegistrations,57);assert.equal(result.duplicates,1);assert.equal(result.missingEmail,1);assert.equal(result.sendingAvailable,false);assert.equal(h.queries[0].take,5001);
});
test('limite excedido falha de forma explícita sem lista truncada',async()=>{
  const h=harness(Array(5001).fill({registrationData:{email:'a@example.test'}}));await assert.rejects(h.service.preview('u','evt-a',{}),/Nenhuma lista parcial/);
});

test('autores correspondentes usam escopo em autoria, trabalho e pessoa, sem dados de cadastro',async()=>{
  const queries=[]; const scope={eventId:'evt-a',organizationId:'org-a'};
  const service=new EventCommunicationAudienceService({event:{findUnique:async()=>({id:'evt-a',organizationId:'org-a'})},scientificSubmissionAuthor:{findMany:async(q)=>{queries.push(q);return [{nameSnapshot:'Nome original',person:{name:'Atual',email:'AUTOR@example.test'}},{nameSnapshot:null,person:{name:'Repetido',email:'autor@example.test'}},{nameSnapshot:null,person:{name:'Sem email',email:null}}];}}},{requireRole:async()=>{}});
  const result=await service.preview('u','evt-a',{audience:'CORRESPONDING_AUTHORS',submissionStatus:'ACCEPTED'});
  assert.deepEqual(queries[0].where,{...scope,isCorresponding:true,submission:{is:{...scope,submittedAt:{not:null},status:'ACCEPTED'}},person:{is:{...scope,status:'ACTIVE'}}});
  assert.deepEqual(queries[0].select,{nameSnapshot:true,person:{select:{name:true,email:true}}});assert.equal(queries[0].take,5001);
  assert.deepEqual(result.items,[{name:'Nome original',email:'autor@example.test'}]);assert.equal(result.matchedAuthors,3);assert.equal(result.duplicates,1);assert.equal(result.missingEmail,1);assert.equal(result.matchedRegistrations,0);assert.equal(result.sendingAvailable,false);
  await service.preview('u','evt-a',{audience:'CORRESPONDING_AUTHORS'});assert.ok(!queries[1].where.submission.is.status.in.includes('DRAFT'));assert.ok(!queries[1].where.submission.is.status.in.includes('INCOMPLETE'));
});
test('públicos científicos recusam filtros incompatíveis, rascunhos e parâmetros de escopo',()=>{
  for(const raw of [{audience:'ALL'},{audience:'CORRESPONDING_AUTHORS',payment:'PAID'},{audience:'CORRESPONDING_AUTHORS',categoryIds:['cat-a']},{audience:'CORRESPONDING_AUTHORS',submissionStatus:'DRAFT'},{audience:'CORRESPONDING_AUTHORS',submissionStatus:['ACCEPTED']},{submissionStatus:'ACCEPTED'},{audience:'CORRESPONDING_AUTHORS',organizationId:'org-b'}])assert.throws(()=>communicationAudienceInput(raw));
});
test('científico bloqueia ACL antes da leitura, recusa truncamento e pagina após deduplicação',async()=>{
  let reads=0,allowed=false,overflow=false;const rows=Array.from({length:55},(_,i)=>({nameSnapshot:null,person:{name:`Autor ${i}`,email:`a${i}@example.test`}}));rows.push(rows[0]);
  const service=new EventCommunicationAudienceService({event:{findUnique:async()=>({id:'evt-a',organizationId:'org-a'})},scientificSubmissionAuthor:{findMany:async()=>{reads++;return overflow?Array(5001).fill(rows[0]):rows;}}},{requireRole:async()=>{if(!allowed)throw Error('forbidden');}});
  await assert.rejects(service.preview('u','evt-a',{audience:'CORRESPONDING_AUTHORS'}),/forbidden/);assert.equal(reads,0);allowed=true;
  const result=await service.preview('u','evt-a',{audience:'CORRESPONDING_AUTHORS',page:2});assert.equal(result.items.length,5);assert.equal(result.total,55);assert.equal(result.duplicates,1);
  overflow=true;await assert.rejects(service.preview('u','evt-a',{audience:'CORRESPONDING_AUTHORS'}),/Nenhuma lista parcial/);
});

test('autores e coautores incluem autoria não correspondente, sem filtro de inscrição e com DTO mínimo',async()=>{
  let query;
  const scope={eventId:'evt-a',organizationId:'org-a'};
  const service=new EventCommunicationAudienceService({event:{findUnique:async()=>({id:'evt-a',organizationId:'org-a'})},scientificSubmissionAuthor:{findMany:async(q)=>{query=q;return [{nameSnapshot:'Coautora',person:{name:'Atual',email:'CO@example.test'}},{nameSnapshot:'Duplicada',person:{name:'Atual',email:'co@example.test'}},{nameSnapshot:'Sem contato',person:{name:'Atual',email:null}}];}}},{requireRole:async()=>{}});
  const result=await service.preview('u','evt-a',{audience:'ALL_SCIENTIFIC_AUTHORS',submissionStatus:'ACCEPTED'});
  assert.deepEqual(query.where,{...scope,submission:{is:{...scope,submittedAt:{not:null},status:'ACCEPTED'}},person:{is:{...scope,status:'ACTIVE'}}});
  assert.deepEqual(query.select,{nameSnapshot:true,person:{select:{name:true,email:true}}});
  assert.deepEqual(result.items,[{name:'Coautora',email:'co@example.test'}]);
  assert.equal(result.audience,'ALL_SCIENTIFIC_AUTHORS');assert.equal(result.matchedAuthors,3);assert.equal(result.matchedRegistrations,0);assert.equal(result.missingEmail,1);assert.equal(result.duplicates,1);assert.equal(result.sendingAvailable,false);
  for(const raw of [{payment:'ZERO'},{categoryIds:['cat-a']},{submissionStatus:'DRAFT'},{eventId:'evt-b'}])assert.throws(()=>communicationAudienceInput({audience:'ALL_SCIENTIFIC_AUTHORS',...raw}));
});

test('todos autores preservam ACL, teto explícito e paginação após deduplicar',async()=>{
  let allowed=false,overflow=false,reads=0;
  const rows=Array.from({length:55},(_,i)=>({nameSnapshot:null,person:{name:`Coautor ${i}`,email:`co${i}@example.test`}}));rows.push(rows[0]);
  const service=new EventCommunicationAudienceService({event:{findUnique:async()=>({id:'evt-a',organizationId:'org-a'})},scientificSubmissionAuthor:{findMany:async()=>{reads++;return overflow?Array(5001).fill(rows[0]):rows;}}},{requireRole:async()=>{if(!allowed)throw Error('forbidden');}});
  await assert.rejects(service.preview('u','evt-a',{audience:'ALL_SCIENTIFIC_AUTHORS'}),/forbidden/);assert.equal(reads,0);allowed=true;
  const result=await service.preview('u','evt-a',{audience:'ALL_SCIENTIFIC_AUTHORS',page:2});assert.equal(result.items.length,5);assert.equal(result.total,55);assert.equal(result.duplicates,1);
  overflow=true;await assert.rejects(service.preview('u','evt-a',{audience:'ALL_SCIENTIFIC_AUTHORS'}),/Nenhuma lista parcial/);
});

test('OR combina somente categoria e pagamento, dentro do escopo e das inscrições confirmadas', async () => {
  const h = harness();
  await h.service.preview('u', 'evt-a', { filterMode: 'OR', categoryIds: ['cat-a'], payment: 'ZERO' });
  assert.deepEqual(h.queries[0].where.AND, [
    { eventId: 'evt-a', organizationId: 'org-a' }, { status: 'CONFIRMED' },
    { OR: [{ finalPriceCents: 0 }, { categoryId: { in: ['cat-a'] } }] },
  ]);
  await h.service.preview('u', 'evt-a', { filterMode: 'OR', categoryIds: ['cat-a'] });
  assert.deepEqual(h.queries[1].where.AND.slice(2), [{ categoryId: { in: ['cat-a'] } }]);
  h.crossCategory();
  await assert.rejects(h.service.preview('u', 'evt-a', { filterMode: 'OR', categoryIds: ['other'], payment: 'ZERO' }), /não pertence/);
  assert.throws(() => communicationAudienceInput({ filterMode: 'XOR' }));
  assert.throws(() => communicationAudienceInput({ audience: 'ALL_SCIENTIFIC_AUTHORS', filterMode: 'OR' }));
});

test('OR de categoria/pagamento conserva escopo, não transforma inscrição gratuita do pedido pago em PAID', async () => {
  const h = harness();
  await h.service.preview('u', 'evt-a', { payment: 'PAID', categoryIds: ['cat-a'], filterMode: 'OR' });
  const query = h.queries[0].where;
  assert.deepEqual(query.AND[0], { eventId: 'evt-a', organizationId: 'org-a' });
  assert.deepEqual(query.AND[1], { status: 'CONFIRMED' });
  const combined = query.AND[2].OR;
  assert.equal(combined.length, 2, 'filtro externo combina pagamento E categoria por OU');
  assert.deepEqual(combined[0].finalPriceCents, { gt: 0 }, 'item ZERO deve ficar fora de PAID');
  assert.deepEqual(combined[0].OR[1].orderEntry.is.finalPriceCents, { gt: 0 },
    'o item do pedido também precisa ter preço positivo');
  assert.deepEqual(combined[0].OR[1].orderEntry.is.order.is.checkout.is, {
    eventId: 'evt-a', organizationId: 'org-a', status: 'PAID',
    paidAt: { not: null }, amountCents: { gt: 0 },
  });
  assert.deepEqual(combined[1], { categoryId: { in: ['cat-a'] } });
  assert.equal(query.OR, undefined, 'nenhum OU pode ser criado fora do escopo e do status');
  const result = await h.service.preview('u', 'evt-a', { payment: 'PAID' });
  assert.equal(result.sendingAvailable, false, 'prévia nunca deve enviar comunicação');
  assert.equal(h.queries[1].where.AND.length, 3);
});

test('item ZERO no pedido continua no filtro gratuito, sem depender de checkout', async () => {
  const h = harness();
  await h.service.preview('u', 'evt-a', { payment: 'ZERO', filterMode: 'OR' });
  assert.deepEqual(h.queries[0].where.AND, [
    { eventId: 'evt-a', organizationId: 'org-a' },
    { status: 'CONFIRMED' }, { finalPriceCents: 0 },
  ]);
  assert.equal(h.queries[0].where.OR, undefined);
});

test('aviso por protocolo fica no evento e a prévia não divulga contatos', async () => {
  const h = harness([{ id: 'r1', registrationData: { full_name: 'Pessoa', email: 'pessoa@example.com' } }]);
  const protocol = 'EVO-1234567890ABCDEF';
  const preview = await h.service.preview('u', 'evt-a', { registrationProtocol: protocol });
  assert.ok(h.queries[0].where.AND.some(clause => clause.protocol === protocol));
  assert.ok(h.queries[0].where.AND.some(clause => clause.eventId === 'evt-a' && clause.organizationId === 'org-a'));
  assert.equal(preview.total, 1);
  assert.equal(preview.redacted, true);
  assert.deepEqual(preview.items, []);
  assert.equal(JSON.stringify(preview).includes(protocol), false);
  assert.throws(() => communicationAudienceInput({ registrationPresence: 'PRESENT', presenceDay: '2026-02-31' }));
  assert.throws(() => communicationAudienceInput({ audience: 'ALL_SCIENTIFIC_AUTHORS', registrationProtocol: protocol }));
});

test('ausência usa a data congelada e exclui presenças válidas do próprio evento', async () => {
  const h = harness();
  await h.service.preview('u', 'evt-a', { registrationPresence: 'ABSENT', presenceDay: '2026-12-11',
    registrationScientificResult: 'ACCEPTED', categoryIds: ['cat-a'], payment: 'ZERO', filterMode: 'OR' });
  const where = h.queries[0].where.AND;
  assert.deepEqual(where[2], { OR: [{ finalPriceCents: 0 }, { categoryId: { in: ['cat-a'] } }] });
  assert.deepEqual(where[3], { authorSubmissions: { some: { eventId: 'evt-a', organizationId: 'org-a', status: 'ACCEPTED' } } });
  assert.deepEqual(where[4], { dayPresences: { none: { eventId: 'evt-a', organizationId: 'org-a',
    day: new Date('2026-12-11T00:00:00.000Z'), reversedAt: null } } });
});

test('aviso mantém opt-in explícito e limite de 40 inscrições na preparação', async () => {
  const registrationProtocol = 'EVO-1234567890ABCDEF';
  const h = harness([{ id: 'r1', registrationData: { email: 'x@example.com', event_communications_consent: false } }]);
  assert.deepEqual((await h.service.snapshot('u', 'evt-a', { registrationProtocol }, true)).contacts, []);
  const many = harness(Array.from({ length: 41 }, (_, index) => ({ id: String(index), registrationData: {} })));
  await assert.rejects(many.service.snapshot('u', 'evt-a', { registrationScientificResult: 'ACCEPTED' }, true), /40 inscrições/u);
});
