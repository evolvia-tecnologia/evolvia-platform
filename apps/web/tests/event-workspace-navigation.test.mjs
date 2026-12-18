import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const url = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const modules = {
  react: url('let cursor=0;const state=new Map();export const reset=()=>{cursor=0;};export const clear=()=>{cursor=0;state.clear();};export const useState=initial=>{const index=cursor++;const value=state.has(index)?state.get(index):(typeof initial==="function"?initial():initial);return [value,next=>state.set(index,typeof next==="function"?next(value):next)];};export const useRef=value=>({current:value});export const useEffect=()=>{};export const useId=()=>"nav-id";export const useMemo=fn=>fn();export const seed=(index,value)=>state.set(index,value);export const createContext=fallback=>({Provider:"provider",fallback});export const useContext=context=>context.fallback;export const Suspense=({children})=>children;'),
  'react/jsx-runtime': url('export const jsx=(type,props)=>({type,props});export const jsxs=jsx;export const Fragment="fragment";'),
  'next/link': url('export default "a";'),
  'next/navigation': url('let currentPath = "/eventos/demo/painel/check-in/busca"; let currentQuery = ""; export const useRouter = () => ({replace(){}, push(){}}); export const usePathname = () => currentPath; export const useSearchParams = () => ({ toString: () => currentQuery, get: (key) => new URLSearchParams(currentQuery).get(key) }); export const setPathname = (value) => { currentPath = value; }; export const setSearchParams = (value) => { currentQuery = value; };'),
  '../lib/api': url('export class ApiError extends Error{};export const getToken=()=>null;export const api=()=>{throw new Error("Unexpected request");};'),
  '../lib/event-flow': url(compile('../lib/event-flow.ts')),
  '../lib/event-status-labels': url(compile('../lib/event-status-labels.ts')),
  '../lib/operator-journey': url(compile('../lib/operator-journey.ts')),
  '../lib/report-routes': url(compile('../lib/report-routes.ts')),
  '../lib/organizer-nav-preferences': url(compile('../lib/organizer-nav-preferences.ts')),
  './event-admin-dashboard.module.css': url('export default new Proxy({},{get:(_,key)=>key});'),
  './accessibility-panel': url('export default function AccessibilityPanel(){return null;}'),
  './eva-screen-support': url('export default function EvaScreenSupport(){return null;}'),
  '../lib/eva-support-guides': url('export const evaGuideForWorkspaceSection=(section)=>section==="communication"?"communication":"overview";'),
};
modules['../lib/organizer-nav'] = url(
  compile('../lib/organizer-nav.ts')
    .replace(/from ['"]\.\/event-flow['"]/u, `from ${JSON.stringify(modules['../lib/event-flow'])}`)
    .replace(/from ['"]\.\/report-routes['"]/u, `from ${JSON.stringify(modules['../lib/report-routes'])}`),
);
modules['./organizer-side-nav'] = url(
  compile('../components/organizer-side-nav.tsx')
    .replace(/from ['"]react['"]/u, `from ${JSON.stringify(modules.react)}`)
    .replace(/from ['"]react\/jsx-runtime['"]/u, `from ${JSON.stringify(modules['react/jsx-runtime'])}`)
    .replace(/from ['"]next\/link['"]/u, `from ${JSON.stringify(modules['next/link'])}`)
    .replace(/from ['"]next\/navigation['"]/u, `from ${JSON.stringify(modules['next/navigation'])}`)
    .replace(/from ['"]\.\.\/lib\/organizer-nav['"]/u, `from ${JSON.stringify(modules['../lib/organizer-nav'])}`)
    .replace(/from ['"]\.\.\/lib\/organizer-nav-preferences['"]/u, `from ${JSON.stringify(modules['../lib/organizer-nav-preferences'])}`)
    .replace(/from ['"]\.\/event-admin-dashboard\.module\.css['"]/u, `from ${JSON.stringify(modules['./event-admin-dashboard.module.css'])}`),
);
modules['../lib/operator-workspace-nav'] = url(
  compile('../lib/operator-workspace-nav.ts').replace(
    /from ['"]\.\/operator-journey['"]/u,
    `from ${JSON.stringify(modules['../lib/operator-journey'])}`,
  ),
);
function rewriteImports(source) {
  const unknown = [];
  const rewritten = source.replace(/from ['"]([^'"]+)['"]/g, (_, name) => {
    if (!Object.hasOwn(modules, name)) unknown.push(name);
    return 'from ' + JSON.stringify(modules[name]);
  });
  const names = [...new Set(unknown)];
  if (names.length > 0) {
    throw new Error(`O harness de navegação do workspace não conhece o import ${names.map(name => JSON.stringify(name)).join(', ')}.`);
  }
  return rewritten;
}
const source = rewriteImports(compile('../components/event-workspace.tsx'));
const {default: EventWorkspace} = await import(url(source));
const navigationHooks = await import(modules.react);
const navigationHooksRoute = await import(modules['next/navigation']);
// This synchronous harness tests navigation only. Real capabilities requests and
// denial are exercised in event-foundation-access.test.mjs with React rendering.
const CAPABILITIES_STATE_INDEX = 4;
function Workspace(props) {
  navigationHooks.reset();
  navigationHooks.seed(CAPABILITIES_STATE_INDEX, { papel: 'OWNER', escopado: false, acoes: [] });
  return EventWorkspace(props);
}
test('navigation harness preserves undefined state unless explicitly seeded', () => {
  navigationHooks.clear();
  try {
    assert.equal(navigationHooks.useState(undefined)[0], undefined);
    navigationHooks.seed(CAPABILITIES_STATE_INDEX, { papel: 'OWNER', escopado: false, acoes: [] });
    navigationHooks.reset();
    assert.equal(navigationHooks.useState(undefined)[0], undefined);
  } finally { navigationHooks.clear(); }
});
const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.props?.children) : String(node ?? '');
const nodes = (node) => {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== 'object') return [];
  if (typeof node.type === 'function' && (node.type.name === 'OrganizerSideNav' || node.type.name === 'default')) {
    try {
      return [node, ...nodes(node.type(node.props))];
    } catch {
      return [node, ...nodes(node.props?.children)];
    }
  }
  return [node, ...nodes(node.props?.children)];
};
function navigation(scientific, section='check-in', capabilities=[], format='IN_PERSON') {
  const tree = Workspace({eventId:'demo',section,payload:{event:{id:'demo',name:'Evento',status:'PUBLISHED',format,profileCode:scientific?'SCIENTIFIC_EVENT':'CORPORATE_TRAINING',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities}},children:'Conteúdo'});
  const nav = nodes(tree).find(node=>node.props?.['aria-label']==='Navegação do evento');
  return nodes(nav).filter(node=>node.type==='a');
}
test('import desconhecido no harness nomeia o módulo', () => {
  assert.throws(
    () => rewriteImports("import { x } from '../lib/modulo-novo';\nimport { y } from '../lib/modulo-novo';"),
    /O harness de navegação do workspace não conhece o import "\.\.\/lib\/modulo-novo"\./u,
  );
});
test('menu renderizado segue jornada do organizador e omite atalhos indisponíveis',()=>{
  const links=navigation(true,'check-in',[],'HYBRID');
  const hrefs = links.map(link=>link.props.href);
  assert.ok(hrefs.includes('/eventos/demo/painel'));
  assert.ok(hrefs.includes('/eventos/demo/painel/permissoes'));
  assert.ok(hrefs.includes('/eventos/demo/painel/divulgacao'));
  assert.ok(hrefs.includes('/eventos/demo/painel/inscricoes'));
  assert.ok(hrefs.includes('/eventos/demo/cientifico/grade'));
  assert.ok(hrefs.includes('/eventos/demo/painel/check-in/busca'));
  assert.ok(hrefs.includes('/eventos/demo/painel/transmissao'));
  assert.ok(hrefs.includes('/eventos/demo/painel/relatorios/visao-geral'));
  assert.ok(hrefs.includes('/eventos/demo/painel/integracoes'));
  assert.ok(hrefs.some((href) => String(href).includes('/configuracao')));
  assert.doesNotMatch(text(links), /Comunicação|Responsável financeiro|Certificados|Estação científica|Alterar datas|Reembolsos|Homologação fiscal|Contas do evento|Permissões do balcão/u);
  assert.match(text(links), /Equipe e permissões/u);
  assert.match(text(links), /Programação científica/u);
  assert.doesNotMatch(text(links), /Grade, programação e trabalhos/u);
  const active=links.filter(link=>link.props['aria-current']==='page');
  assert.ok(active.some((link) => /Credenciamento/u.test(text(link))));
  const enabled = navigation(true, 'check-in', ['communication', 'payment', 'certificate', 'scientific_submission'], 'HYBRID');
  for (const href of ['/painel/comunicacao', '/painel/financeiro', '/painel/certificados', '/cientifico/trabalhos', '/painel/reembolsos', '/painel/nfse-sandbox', '/painel/leituras']) {
    assert.ok(enabled.some((link) => link.props.href.endsWith(href)), href);
  }
  assert.match(text(enabled), /Homologação fiscal/u);
  assert.equal(enabled.some((link) => String(link.props.href).includes('submissoes#estacao')), false);
  assert.doesNotMatch(text(enabled), /Estação científica/u);
});
test('trilha do filho científico volta ao fluxo e ao painel', async () => {
  const navigationModule = await import(modules['next/navigation']);
  const payload = {event:{id:'demo',name:'Evento',status:'PUBLISHED',profileCode:'SCIENTIFIC_EVENT',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities:[]}};
  navigationModule.setPathname('/eventos/demo/cientifico/avaliacao');
  const reviewTree = Workspace({eventId:'demo',section:'scientific',payload,children:'Conteúdo'});
  const reviewCrumb = nodes(reviewTree).find(node => node.props?.['aria-label'] === 'Você está em');
  const reviewLinks = nodes(reviewCrumb).filter(node => node.type === 'a').map(node => node.props.href);
  assert.ok(reviewLinks.includes('/eventos/demo/painel'));
  assert.ok(reviewLinks.includes('/eventos/demo/cientifico/trabalhos'));
  assert.match(text(reviewCrumb), /Avaliação e decisão/u);
  navigationModule.setPathname('/eventos/demo/cientifico/programacao');
  const programTree = Workspace({eventId:'demo',section:'scientific',payload,children:'Conteúdo'});
  const programCrumb = nodes(programTree).find(node => node.props?.['aria-label'] === 'Você está em');
  const programLinks = nodes(programCrumb).filter(node => node.type === 'a').map(node => node.props.href);
  assert.ok(programLinks.includes('/eventos/demo/cientifico/grade'));
  assert.match(text(programCrumb), /Locais, dias e horários/u);
  navigationModule.setPathname('/eventos/demo/painel/check-in/busca');
});
test('menu corporativo omite científico e mantém integrações por último', async () => {
  const route = await import(modules['next/navigation']);
  route.setPathname('/eventos/demo/painel/integracoes');
  try {
    const links=navigation(false,'integrations');
    assert.ok(!links.some(link=>link.props.href.includes('/cientifico')));
    const integrations = links.find((link) => link.props.href.endsWith('/painel/integracoes'));
    assert.ok(integrations);
    assert.equal(integrations.props['aria-current'],'page');
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
  }
});

test('menu de entretenimento inclui acessos e catracas do show', async () => {
  const route = await import(modules['next/navigation']);
  route.setPathname('/eventos/demo/painel/show');
  try {
    const tree = Workspace({eventId:'demo',section:'show',payload:{event:{id:'demo',name:'Show',status:'PUBLISHED',profileCode:'ENTERTAINMENT',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities:[]}},children:'Conteúdo'});
    const nav = nodes(tree).find(node=>node.props?.['aria-label']==='Navegação do evento');
    const links = nodes(nav).filter(node=>node.type==='a');
    const show = links.find(link => link.props.href === '/eventos/demo/painel/show');
    assert.ok(show);
    assert.equal(show.props['aria-current'], 'page');
    assert.match(text(show), /Acessos e catracas/);
    assert.match(text(nav), /Ingressos e vendas/);
    assert.match(text(links), /Ingressos vendidos/);
    assert.ok(!navigation(false).some(link => link.props.href.endsWith('/painel/show')));
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
  }
});

test('expositor aparece por recurso habilitado, inclusive fora do perfil feira', async () => {
  const route = await import(modules['next/navigation']);
  route.setPathname('/eventos/demo/painel/expositores');
  try {
    for (const scientific of [true, false]) {
      const links = navigation(scientific, 'exhibitors', ['exhibitor']);
      const exhibitor = links.find(link => link.props.href === '/eventos/demo/painel/expositores');
      assert.ok(exhibitor);
      assert.equal(exhibitor.props['aria-current'], 'page');
      assert.match(text(exhibitor), /Empresas, cotas, formulários e pedidos/);
    }
    assert.ok(!navigation(false, 'overview').some(link => link.props.href.endsWith('/expositores')));
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
  }
});


test('expositor ocupa um grupo próprio fora dos links de operação', () => {
  const links = navigation(false, 'exhibitors', ['exhibitor', 'certificate']);
  const hrefs = links.map((link) => link.props.href);
  const expositores = hrefs.indexOf('/eventos/demo/painel/expositores');
  const caex = hrefs.indexOf('/eventos/demo/painel/caex');
  const certificados = hrefs.indexOf('/eventos/demo/painel/certificados');
  const relatorios = hrefs.indexOf('/eventos/demo/painel/relatorios/visao-geral');
  assert.ok(expositores >= 0);
  assert.ok(caex >= 0);
  assert.ok(certificados >= 0 && certificados < expositores);
  assert.ok(relatorios > caex);
});

test('menu lateral pode ser ocultado e expandido com indicação acessível e conteúdo preservado', async () => {
  const hooks = await import(modules.react);
  hooks.clear();
  const payload = {event:{id:'demo',name:'Evento',status:'PUBLISHED',profileCode:'CORPORATE_TRAINING',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities:['exhibitor']}};
  const render = () => {
    hooks.reset();
    return Workspace({eventId:'demo',section:'exhibitors',payload,children:'Conteúdo do expositor'});
  };
  const toggle = tree => nodes(tree).find(node => node.type === 'button' && node.props['aria-controls'] === 'event-admin-navigation');
  const sidebar = tree => nodes(tree).find(node => node.type === 'aside');
  try {
    let tree = render();
    assert.equal(toggle(tree).props['aria-expanded'], true);
    assert.equal(text(toggle(tree)), '‹Ocultar menu');
    assert.equal(toggle(tree).props['aria-label'], 'Ocultar menu lateral');
    const banner = nodes(tree).find(node => node.type === 'header');
    assert.ok(!nodes(banner).includes(toggle(tree)));
    assert.ok(!nodes(sidebar(tree)).includes(toggle(tree)));
    toggle(tree).props.onClick();
    tree = render();
    assert.equal(sidebar(tree).props.hidden, true);
    assert.equal(sidebar(tree).props['aria-hidden'], true);
    assert.equal(toggle(tree).props['aria-expanded'], false);
    assert.equal(text(toggle(tree)), '☰Mostrar menu');
    assert.equal(toggle(tree).props['aria-label'], 'Mostrar menu lateral');
    assert.ok(nodes(sidebar(tree)).filter(node => node.type === 'a').every(node => node.props.tabIndex === -1));
    assert.match(text(tree), /Conteúdo do expositor/);
    toggle(tree).props.onClick();
    tree = render();
    assert.equal(sidebar(tree).props.hidden, false);
    assert.equal(toggle(tree).props['aria-expanded'], true);
    assert.ok(nodes(sidebar(tree)).filter(node => node.type === 'a').every(node => node.props.tabIndex === undefined));
  } finally { hooks.clear(); }
});

test('relatórios têm entrada própria ativa sem liberar painel ao operador', async () => {
  const hooks = await import(modules.react); hooks.clear();
  const route = await import(modules['next/navigation']);
  route.setPathname('/eventos/demo/painel/relatorios/visao-geral');
  try {
    const links = navigation(false, 'reports');
    assert.equal(links.filter((link) => link.props.href.endsWith('/painel/relatorios/visao-geral')).length, 1);
    const selected = links.filter(link => link.props['aria-current'] === 'page');
    assert.ok(selected.some((link) => link.props.href.endsWith('/painel/relatorios/visao-geral')));
    assert.match(text(selected.find((link) => link.props.href.endsWith('/visao-geral'))), /Visão consolidada|Relatórios/u);
    const { workspaceShell } = await import(modules['../lib/event-flow']);
    assert.equal(workspaceShell({section:'reports',eventId:'demo',phase:'error',payloadEventId:null}), 'error');
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
    hooks.clear();
  }
});


test('trabalhos e programação possuem itens hierárquicos e submenu ativo na rota filha', async () => {
  const hooks = await import(modules.react);
  const route = await import(modules['next/navigation']);
  const payload = {event:{id:'demo',name:'Evento',status:'PUBLISHED',profileCode:'SCIENTIFIC_EVENT',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities:['scientific_submission']}};
  try {
    for (const [path, label] of [
      ['avaliacao', 'Avaliação e decisão'],
      ['submissoes', 'Submissão e regras'],
      ['palestrantes', 'Palestrantes'],
      ['programacao', 'Locais, dias e horários'],
    ]) {
      hooks.clear(); route.setPathname('/eventos/demo/cientifico/' + path);
      const tree = Workspace({eventId:'demo',section:'scientific',payload,children:'Conteúdo'});
      const nav = nodes(tree).find(node=>node.props?.['aria-label']==='Navegação do evento');
      const links = nodes(nav).filter(node=>node.type==='a');
      assert.ok(links.some((link) => link.props.href.endsWith('/cientifico/trabalhos')));
      assert.ok(links.some((link) => link.props.href.endsWith('/cientifico/grade')));
      assert.doesNotMatch(text(links), /Estação científica/u);
      const active = links.filter(node=>node.props?.['aria-current']==='page');
      assert.equal(active.length, 1);
      assert.ok(active[0].props.href.endsWith('/cientifico/' + path));
      assert.match(text(active[0]), new RegExp(label));
    }
  } finally { hooks.clear(); route.setPathname('/eventos/demo/painel/check-in/busca'); }
});


test('credenciamento fica na operação sem agrupar usuários e permissões', () => {
  const links = navigation(false, 'check-in', ['exhibitor']);
  const credenciamento = links.find(link => link.props.href === '/eventos/demo/painel/check-in/busca');
  const permissoes = links.find(link => link.props.href === '/eventos/demo/painel/permissoes');
  assert.ok(credenciamento);
  assert.ok(permissoes);
  assert.equal(credenciamento.props['aria-current'], 'page');
  assert.match(text(credenciamento), /busca e operação do posto/i);
  assert.match(text(permissoes), /Equipe e permissões/);
  assert.ok(links.findIndex(link => link.props.href.endsWith('/permissoes')) < links.findIndex(link => String(link.props.href).includes('/check-in')));
  assert.ok(links.some(link => link.props.href.endsWith('/expositores')));
});

test('usuários e permissões fica ativa pela rota sem ativar credenciamento', async () => {
  const route = await import(modules['next/navigation']);
  route.setPathname('/eventos/demo/painel/permissoes');
  try {
    const links = navigation(false, 'check-in');
    const active = links.filter(link => link.props['aria-current'] === 'page');
    assert.equal(active.length, 1);
    assert.equal(active[0].props.href, '/eventos/demo/painel/permissoes');
    assert.match(text(active[0]), /Equipe e permissões/);
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
  }
});

test('transmissão segue formato persistido; totens e leitor têm páginas dedicadas no credenciamento', async () => {
  const route = await import(modules['next/navigation']);
  for (const format of ['IN_PERSON', undefined, null, 'INVALID']) {
    const links = navigation(false, 'overview', [], format);
    assert.equal(links.some(link => link.props.href.endsWith('/painel/transmissao')), false, String(format));
  }
  for (const format of ['ONLINE', 'HYBRID']) {
    route.setPathname('/eventos/demo/painel/transmissao');
    const links = navigation(false, 'transmission', [], format);
    const transmission = links.find(link => link.props.href.endsWith('/painel/transmissao'));
    assert.ok(transmission, format);
    assert.equal(transmission.props['aria-current'], 'page');
  }
  route.setPathname('/eventos/demo/painel/check-in/busca');
  const desk = navigation(false, 'check-in');
  assert.ok(desk.some((link) => String(link.props.href).endsWith('/check-in/totens')));
  assert.ok(desk.some((link) => String(link.props.href).endsWith('/check-in/leitor')));
});

function eventMenu(profileCode, eventType, capabilities, format = 'IN_PERSON', section = 'overview') {
  const tree = Workspace({
    eventId: 'demo',
    section,
    payload: {
      event: { id: 'demo', name: eventType, status: 'PUBLISHED', format, profileCode, organization: { name: 'Organização' } },
      session: { completionPercent: 100 },
      answers: { eventType, capabilities },
    },
    children: 'EDITOR',
  });
  const nav = nodes(tree).find((node) => node.props?.['aria-label'] === 'Navegação do evento');
  return { tree, hrefs: nodes(nav).filter((node) => node.type === 'a').map((node) => node.props.href) };
}

test('sete eventos só com inscrição omitem comunicação, financeiro e certificados', async () => {
  const route = await import(modules['next/navigation']);
  const events = [
    ['SCIENTIFIC_EVENT', 'Congresso', ['registration']],
    ['CORPORATE_TRAINING', 'Treinamento', ['registration']],
    ['FAIR_EXHIBITION', 'Feira', ['registration']],
    ['ENTERTAINMENT', 'Festival', ['registration', 'access_control']],
    ['SOCIAL_COMMUNITY', 'Corrida', ['registration']],
    ['SOCIAL_COMMUNITY', 'Religioso', ['registration']],
    ['OTHER', 'Outro', ['registration']],
  ];
  try {
    for (const [profile, type, capabilities] of events) {
      const { hrefs } = eventMenu(profile, type, capabilities);
      for (const href of ['/comunicacao', '/financeiro', '/certificados', '/transmissao', '/expositores']) {
        assert.equal(hrefs.some((item) => item.endsWith(href)), false, `${type} ${href}`);
      }
      assert.equal(hrefs.some((item) => item.includes('/cientifico/trabalhos') || item.includes('estacao')), false, type);
      assert.equal(hrefs.some((item) => item.endsWith('/cientifico/grade')), profile === 'SCIENTIFIC_EVENT', type);
      assert.equal(hrefs.some((item) => item.endsWith('/painel/show')), profile === 'ENTERTAINMENT', type);
      assert.ok(hrefs.some((item) => item.endsWith('/painel')), type);
      assert.ok(hrefs.some((item) => item.endsWith('/painel/permissoes')), type);
      // UX-03: Configurações dedicadas usam review=foundation&step=* (única via para sessão COMPLETED).
      assert.ok(hrefs.some((item) => item.includes('/configuracao?review=foundation')), type);
      assert.ok(hrefs.some((item) => item.includes('step=identity')), type);
      assert.ok(hrefs.some((item) => item.includes('step=location')), type);
      assert.equal(hrefs.some((item) => item.endsWith('/painel/reembolsos') || item.endsWith('/painel/nfse-sandbox') || item.endsWith('/painel/leituras')), false, type);
    }
    const fair = eventMenu('FAIR_EXHIBITION', 'Feira', ['registration', 'exhibitor']);
    assert.ok(fair.hrefs.some((item) => item.endsWith('/expositores')));
    const race = eventMenu('SOCIAL_COMMUNITY', 'Corrida', ['registration', 'certificate']);
    assert.ok(race.hrefs.some((item) => item.endsWith('/certificados')));
    assert.equal(race.hrefs.some((item) => item.includes('/cientifico/')), false);
    const hidden = eventMenu('SOCIAL_COMMUNITY', 'Corrida', ['registration'], 'IN_PERSON', 'certificates');
    assert.doesNotMatch(text(hidden.tree), /EDITOR/u);
    assert.match(text(hidden.tree), /Recurso indisponível neste evento/u);
    const hiddenAlert = nodes(hidden.tree).find((node) => node.props?.['aria-label'] === 'Recurso indisponível');
    assert.equal(hiddenAlert.props.className, 'card');
    assert.equal(nodes(hiddenAlert).find((node) => node.type === 'a').props.className, 'secondaryButton');
    const participation = eventMenu('SOCIAL_COMMUNITY', 'Corrida', ['registration', 'certificate'], 'IN_PERSON', 'certificates');
    assert.match(text(participation.tree), /EDITOR/u);
    route.setPathname('/eventos/demo/cientifico');
    const central = eventMenu('SOCIAL_COMMUNITY', 'Corrida', ['registration'], 'IN_PERSON', 'scientific');
    assert.doesNotMatch(text(central.tree), /EDITOR/u);
    assert.match(text(central.tree), /Recurso indisponível neste evento/u);
    const congressCentral = eventMenu('SCIENTIFIC_EVENT', 'Congresso', ['registration'], 'IN_PERSON', 'scientific');
    assert.match(text(congressCentral.tree), /EDITOR/u);
    route.setPathname('/eventos/demo/cientifico/avaliacao');
    const withoutWorks = eventMenu('SCIENTIFIC_EVENT', 'Congresso', ['registration'], 'IN_PERSON', 'scientific');
    assert.doesNotMatch(text(withoutWorks.tree), /EDITOR/u);
    const withWorks = eventMenu('SCIENTIFIC_EVENT', 'Congresso', ['registration', 'scientific_submission'], 'IN_PERSON', 'scientific');
    assert.match(text(withWorks.tree), /EDITOR/u);
    assert.ok(withWorks.hrefs.some((item) => item.endsWith('/cientifico/trabalhos')));
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
  }
});

test('acesso direto a transmissão presencial mostra recusa e não monta formulário', () => {
  const payload = {event:{id:'demo',name:'Corrida',status:'PUBLISHED',format:'IN_PERSON',profileCode:'SOCIAL_COMMUNITY',organization:{name:'Organização'}},session:{completionPercent:100},answers:{capabilities:[]}};
  const tree = Workspace({eventId:'demo',section:'transmission',payload,children:'FORMULARIO_SECRETO'});
  assert.doesNotMatch(text(tree), /FORMULARIO_SECRETO/u);
  assert.match(text(tree), /Transmissão indisponível neste evento/u);
  const alert = nodes(tree).find((node) => node.props?.['aria-label'] === 'Transmissão indisponível');
  assert.equal(alert.props.className, 'card');
  const review = nodes(alert).find((node) => node.type === 'a');
  assert.equal(review.props.className, 'secondaryButton');
  assert.equal(review.props.href, '/eventos/demo/configuracao?review=foundation&step=format');
  assert.equal(text(review), 'Revisar formato do evento');
});

// ---------------------------------------------------------------------------
// CL01-B — a jornada do OPERADOR, que antes era inalcancavel
//
// Estes testes existem porque o defeito r4715914708 nao era de logica e sim de
// ORDEM: toda a conferencia de rota dentro da moldura restrita estava correta e
// nunca executava, porque o despacho decidia pelo payload do construtor antes
// de olhar o papel — e aquela consulta responde 403 ao OPERATOR.
//
// O harness e sincrono: `useEffect` nao roda, entao o estado entra por `seed`.
// Isso permite montar exatamente os cenarios que uma requisicao real nao
// deixaria reproduzir aqui: construtor negado, capacidade pendente e capacidade
// que pertence a OUTRO evento.
// ---------------------------------------------------------------------------

const VIEW_STATE_INDEX = 0;

/** Monta o componente com estado semeado, isolando-o das outras suites. */
function montar({ capabilities, view, props }) {
  navigationHooks.clear();
  if (view !== undefined) navigationHooks.seed(VIEW_STATE_INDEX, view);
  if (capabilities !== undefined) navigationHooks.seed(CAPABILITIES_STATE_INDEX, capabilities);
  navigationHooks.reset();
  return EventWorkspace(props);
}

const EVENTO = {
  event: {
    id: 'demo', name: 'Evento', status: 'PUBLISHED', format: 'IN_PERSON',
    profileCode: 'CORPORATE_TRAINING', organization: { name: 'Organização' },
  },
  session: { completionPercent: 100 },
  answers: { capabilities: [] },
};
const VISTA_NEGADA = { eventId: 'demo', phase: 'error', payload: null, error: 'Acesso negado' };
const VISTA_PRONTA = { eventId: 'demo', phase: 'ready', payload: EVENTO, error: '' };
const COM_CHECKIN = [{ acao: 'checkin', capacidade: 'credential', sensivel: false }];
const IDENTIDADE = { nome: 'Congresso de Cardiologia', organizacao: 'Sociedade Mineira' };

const atalhos = tree => nodes(nodes(tree).find(node => node.props?.['aria-label'] === 'Operação restrita do evento'))
  .filter(node => node.type === 'a').map(node => node.props.href);
const temIdentidade = tree => nodes(tree).some(node => node.props?.className === 'eventIdentity');

/**
 * Este harness nao renderiza componente filho: `<RestrictedOperatorFrame/>`
 * devolve o ELEMENTO, nao a arvore. Entao a moldura e invocada diretamente —
 * ela nao usa hook nenhum, so funcoes puras da lib de navegacao.
 *
 * A conferencia do nome do componente antes da invocacao e o que impede o
 * verde por vacuidade: se o despacho voltar a devolver ClosedPanel ou
 * OperationalEventFrame, isto reprova aqui, com o nome do que veio.
 */
function restrito(elemento) {
  assert.equal(elemento.type?.name, 'RestrictedOperatorFrame',
    `o despacho devolveu ${elemento.type?.name ?? elemento.type} em vez da moldura restrita`);
  return elemento.type(elemento.props);
}

test('CL01-B: construtor negado (403) nao impede o shell restrito, e a identidade vem do DTO', () => {
  try {
    // Sem payload NENHUM: e isto que o OPERATOR real recebe, porque
    // `GET /event-wizard/:id` exige OWNER/ADMIN/MANAGER.
    const tree = restrito(montar({
      view: VISTA_NEGADA,
      capabilities: { papel: 'OPERATOR', escopado: true, acoes: COM_CHECKIN, evento: IDENTIDADE },
      props: { eventId: 'demo', section: 'check-in', children: 'CONTEUDO_DO_POSTO' },
    }));
    assert.equal(tree.props['data-shell'], 'operator-restricted',
      'com 403 do construtor o operador caia em operation/ClosedPanel e nunca via a moldura restrita');
    // A identidade e a do contrato novo, nao a do construtor — que nao existe.
    assert.ok(temIdentidade(tree));
    assert.match(text(tree), /Congresso de Cardiologia/u);
    assert.match(text(tree), /Sociedade Mineira/u);
    // E a mensagem de erro do construtor nao vaza para a tela do operador.
    assert.doesNotMatch(text(tree), /Acesso negado/u);
    assert.deepEqual(atalhos(tree), [
      '/eventos/demo/painel/minhas-permissoes',
      '/eventos/demo/painel/check-in',
    ]);
    // O posto e a rota aberta, entao o conteudo concedido aparece.
    assert.match(text(tree), /CONTEUDO_DO_POSTO/u);
    // E nenhum destino de organizador, por href, nao por rotulo.
    const todos = nodes(tree).filter(node => node.type === 'a').map(node => node.props.href);
    for (const proibido of ['/configuracao', '/painel/financeiro', '/painel/divulgacao',
      '/painel/comunicacao', '/painel/expositores', '/painel/permissoes', '/painel/integracoes']) {
      assert.equal(todos.some(href => href.includes(proibido)), false, proibido);
    }
  } finally { navigationHooks.clear(); }
});

test('CL01-B: sem identidade em fonte alguma a moldura OMITE o bloco, em vez de inventar nome', () => {
  try {
    const tree = restrito(montar({
      view: VISTA_NEGADA,
      capabilities: { papel: 'OPERATOR', escopado: true, acoes: COM_CHECKIN },
      props: { eventId: 'demo', section: 'check-in', children: 'CONTEUDO_DO_POSTO' },
    }));
    assert.equal(tree.props['data-shell'], 'operator-restricted');
    assert.equal(temIdentidade(tree), false, 'bloco de identidade sem fonte tem de sair da tela');
    assert.doesNotMatch(text(tree), /undefined|null/u, 'nunca escrever undefined/null no lugar do nome');
  } finally { navigationHooks.clear(); }
});

test('CL01-B: permissao revogada deixa so Minhas permissões, e o posto passa a recusar', () => {
  try {
    const tree = restrito(montar({
      view: VISTA_NEGADA,
      capabilities: { papel: 'OPERATOR', escopado: true, acoes: [], evento: IDENTIDADE },
      props: { eventId: 'demo', section: 'check-in', children: 'CONTEUDO_DO_POSTO' },
    }));
    assert.equal(tree.props['data-shell'], 'operator-restricted');
    assert.deepEqual(atalhos(tree), ['/eventos/demo/painel/minhas-permissoes']);
    assert.match(text(tree), /Esta área é do organizador/u);
    assert.doesNotMatch(text(tree), /CONTEUDO_DO_POSTO/u,
      'revogada a concessao, o conteudo do posto nao pode continuar na tela');
  } finally { navigationHooks.clear(); }
});

test('CL01-B: acesso direto a area de organizador recebe recusa, mesmo com concessao de posto', () => {
  const route = navigationHooksRoute;
  try {
    // `/painel/permissoes` e a tela de GESTAO do organizador e roda com
    // section="check-in" — era o caso de r4715914835, cuja conferencia existia
    // e nunca rodava.
    route.setPathname('/eventos/demo/painel/permissoes');
    const tree = restrito(montar({
      view: VISTA_NEGADA,
      capabilities: { papel: 'OPERATOR', escopado: true, acoes: COM_CHECKIN, evento: IDENTIDADE },
      props: { eventId: 'demo', section: 'check-in', children: 'TELA_DE_GESTAO' },
    }));
    assert.equal(tree.props['data-shell'], 'operator-restricted');
    assert.match(text(tree), /Esta área é do organizador/u);
    assert.doesNotMatch(text(tree), /TELA_DE_GESTAO/u);
    // `/painel/permissoes` e sufixo de `/painel/minhas-permissoes`: por
    // `includes` casaria e liberaria. A comparacao e por segmento.
    assert.equal(atalhos(tree).includes('/eventos/demo/painel/permissoes'), false);
  } finally {
    route.setPathname('/eventos/demo/painel/check-in/busca');
    navigationHooks.clear();
  }
});

test('CL01-B: capacidade pendente nao mostra menu de organizador nenhum', () => {
  try {
    // Sem semear capacidades: o estado real enquanto a consulta esta em voo.
    const tree = montar({
      view: VISTA_PRONTA,
      props: { eventId: 'demo', section: 'overview', payload: EVENTO, children: 'CONTEUDO' },
    });
    assert.equal(tree.type.name, 'LoadingPanel');
    assert.equal(nodes(tree).some(node => node.props?.['aria-label'] === 'Navegação do evento'), false);
    assert.doesNotMatch(text(tree), /CONTEUDO/u);
  } finally { navigationHooks.clear(); }
});

test('CL01-B: troca de evento nao herda a capacidade do evento anterior', () => {
  try {
    // `view` ainda aponta para o evento anterior e a capacidade semeada e a
    // DELE. O caso que importa e o do OPERADOR: para organizador, o proprio
    // `workspaceShell` ja devolve 'loading' enquanto a vista nao acompanhou a
    // troca, entao aquele caminho estaria protegido de todo modo — foi assim
    // que a primeira versao deste teste passou sem provar nada, e eu so
    // descobri porque o mutante que remove a conferencia sobreviveu a ela.
    //
    // No caminho restrito nao ha essa rede: os atalhos sao montados com o
    // eventId NOVO e as concessoes ANTIGAS, isto e, o operador veria o posto do
    // evento novo por causa de uma concessao que vale no anterior.
    const anterior = { eventId: 'evento-anterior', phase: 'ready', payload: EVENTO, error: '' };
    const operador = montar({
      view: anterior,
      capabilities: { papel: 'OPERATOR', escopado: true, acoes: COM_CHECKIN, evento: IDENTIDADE },
      props: { eventId: 'demo', section: 'check-in', children: 'CONTEUDO_DO_POSTO' },
    });
    assert.equal(operador.type?.name, 'LoadingPanel',
      'capacidade de outro evento nao pode montar a moldura restrita do evento novo');
    assert.doesNotMatch(text(operador), /CONTEUDO_DO_POSTO/u);

    // E o organizador tambem nao passa, pelas duas redes somadas.
    const organizador = montar({
      view: anterior,
      capabilities: { papel: 'OWNER', escopado: false, acoes: [] },
      props: { eventId: 'demo', section: 'overview', children: 'CONTEUDO' },
    });
    assert.equal(organizador.type.name, 'LoadingPanel');
    assert.equal(nodes(organizador).some(node => node.props?.['aria-label'] === 'Navegação do evento'), false);
  } finally { navigationHooks.clear(); }
});

test('CL01-B: papel que nao e de organizador cai no shell restrito, e nao no painel', () => {
  try {
    for (const papel of ['VIEWER', 'OPERATOR', 'PAPEL_QUE_O_SERVIDOR_AINDA_NAO_TEM']) {
      const tree = restrito(montar({
        view: VISTA_PRONTA,
        capabilities: { papel, escopado: false, acoes: [] },
        props: { eventId: 'demo', section: 'overview', payload: EVENTO, children: 'CONTEUDO' },
      }));
      assert.equal(tree.props['data-shell'], 'operator-restricted', papel);
      assert.equal(nodes(tree).some(node => node.props?.['aria-label'] === 'Navegação do evento'), false, papel);
    }
    // E o contraste: organizador continua recebendo o painel completo.
    const organizador = montar({
      view: VISTA_PRONTA,
      capabilities: { papel: 'OWNER', escopado: false, acoes: [] },
      props: { eventId: 'demo', section: 'overview', payload: EVENTO, children: 'CONTEUDO' },
    });
    assert.equal(organizador.props['data-shell'], 'panel');
    assert.ok(nodes(organizador).some(node => node.props?.['aria-label'] === 'Navegação do evento'));
  } finally { navigationHooks.clear(); }
});
