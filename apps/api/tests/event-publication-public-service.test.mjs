import assert from 'node:assert/strict';
import test from 'node:test';
import { EventPublicationPublicService } from '../dist/event-publication/event-publication-public.service.js';
import { estadosQuePermitem } from '../dist/platform-moderation-enforcement.js';

/**
 * `moderados` são os ids que a moderação tirou da listagem pública.
 *
 * O padrão é lista vazia, e isso não é descuido: o serviço só acrescenta
 * `id: { notIn: ... }` ao `where` quando há algum oculto, então os casos que
 * afirmam o `where` inteiro continuam valendo sem ajuste. Há caso próprio
 * prendendo essa ausência.
 *
 * `platformEventModeration` precisa existir aqui porque
 * `eventosForaDaListagem()` o consulta em `discover` e em `listForSitemap`.
 * Sem ele a chamada é `undefined` e o TypeError derruba todos os casos deste
 * arquivo — foi exatamente o que aconteceu quando a fiação entrou.
 */
function createPrisma({ total = 0, events = [], moderados = [], moderacaoDoEvento = null } = {}) {
  const calls = { count: [], findMany: [], moderacao: [], moderacaoUnica: [] };
  const prisma = {
    event: {
      count: async (args) => {
        calls.count.push(args);
        return total;
      },
      findMany: async (args) => {
        calls.findMany.push(args);
        return events;
      },
    },
    platformEventModeration: {
      findMany: async (args) => {
        calls.moderacao.push(args);
        // A forma que o serviço consome: ele faz `select: { eventId: true }` e
        // mapeia `linha.eventId`.
        return moderados.map((eventId) => ({ eventId }));
      },
      // Nenhum caso deste arquivo chama `findBySlug`, mas é a outra consulta de
      // moderação do serviço. Deixá-la fora reservaria o mesmo TypeError
      // enigmático para quem escrever o próximo teste.
      findUnique: async (args) => {
        calls.moderacaoUnica.push(args);
        return moderacaoDoEvento;
      },
    },
    $transaction: async (operations) => Promise.all(operations),
  };

  return { prisma, calls };
}

test('descoberta pública consulta exclusivamente eventos PUBLISHED e minimiza o resultado', async () => {
  const { prisma, calls } = createPrisma({
    total: 1,
    events: [{
      name: 'Congresso Evolvia',
      slug: 'congresso-evolvia',
      eventType: 'Congresso ou evento científico',
      profileCode: 'SCIENTIFIC_EVENT',
      format: 'HYBRID',
      startDate: new Date('2026-10-10T12:00:00.000Z'),
      endDate: new Date('2026-10-12T21:00:00.000Z'),
      timeZone: 'America/Sao_Paulo',
      venue: 'Centro de Convenções',
      estimatedAudience: 1200,
      eventPublication: { shortDescription: 'Descrição pública' },
    }],
  });
  const service = new EventPublicationPublicService(prisma);

  const result = await service.discover({
    query: '  Congresso  ',
    format: 'HYBRID',
    profileCode: 'SCIENTIFIC_EVENT',
    from: '2026-10-01',
    page: Number.NaN,
    pageSize: 999,
  });

  assert.equal(calls.count.length, 1);
  assert.equal(calls.findMany.length, 1);
  assert.equal(calls.count[0].where.status, 'PUBLISHED');
  assert.equal(calls.count[0].where.format, 'HYBRID');
  assert.equal(calls.count[0].where.profileCode, 'SCIENTIFIC_EVENT');
  assert.deepEqual(calls.count[0].where.AND[0], {
    OR: [
      { endDate: { gte: new Date('2026-10-01T00:00:00.000Z') } },
      { endDate: null },
    ],
  });
  assert.deepEqual(calls.count[0].where.AND[1].OR.slice(0, 3), [
    { name: { contains: 'Congresso', mode: 'insensitive' } },
    { venue: { contains: 'Congresso', mode: 'insensitive' } },
    { eventType: { contains: 'Congresso', mode: 'insensitive' } },
  ]);
  assert.equal(calls.count[0].where.catalogListed, true);
  assert.equal(calls.count[0].where.OR, undefined);
  assert.equal(calls.findMany[0].skip, 0);
  assert.equal(calls.findMany[0].take, 24);
  assert.deepEqual(calls.findMany[0].orderBy, [{ startDate: 'asc' }, { createdAt: 'desc' }]);
  assert.deepEqual(calls.findMany[0].select, {
    name: true,
    slug: true,
    eventType: true,
    profileCode: true,
    format: true,
    startDate: true,
    endDate: true,
    timeZone: true,
    venue: true,
    estimatedAudience: true,
    eventPublication: { select: { shortDescription: true, coverAssetId: true, logoAssetId: true } },
  });
  assert.deepEqual(result, {
    items: [{
      name: 'Congresso Evolvia',
      slug: 'congresso-evolvia',
      eventType: 'Congresso ou evento científico',
      profileCode: 'SCIENTIFIC_EVENT',
      format: 'HYBRID',
      startDate: new Date('2026-10-10T12:00:00.000Z'),
      endDate: new Date('2026-10-12T21:00:00.000Z'),
      timeZone: 'America/Sao_Paulo',
      venue: 'Centro de Convenções',
      estimatedAudience: 1200,
      shortDescription: 'Descrição pública',
      cardMedia: null,
    }],
    page: 1,
    pageSize: 24,
    total: 1,
    totalPages: 1,
  });
});

test('descoberta pública pagina de forma determinística e não aplica filtros ausentes', async () => {
  const { prisma, calls } = createPrisma({ total: 26, events: [] });
  const service = new EventPublicationPublicService(prisma);

  const result = await service.discover({ page: 3, pageSize: 10 });

  assert.deepEqual(calls.count[0].where, {
    status: 'PUBLISHED',
    catalogListed: true,
  });
  assert.equal(calls.findMany[0].skip, 20);
  assert.equal(calls.findMany[0].take, 10);
  assert.deepEqual(calls.findMany[0].orderBy, [{ startDate: 'desc' }, { createdAt: 'desc' }]);
  assert.equal(result.page, 3);
  assert.equal(result.pageSize, 10);
  assert.equal(result.total, 26);
  assert.equal(result.totalPages, 3);
});

test('descoberta histórica usa término como corte e mostra os realizados mais recentes primeiro', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ until: '2026-10-01' });

  assert.deepEqual(calls.count[0].where, {
    status: 'PUBLISHED',
    catalogListed: true,
    AND: [{ endDate: { lt: new Date('2026-10-01T00:00:00.000Z') } }],
  });
  assert.deepEqual(calls.findMany[0].orderBy, [{ startDate: 'desc' }, { createdAt: 'desc' }]);
});

test('descoberta pública ignora data inválida em vez de fabricar intervalo', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ from: '2026-02-31', until: 'data-inválida' });

  assert.deepEqual(calls.count[0].where, {
    status: 'PUBLISHED',
    catalogListed: true,
  });
});

test('busca pública limita termos excessivos antes de chegar ao banco', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);
  const longQuery = `  ${'x'.repeat(180)}  `;

  await service.discover({ query: longQuery });

  assert.equal(calls.count[0].where.AND[0].OR[0].name.contains.length, 120);
  assert.equal(calls.count[0].where.AND[0].OR[1].venue.contains.length, 120);
});

test('descoberta mantém publicado sem data de término e ignora área ou região desconhecida', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ from: '2026-10-04', area: 'script', region: 'ZZ' });

  assert.deepEqual(calls.count[0].where.AND, [{
    OR: [
      { endDate: { gte: new Date('2026-10-04T00:00:00.000Z') } },
      { endDate: null },
    ],
  }]);
});

test('área de negócios usa a marcação e, sem ela, as palavras publicadas; a região usa o local', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ area: 'negocios', region: 'SP' });

  const [area, region] = calls.count[0].where.AND;
  assert.equal(area.OR.some((clause) => clause.subjectAreas?.has === 'negocios'), true);
  assert.equal(JSON.stringify(area).includes('CORPORATE_TRAINING'), false);
  const fallback = area.OR.find((clause) => clause.AND);
  assert.deepEqual(fallback.AND[0], { subjectAreas: { isEmpty: true } });
  assert.equal(fallback.AND[1].OR.some((clause) => clause.name?.contains === 'negócio'), true);
  assert.equal(region.OR.some((clause) => clause.venue?.contains === 'São Paulo'), true);
  assert.equal(JSON.stringify(region).includes('"Para"'), false);
});

test('região do Pará não absorve Paraíba nem Paraná', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ region: 'PA' });

  const region = calls.count[0].where.AND[0];
  assert.equal(region.AND[0].OR.some((clause) => clause.venue?.contains === 'Pará'), true);
  assert.deepEqual(region.AND[1], {
    NOT: {
      OR: [
        { venue: { contains: 'Paraíba', mode: 'insensitive' } },
        { venue: { contains: 'Paraná', mode: 'insensitive' } },
      ],
    },
  });
});

test('região de Mato Grosso não absorve Mato Grosso do Sul', async () => {
  const { prisma, calls } = createPrisma();
  const service = new EventPublicationPublicService(prisma);

  await service.discover({ region: 'MT' });

  const region = calls.count[0].where.AND[0];
  assert.equal(region.AND[0].OR.some((clause) => clause.venue?.contains === 'Mato Grosso'), true);
  assert.deepEqual(region.AND[1], { NOT: { venue: { contains: 'Mato Grosso do Sul', mode: 'insensitive' } } });
});

test('índice do sitemap usa a atualização pública mais recente sem expor metadados internos', async () => {
  const eventUpdatedAt = new Date('2026-08-15T03:40:00.000Z');
  const publicationUpdatedAt = new Date('2026-08-15T03:45:00.000Z');
  const sectionUpdatedAt = new Date('2026-08-15T03:50:00.000Z');
  const { prisma, calls } = createPrisma({
    events: [{
      slug: 'congresso-evolvia',
      updatedAt: eventUpdatedAt,
      eventPublication: { updatedAt: publicationUpdatedAt },
      eventPublicationSections: [{ updatedAt: sectionUpdatedAt }],
    }],
  });
  const service = new EventPublicationPublicService(prisma);

  const result = await service.listForSitemap();

  assert.equal(calls.findMany.length, 1);
  assert.deepEqual(calls.findMany[0], {
    where: {
      status: 'PUBLISHED',
      catalogListed: true,
    },
    select: {
      slug: true,
      updatedAt: true,
      eventPublication: { select: { updatedAt: true } },
      eventPublicationSections: {
        where: { enabled: true },
        select: { updatedAt: true },
      },
    },
    orderBy: { slug: 'asc' },
    take: 50_000,
  });
  assert.deepEqual(result, [{ slug: 'congresso-evolvia', updatedAt: sectionUpdatedAt }]);
  assert.deepEqual(Object.keys(result[0]).sort(), ['slug', 'updatedAt']);
});


test('cards usam capa, logo ou ausência explícita, sem expor IDs e sem leitura por evento', async () => {
  const { prisma, calls } = createPrisma({total:3,events:[
    {slug:'evento / capa',name:'Capa',eventPublication:{coverAssetId:'private-cover-id',logoAssetId:'private-logo-id'}},
    {slug:'logo',name:'Logo',eventPublication:{logoAssetId:'private-logo-id'}},
    {slug:'sem',name:'Sem mídia',eventPublication:null},
  ]});
  const result=await new EventPublicationPublicService(prisma).discover({});
  assert.deepEqual(result.items.map(item=>item.cardMedia),[
    {url:'/api/public/events/evento%20%2F%20capa/media/COVER',usage:'COVER'},
    {url:'/api/public/events/logo/media/LOGO',usage:'LOGO'},null,
  ]);
  assert.equal(calls.findMany.length,1);
  assert.equal(calls.findMany[0].where.status,'PUBLISHED');
  assert.doesNotMatch(JSON.stringify(result),/private-cover-id|private-logo-id|storageKey|organizationId/);
});

// ---------------------------------------------------------------------------
// O bloqueio da moderação na vitrine pública.
//
// Os quatro casos abaixo existem porque a correção FÁCIL das 11 falhas acima
// era devolver sempre lista vazia na consulta de moderação. Isso deixaria tudo
// verde e não exerceria o corte uma única vez — silenciar o erro e chamar de
// conserto. Cada um destes reprova se `eventosForaDaListagem()` ou o `notIn`
// desaparecerem.
// ---------------------------------------------------------------------------

test('a listagem pergunta à moderação pelos estados que NÃO podem aparecer', async () => {
  const { prisma, calls } = createPrisma();

  await new EventPublicationPublicService(prisma).discover({});

  assert.equal(calls.moderacao.length, 1,
    'a listagem não consultou a moderação: o corte não existe, e os outros casos deste bloco não provariam nada');
  assert.deepEqual(calls.moderacao[0], {
    where: { NOT: { state: { in: estadosQuePermitem('listagem_publica') } } },
    select: { eventId: true },
  });

  // A formulação NEGATIVA é o que faz o corte falhar FECHADO: um estado novo na
  // política some da vitrine até alguém decidir que ele pode aparecer, em vez de
  // aparecer até alguém lembrar de escondê-lo. A lista de permitidos vem da
  // mesma `permite()` que o resto da aplicação usa — comparo contra a função, e
  // não contra uma cópia do catálogo, porque duas definições do mesmo efeito é
  // como elas divergem.
  //
  // O número abaixo é afirmado de propósito: SUSPENSO continua listado, e isso é
  // desenho. Evento suspenso permanece na vitrine e a página responde a
  // indisponibilidade, porque desaparecer sem explicação é pior para quem já
  // comprou inscrição. Só REMOVIDO sai.
  assert.deepEqual(estadosQuePermitem('listagem_publica'), ['ATIVO', 'SUSPENSO'],
    'os estados que podem aparecer na vitrine mudaram: reveja o efeito para quem já se inscreveu antes de ajustar este caso');
});

test('evento fora da listagem é cortado, e a CONTAGEM usa o mesmo recorte', async () => {
  const ocultos = ['evt-removido-1', 'evt-removido-2'];
  const { prisma, calls } = createPrisma({ total: 0, moderados: ocultos });

  await new EventPublicationPublicService(prisma).discover({ query: 'congresso' });

  assert.deepEqual(calls.count[0].where.id, { notIn: ocultos },
    'a contagem não cortou os eventos fora da listagem');
  assert.deepEqual(calls.findMany[0].where.id, { notIn: ocultos },
    'a página não cortou os eventos fora da listagem');
  // O serviço lê os ocultos ANTES de montar o `where` justamente para isto:
  // total e conteúdo divergirem é pior que qualquer dos dois estar velho.
  assert.deepEqual(calls.count[0].where, calls.findMany[0].where,
    'contagem e página usaram recortes diferentes');
  // E o corte não atropela o resto do filtro.
  assert.equal(calls.count[0].where.status, 'PUBLISHED');
  assert.ok(calls.count[0].where.AND, 'o filtro de texto desapareceu junto com o corte');
});

test('sem evento moderado o recorte não entra no where, e é por isso que os casos acima valem', async () => {
  const { prisma, calls } = createPrisma({ moderados: [] });

  await new EventPublicationPublicService(prisma).discover({});

  // A ausência é deliberada, e prendê-la protege os onze casos anteriores, que
  // afirmam o `where` inteiro. Montar `notIn: []` sempre os quebraria todos.
  assert.equal(calls.count[0].where.id, undefined,
    'um recorte vazio entrou no where: os casos que afirmam o where inteiro quebram com isso');
  // `catalogListed: true` vem de `visibleInPublicCatalog`, da develop, e é
  // preservado de propósito: são duas regras diferentes sobre a mesma vitrine.
  assert.deepEqual(calls.count[0].where, { status: 'PUBLISHED', catalogListed: true });
  assert.equal(calls.moderacao.length, 1, 'a consulta de moderação tem de acontecer mesmo sem resultado');
});

test('o sitemap também corta: evento removido não volta pelos buscadores', async () => {
  const atualizado = new Date('2026-08-15T00:00:00.000Z');
  const { prisma, calls } = createPrisma({
    events: [{ slug: 'visivel', updatedAt: atualizado, eventPublication: null, eventPublicationSections: [] }],
    moderados: ['evt-removido-1'],
  });

  const result = await new EventPublicationPublicService(prisma).listForSitemap();

  assert.equal(calls.moderacao.length, 1, 'o sitemap não consultou a moderação');
  assert.deepEqual(calls.findMany[0].where, {
    status: 'PUBLISHED',
    catalogListed: true,
    id: { notIn: ['evt-removido-1'] },
  }, 'o sitemap entregaria aos buscadores um evento que a vitrine esconde');
  assert.deepEqual(result, [{ slug: 'visivel', updatedAt: atualizado }]);
});
