import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const require = createRequire(import.meta.url);
class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
const eventPayload = (profileCode = 'CORPORATE_TRAINING', eventType = 'Congresso') => ({
  event: { id: 'evento-qa', name: 'Evento QA', status: 'PUBLISHED', profileCode, format: 'IN_PERSON', organization: { name: 'Organização QA' } },
  session: { completionPercent: 100, status: 'COMPLETED' },
  answers: { eventType, capabilities: [] },
});
const text = (node) => node.children.map((child) => typeof child === 'string' ? child : text(child)).join('');
const datesHref = '/eventos/evento-qa/configuracao?review=foundation&step=identity';
const locationHref = '/eventos/evento-qa/configuracao?review=foundation&step=location';
const formatHref = '/eventos/evento-qa/configuracao?review=foundation&step=format';
const profiles = [
  ['CORPORATE_TRAINING', 'Convenção', /inscrições, o local nem o credenciamento/],
  ['SCIENTIFIC_EVENT', 'Congresso', /janelas de submissão, avaliação nem a programação/],
  ['FAIR_EXHIBITION', 'Feira', /prazos de expositores, CAEX nem credenciais/],
  ['ENTERTAINMENT', 'Show ou entretenimento', /períodos de ingressos, categorias nem lotes/],
  ['SOCIAL_COMMUNITY', 'Corrida', /modalidades, inscrições, kits nem camisetas/],
];

function loadComponents(api, pathname = '/eventos/evento-qa/painel') {
  const cache = new Map();
  const router = { replace() {} };
  function load(path) {
    if (cache.has(path)) return cache.get(path).exports;
    const module = { exports: {} }; cache.set(path, module);
    const result = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
    new Function('require', 'module', 'exports', result.outputText)((name) => {
      if (name.endsWith('.css')) return { __esModule: true, default: {} };
      if (name === 'next/link') return ({ children, ...props }) => React.createElement('a', props, children);
      if (name === 'next/navigation') return {
        useRouter: () => router,
        usePathname: () => pathname,
        useSearchParams: () => ({ toString: () => '', get: () => null }),
      };
      if (name === '../lib/api') return { api, ApiError, getToken: () => 'qa-session' };
      if (['./accessibility-panel', './event-subject-areas', './publication-editor', './integrations-hub', './eva-screen-support'].includes(name)) return () => null;
      if (name.startsWith('.')) {
        const base = resolve(dirname(path), name);
        for (const ext of ['.tsx', '.ts', '']) {
          try {
            readFileSync(base + ext);
            return load(base + ext);
          } catch (error) {
            if (error && error.code === 'ENOENT') continue;
            throw error;
          }
        }
        throw new Error(`Módulo relativo não encontrado: ${name}`);
      }
      return require(name);
    }, module, module.exports);
    return module.exports;
  }
  const directory = fileURLToPath(new URL('../components/', import.meta.url));
  return {
    Workspace: load(resolve(directory, 'event-workspace.tsx')).default,
    Dashboard: load(resolve(directory, 'event-admin-dashboard.tsx')).default,
  };
}

async function withTree(api, mobile, render, run, pathname) {
  const previousWindow = globalThis.window;
  globalThis.window = {
    matchMedia: () => ({ matches: mobile, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  let tree;
  try {
    const components = loadComponents(api, pathname);
    await act(async () => { tree = create(render(components)); });
    await run(tree, components);
  } finally {
    if (tree) await act(async () => tree.unmount());
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

test('Gestão operacional concentra visão geral, configurações e equipe no menu', async () => {
  for (const [profile, eventType] of profiles) {
    await withTree(async (path) => {
      assert.equal(path, '/events/evento-qa/operators/me/capabilities');
      return { papel: 'OWNER', escopado: false, acoes: [] };
    }, false,
      ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload(profile, eventType) }, 'Conteúdo'),
      async (tree) => {
        const nav = tree.root.findByProps({ 'aria-label': 'Navegação do evento' });
        const links = nav.findAllByType('a');
        assert.ok(links.some((link) => link.props.href === datesHref), profile);
        assert.ok(links.some((link) => link.props.href === locationHref), profile);
        assert.match(text(nav), /Gestão operacional/);
        assert.equal(links[0].props.href, '/eventos/evento-qa/painel');
        assert.match(text(links[0]), /Visão geral/);
        assert.ok(links.some((link) => link.props.href === '/eventos/evento-qa/painel/permissoes'));
        assert.match(text(nav), /Equipe e permissões/);
        assert.equal(links.filter((link) => link.props['aria-current'] === 'page').length, 1);
      });
  }
});

test('menu móvel fecha após escolher Usuários e permissões e links ocultos saem da ordem de tabulação', async () => {
  await withTree(async (path) => {
    assert.equal(path, '/events/evento-qa/operators/me/capabilities');
    return { papel: 'OWNER', escopado: false, acoes: [] };
  }, true,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload() }, 'Conteúdo'),
    async (tree) => {
      const toggle = () => tree.root.findByProps({ 'aria-controls': 'event-admin-navigation' });
      const permissions = () => tree.root.findByProps({ 'aria-label': 'Navegação do evento' }).findAllByType('a').find((link) => link.props.href === '/eventos/evento-qa/painel/permissoes');
      assert.equal(toggle().props['aria-expanded'], false);
      assert.equal(permissions().props.tabIndex, -1);
      await act(async () => { toggle().props.onClick(); });
      assert.equal(toggle().props['aria-expanded'], true);
      assert.equal(permissions().props.tabIndex, undefined);
      await act(async () => { permissions().props.onClick(); });
      assert.equal(toggle().props['aria-expanded'], false);
      assert.equal(permissions().props.tabIndex, -1);
    });
});

test('visão geral carregada mostra prorrogação, local, imagens e lotes sem gravar nem publicar', async () => {
  for (const [profile, eventType, impact] of profiles) {
    const calls = [];
    await withTree(async (path, options) => {
      calls.push({ path, method: options?.method });
      if (path === '/events/evento-qa/operators/me/capabilities') return { papel: 'OWNER', escopado: false, acoes: [] };
      return eventPayload(profile, eventType);
    }, false,
      ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
      async (tree) => {
        const dates = tree.root.findByProps({ 'aria-labelledby': 'event-dates-title' });
        const location = tree.root.findByProps({ 'aria-labelledby': 'event-location-format-title' });
        assert.equal(text(dates.findByType('h2')), 'Datas e prazos');
        assert.equal(text(location.findByType('h2')), 'Local, endereço e formato');
        assert.match(text(dates), /Data de início não definida/);
        assert.match(text(dates), /Fuso não confirmado/);
        assert.match(text(location), /Local não definido/);
        assert.match(text(dates), impact);
        assert.deepEqual(dates.findAllByType('a').map((link) => [text(link), link.props.href]), [
          ['Alterar datas / Prorrogar evento', datesHref],
          ['Página e imagens', '/eventos/evento-qa/painel/divulgacao'],
          ['Categorias e lotes', '/eventos/evento-qa/painel/inscricoes/categorias-lotes'],
        ]);
        assert.deepEqual(location.findAllByType('a').map((link) => [text(link), link.props.href]), [
          ['Local e endereço', locationHref],
          ['Formato do evento', formatHref],
        ]);
        assert.equal(tree.root.findAllByType('h3').some((heading) => text(heading) === 'Informações do evento'), false);
        const headings = tree.root.findAllByType('h2').map((heading) => text(heading));
        assert.equal(headings.includes('Responsável financeiro'), false);
        assert.equal(headings.includes('Certificados'), false);
        const hrefs = tree.root.findAllByType('a').map((link) => link.props.href);
        assert.equal(hrefs.some((href) => String(href).endsWith('/painel/financeiro')), false);
        assert.equal(
          hrefs.some((href) => String(href).endsWith('/painel/show')),
          profile === 'ENTERTAINMENT',
          profile,
        );
        assert.deepEqual(calls, [
          { path: '/event-wizard/evento-qa', method: undefined },
          { path: '/events/evento-qa/operators/me/capabilities', method: undefined },
        ]);
      });
  }
});

test('visão geral mostra a data já salva e a pendência sem nova gravação', async () => {
  const saved = eventPayload('SOCIAL_COMMUNITY', 'Corrida');
  saved.answers = {
    ...saved.answers,
    startDate: '2026-11-09T15:00:00.000Z',
    endDate: '2026-11-10T15:00:00.000Z',
    timeZone: 'America/Sao_Paulo',
    datesPending: false,
    venue: 'Centro de Convenções',
    venuePending: false,
  };
  const pending = eventPayload('FAIR_EXHIBITION', 'Feira');
  pending.answers = { ...pending.answers, datesPending: true, venuePending: true, timeZone: 'America/Sao_Paulo' };
  for (const [payload, expected] of [[saved, /novembro de 2026/iu], [pending, /A definir/]]) {
    const calls = [];
    await withTree(async (path, options) => {
      calls.push({ path, method: options?.method });
      if (path === '/events/evento-qa/operators/me/capabilities') return { papel: 'OWNER', escopado: false, acoes: [] };
      return payload;
    }, false,
      ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
      async (tree) => {
        const dates = tree.root.findByProps({ 'aria-labelledby': 'event-dates-title' });
        const location = tree.root.findByProps({ 'aria-labelledby': 'event-location-format-title' });
        assert.match(text(dates), expected);
        if (payload === saved) {
          assert.match(text(location), /Centro de Convenções/);
          assert.match(text(dates), /Brasília/);
          assert.match(text(dates), /kits nem camisetas/);
        } else {
          assert.match(text(dates), /CAEX/);
        }
        assert.deepEqual(calls, [
          { path: '/event-wizard/evento-qa', method: undefined },
          { path: '/events/evento-qa/operators/me/capabilities', method: undefined },
        ]);
      });
  }
});

test('visão geral com show e recursos ativos mostra atalhos condicionais', async () => {
  await withTree(async (path) => {
    if (path === '/events/evento-qa/operators/me/capabilities') return { papel: 'OWNER', escopado: false, acoes: [] };
    return eventPayload('ENTERTAINMENT', 'Show ou entretenimento');
  }, false,
    ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
    async (tree) => {
      const hrefs = tree.root.findAllByType('a').map((link) => link.props.href);
      assert.equal(hrefs.some((href) => String(href).endsWith('/painel/show')), true);
      assert.equal(hrefs.some((href) => String(href).endsWith('/painel/financeiro')), false);
      assert.equal(hrefs.some((href) => String(href).endsWith('/painel/certificados')), false);
    });
  await withTree(async (path) => {
    if (path === '/events/evento-qa/operators/me/capabilities') return { papel: 'OWNER', escopado: false, acoes: [] };
    const payload = eventPayload('CORPORATE_TRAINING', 'Convenção');
    payload.answers.capabilities = ['payment', 'certificate'];
    return payload;
  }, false,
    ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
    async (tree) => {
      const headings = tree.root.findAllByType('h2').map((heading) => text(heading));
      assert.equal(headings.includes('Responsável financeiro'), true);
      assert.equal(headings.includes('Certificados'), true);
    });
});

/**
 * MUDANCA DE COMPORTAMENTO DECLARADA (CL01-B), e ela e mais restritiva.
 *
 * Antes: secao operacional + construtor negado devolvia o quadro operacional
 * ANTES de olhar capacidades — ou seja, o conteudo operacional aparecia para
 * quem nao teve papel NENHUM confirmado pelo servidor, porque as duas consultas
 * tinham sido negadas. A assercao antiga (`data-shell === 'operation'` e
 * `/Posto operacional/` presente) prendia justamente esse estado.
 *
 * Agora: sem papel confirmado nao se monta tela de evento. O assunto declarado
 * no nome do teste — nao oferecer Informacoes depois de erro de autorizacao —
 * continua prendido, e ganhou a verificacao que faltava: o conteudo tambem nao
 * vaza. Nenhuma assercao foi removida sem substituta mais forte.
 */
test('erro de autorização nas duas consultas fecha o painel, sem Informações e sem conteúdo', async () => {
  const forbidden = async () => { throw new ApiError('Acesso negado', 403); };
  await withTree(forbidden, false,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'check-in' }, 'Posto operacional'),
    async (tree) => {
      const json = JSON.stringify(tree.toJSON());
      assert.equal(tree.root.findAllByProps({ 'data-shell': 'operation' }).length, 0,
        'papel nao confirmado nao pode montar o quadro operacional');
      assert.equal(tree.root.findAllByProps({ 'data-shell': 'operator-restricted' }).length, 0,
        'sem capacidades nao ha moldura restrita: nao se adivinha permissao');
      assert.match(json, /Não foi possível verificar suas permissões/);
      assert.doesNotMatch(json, /Posto operacional/);
      assert.equal(tree.root.findAllByType('a').some((link) => link.props.href.includes('/configuracao')), false);
    });
  await withTree(forbidden, false,
    ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
    async (tree) => {
      assert.match(JSON.stringify(tree.toJSON()), /Acesso negado/);
      assert.equal(tree.root.findAllByType('a').some((link) => link.props.href.includes('/configuracao')), false);
    });
});


test('payload válido sem confirmação de papel não abre menu de organizador', async () => {
  await withTree(async (path) => {
    assert.equal(path, '/events/evento-qa/operators/me/capabilities');
    throw new ApiError('Acesso negado', 403);
  }, false,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload() }, 'CONTEUDO_PRIVADO'),
    async (tree) => {
      assert.match(JSON.stringify(tree.toJSON()), /Não foi possível verificar suas permissões/);
      assert.doesNotMatch(JSON.stringify(tree.toJSON()), /CONTEUDO_PRIVADO/);
      assert.equal(tree.root.findAllByType('a').some(link => link.props.href?.includes('/configuracao')), false);
    });
});


// ---------------------------------------------------------------------------
// CL01-B — acesso AUTORIZADO e NEGADO do operador, com React de verdade
//
// A suite sincrona de navegacao cobre a arvore; estas quatro provas existem
// porque so aqui os dois efeitos rodam de fato: o 403 do construtor e a
// resposta de capacidades chegam pelo mesmo caminho que em producao.
// ---------------------------------------------------------------------------

const CAPACIDADES = '/events/evento-qa/operators/me/capabilities';
const operadorCom = (acoes, evento = { nome: 'Congresso QA', organizacao: 'Sociedade QA' }) => async (path) => {
  if (path === CAPACIDADES) return { escopado: true, papel: 'OPERATOR', acoes, evento };
  // Exatamente o que o servidor responde ao operador: o construtor exige
  // OWNER/ADMIN/MANAGER.
  throw new ApiError('Acesso negado', 403);
};
const CHECKIN = [{ acao: 'checkin', capacidade: 'credential', sensivel: false }];
const eventoHrefs = (tree) => tree.root.findAllByType('a')
  .map((link) => link.props.href).filter((href) => typeof href === 'string' && href.startsWith('/eventos/'));

test('ACESSO AUTORIZADO: operador com construtor negado alcança o posto, com identidade do contrato de capacidades', async () => {
  const chamadas = [];
  const api = async (path, options) => { chamadas.push(path); return operadorCom(CHECKIN)(path, options); };
  await withTree(api, false,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'check-in' }, 'CONTEUDO_DO_POSTO'),
    async (tree) => {
      const json = JSON.stringify(tree.toJSON());
      // Isto e o defeito r4715914708 fechado: antes, o 403 do construtor fazia
      // o componente retornar antes de olhar o papel, e esta moldura era
      // codigo morto.
      assert.equal(tree.root.findByProps({ 'data-shell': 'operator-restricted' }).props['data-shell'], 'operator-restricted');
      // Identidade pelo DTO `evento: { nome, organizacao }` — o payload do
      // construtor nao existe aqui, e e por isso que o DTO precisou existir.
      assert.match(json, /Congresso QA/);
      assert.match(json, /Sociedade QA/);
      assert.doesNotMatch(json, /Acesso negado/, 'erro do construtor nao vaza para a tela do operador');
      // A rota aberta e o posto, entao a tarefa concedida aparece.
      assert.match(json, /CONTEUDO_DO_POSTO/);
      assert.deepEqual(eventoHrefs(tree), [
        '/eventos/evento-qa/painel/minhas-permissoes',
        '/eventos/evento-qa/painel/check-in',
      ]);
      assert.ok(chamadas.includes(CAPACIDADES));
    },
    '/eventos/evento-qa/painel/check-in');
});

test('ACESSO NEGADO: concessão revogada deixa só Minhas permissões e recusa o posto', async () => {
  await withTree(operadorCom([]), false,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'check-in' }, 'CONTEUDO_DO_POSTO'),
    async (tree) => {
      const json = JSON.stringify(tree.toJSON());
      assert.equal(tree.root.findByProps({ 'data-shell': 'operator-restricted' }).props['data-shell'], 'operator-restricted');
      assert.match(json, /Esta área é do organizador/);
      assert.doesNotMatch(json, /CONTEUDO_DO_POSTO/,
        'revogada a concessao, o conteudo do posto nao pode continuar na tela');
      assert.deepEqual([...new Set(eventoHrefs(tree))], ['/eventos/evento-qa/painel/minhas-permissoes']);
    },
    '/eventos/evento-qa/painel/check-in');
});

test('ACESSO NEGADO: acesso direto à gestão de permissões recebe recusa, mesmo com concessão de posto', async () => {
  // `/painel/permissoes` monta a tela de GESTAO do organizador e roda com
  // section="check-in". E sufixo de `/painel/minhas-permissoes`: por `includes`
  // casaria e liberaria; a comparacao e por segmento.
  await withTree(operadorCom(CHECKIN), false,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'check-in' }, 'TELA_DE_GESTAO'),
    async (tree) => {
      const json = JSON.stringify(tree.toJSON());
      assert.equal(tree.root.findByProps({ 'data-shell': 'operator-restricted' }).props['data-shell'], 'operator-restricted');
      assert.match(json, /Esta área é do organizador/);
      assert.doesNotMatch(json, /TELA_DE_GESTAO/);
      assert.equal(eventoHrefs(tree).includes('/eventos/evento-qa/painel/permissoes'), false);
    },
    '/eventos/evento-qa/painel/permissoes');
});

test('ACESSO NEGADO: papel que não é de organizador não abre o menu completo, mesmo com payload válido', async () => {
  for (const papel of ['VIEWER', 'OPERATOR']) {
    await withTree(async (path) => {
      assert.equal(path, CAPACIDADES);
      return { escopado: false, papel, acoes: [] };
    }, false,
      ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload() }, 'CONTEUDO_PRIVADO'),
      async (tree) => {
        const json = JSON.stringify(tree.toJSON());
        assert.equal(tree.root.findAllByProps({ 'data-shell': 'panel' }).length, 0, papel);
        assert.equal(tree.root.findAllByProps({ 'aria-label': 'Navegação do evento' }).length, 0, papel);
        assert.equal(tree.root.findByProps({ 'data-shell': 'operator-restricted' }).props['data-shell'], 'operator-restricted');
        // Aqui o payload do construtor existe, entao a identidade vem dele.
        assert.match(json, /Evento QA/);
        assert.equal(tree.root.findAllByType('a').some((link) => link.props.href.includes('/configuracao')), false, papel);
      });
  }
});
