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
const foundationHref = '/eventos/evento-qa/configuracao?review=foundation';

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
      if (name === 'next/navigation') return { useRouter: () => router, usePathname: () => pathname };
      if (name === '../lib/api') return { api, ApiError, getToken: () => 'qa-session' };
      if (['./accessibility-panel', './event-subject-areas', './publication-editor', './integrations-hub'].includes(name)) return () => null;
      if (name.startsWith('.')) {
        const base = resolve(dirname(path), name);
        return load(base + (name === './event-workspace' ? '.tsx' : '.ts'));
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

test('Geral oferece Informações do evento nos perfis, com destino canônico e sem outro item ativo', async () => {
  for (const [profile, eventType] of [
    ['CORPORATE_TRAINING', 'Convenção'], ['SCIENTIFIC_EVENT', 'Congresso'],
    ['FAIR_EXHIBITION', 'Feira'], ['ENTERTAINMENT', 'Show ou entretenimento'],
    ['SOCIAL_COMMUNITY', 'Corrida'],
  ]) {
    await withTree(async (path) => {
      assert.equal(path, '/events/evento-qa/operators/me/capabilities');
      return { papel: 'OWNER', escopado: false, acoes: [] };
    }, false,
      ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload(profile, eventType) }, 'Conteúdo'),
      async (tree) => {
        const nav = tree.root.findByProps({ 'aria-label': 'Navegação do evento' });
        const links = nav.findAllByType('a');
        const foundation = links.find((link) => link.props.href === foundationHref);
        assert.ok(foundation, profile);
        assert.equal(text(foundation), '✎Informações do eventoNome, datas, local e formato');
        assert.equal(text(nav.findAllByType('span')[0]), 'Geral');
        assert.equal(links[1], foundation);
        assert.equal(foundation.props.tabIndex, undefined);
        assert.equal(foundation.props['aria-current'], undefined);
        assert.equal(links.filter((link) => link.props['aria-current'] === 'page').length, 1);
      });
  }
});

test('menu móvel fecha após escolher Informações e links ocultos saem da ordem de tabulação', async () => {
  await withTree(async (path) => {
    assert.equal(path, '/events/evento-qa/operators/me/capabilities');
    return { papel: 'OWNER', escopado: false, acoes: [] };
  }, true,
    ({ Workspace }) => React.createElement(Workspace, { eventId: 'evento-qa', section: 'overview', payload: eventPayload() }, 'Conteúdo'),
    async (tree) => {
      const toggle = () => tree.root.findByProps({ 'aria-controls': 'event-admin-navigation' });
      const foundation = () => tree.root.findByProps({ 'aria-label': 'Navegação do evento' }).findAllByType('a').find((link) => link.props.href === foundationHref);
      assert.equal(toggle().props['aria-expanded'], false);
      assert.equal(foundation().props.tabIndex, -1);
      await act(async () => { toggle().props.onClick(); });
      assert.equal(toggle().props['aria-expanded'], true);
      assert.equal(foundation().props.tabIndex, undefined);
      await act(async () => { foundation().props.onClick(); });
      assert.equal(toggle().props['aria-expanded'], false);
      assert.equal(foundation().props.tabIndex, -1);
    });
});

test('visão geral carregada oferece edição de informações sem gravar dados nem publicar', async () => {
  const calls = [];
  await withTree(async (path, options) => { calls.push({ path, method: options?.method }); if (path === '/events/evento-qa/operators/me/capabilities') return { papel: 'OWNER', escopado: false, acoes: [] }; return eventPayload(); }, false,
    ({ Dashboard }) => React.createElement(Dashboard, { eventId: 'evento-qa', section: 'overview' }),
    async (tree) => {
      const card = tree.root.findAllByType('article').find((article) => article.findAllByType('h3').some((h3) => text(h3) === 'Informações do evento'));
      assert.ok(card);
      const link = card.findByType('a');
      assert.equal(link.props.href, foundationHref);
      assert.equal(text(link), 'Editar informações do evento');
      assert.match(text(card), /nome, as datas, o local e o formato/);
      const headings = tree.root.findAllByType('h2').map((heading) => text(heading));
      assert.equal(headings.includes('Responsável financeiro'), false);
      assert.equal(headings.includes('Certificados'), false);
      const hrefs = tree.root.findAllByType('a').map((link) => link.props.href);
      assert.equal(hrefs.some((href) => String(href).endsWith('/painel/financeiro')), false);
      assert.equal(hrefs.some((href) => String(href).endsWith('/painel/show')), false);
      assert.deepEqual(calls, [
        { path: '/event-wizard/evento-qa', method: undefined },
        { path: '/events/evento-qa/operators/me/capabilities', method: undefined },
      ]);
    });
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
