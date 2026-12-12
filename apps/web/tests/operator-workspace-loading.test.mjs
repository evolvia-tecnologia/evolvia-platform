import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../components/event-workspace.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

/**
 * Matriz do DESPACHO por papel. Cada linha e um estado da consulta de
 * capacidades e a moldura que ele tem de produzir.
 *
 * As tres primeiras linhas sao as originais. As quatro ultimas entraram com o
 * CL01-B e prendem o portao POSITIVO de organizador: antes o componente
 * perguntava `isPapelOperadorRestrito`, isto e, so por OPERATOR — e VIEWER, ou
 * qualquer papel que o servidor venha a ter, caia no painel inteiro de
 * organizador. Nenhuma assercao foi afrouxada; o conjunto so ficou maior.
 */
test('painel aguarda capacidades e mantém o menu fechado se a consulta falhar', () => {
  const payload = { event: { id: 'evt', name: 'Teste', organization: { name: 'Org' } } };
  for (const [state, expected] of [
    [undefined, 'LoadingPanel'], [null, 'ClosedPanel'], [{ papel: 'OPERATOR' }, 'RestrictedOperatorFrame'],
    // Resposta sem papel utilizavel: falha fechada, nunca painel.
    [{}, 'ClosedPanel'], [{ papel: '' }, 'ClosedPanel'], [{ papel: null }, 'ClosedPanel'],
    // Deny-by-default: quem nao e organizador recebe a moldura restrita.
    [{ papel: 'VIEWER' }, 'RestrictedOperatorFrame'],
    [{ papel: 'PAPEL_QUE_O_SERVIDOR_AINDA_NAO_TEM' }, 'RestrictedOperatorFrame'],
  ]) {
    let index = 0;
    const modules = {
      react: {
        createContext: (value) => ({
          Provider: (props) => props.children,
          $_value: value,
        }),
        useContext: (ctx) => ctx?.$_value ?? { capabilities: [] },
        useRef: () => ({ current: null }), useEffect: () => {},
        useState: initial => {
          const value = typeof initial === 'function' ? initial() : initial;
          return [index++ === 4 && state !== undefined ? state : value, () => {}];
        },
      },
      'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol.for('fragment') },
      'next/link': (props) => ({ type: 'a', props }),
      'next/navigation': { useRouter: () => ({}), usePathname: () => '/painel' },
      '../lib/api': { api: async () => ({}), ApiError: class ApiError extends Error {}, getToken: () => 'qa' },
      '../lib/event-flow': {
        acceptWorkspacePayload: view => view,
        buildEventFlow: () => [],
        eventDateReviewHref: () => '#',
        eventFormatReviewHref: () => '#',
        eventLocationReviewHref: () => '#',
        initialWorkspaceView: eventId => ({ eventId }),
        rejectWorkspaceLoad: view => view,
        replaceWorkspaceEvent: view => view,
        showsCertificateNavigation: () => false,
        showsCommunicationNavigation: () => false,
        showsEntertainmentNavigation: () => false,
        showsExhibitorNavigation: () => false,
        showsPaymentNavigation: () => false,
        showsScientificNavigation: () => false,
        showsScientificProgramNavigation: () => false,
        showsScientificWorksNavigation: () => false,
        showsTransmissionNavigation: () => false,
        visibleWorkspacePayload: () => payload,
        workspaceShell: () => 'ready',
      },
      '../lib/event-status-labels': { eventStatusLabel: (status) => status },
      '../lib/operator-journey': { identidadeDoEvento: () => ({}) },
      // O componente pergunta pelo portao positivo. Espelhar o conjunto aqui e
      // aceitavel porque `isPapelOrganizador` tem teste proprio, sobre a lib de
      // verdade, em operator-workspace-nav.test.mjs — OWNER/ADMIN/MANAGER
      // verdadeiros, OPERATOR e VIEWER falsos.
      '../lib/operator-workspace-nav': {
        isPapelOrganizador: role => ['OWNER', 'ADMIN', 'MANAGER'].includes(role),
        linksDoOperadorRestrito: () => [],
        secaoPermitidaAoOperador: () => true,
      },
      './event-admin-dashboard.module.css': {},
      './accessibility-panel': () => null,
    };
    const exports = {};
    runInNewContext(compiled, { exports, require: name => modules[name] ?? {} });
    const result = exports.default({ eventId: 'evt', section: 'overview', payload, children: null });
    assert.equal(result.type.name, expected);
  }
});
