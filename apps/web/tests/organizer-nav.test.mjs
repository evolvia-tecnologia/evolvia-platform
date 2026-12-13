import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
function load(rel) {
  const source = readFileSync(path.join(root, rel), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return outputText;
}

const flowUrl = `data:text/javascript;base64,${Buffer.from(load('../lib/event-flow.ts')).toString('base64')}`;
const routesUrl = `data:text/javascript;base64,${Buffer.from(load('../lib/report-routes.ts')).toString('base64')}`;
const navSource = load('../lib/organizer-nav.ts')
  .replace(/from ['"]\.\/event-flow['"]/u, `from ${JSON.stringify(flowUrl)}`)
  .replace(/from ['"]\.\/report-routes['"]/u, `from ${JSON.stringify(routesUrl)}`);
const mod = await import(`data:text/javascript;base64,${Buffer.from(navSource).toString('base64')}`);

test('árvore hierárquica omite financeiro e científico sem capacidade', () => {
  const groups = mod.buildOrganizerNav({
    eventId: 'demo',
    capabilities: ['registration'],
    format: 'IN_PERSON',
    profileCode: 'CORPORATE_TRAINING',
    isShow: false,
  });
  const ids = groups.map((group) => group.id);
  assert.ok(ids.includes('gestao'));
  assert.ok(ids.includes('relatorios'));
  assert.equal(ids.includes('financeiro'), false);
  assert.equal(ids.includes('planejamento'), false);
  const reportSlugs = groups.find((group) => group.id === 'relatorios').items.map((item) => item.href);
  assert.ok(reportSlugs.some((href) => href.endsWith('/relatorios/visao-geral')));
  assert.equal(reportSlugs.some((href) => href.includes('/relatorios/financeiro')), false);
});

test('relatórios expõem submenus gated e módulos existentes', () => {
  const groups = mod.buildOrganizerNav({
    eventId: 'demo',
    capabilities: ['payment', 'scientific_submission', 'credential', 'communication', 'certificate', 'exhibitor'],
    format: 'HYBRID',
    profileCode: 'SCIENTIFIC_EVENT',
    isShow: false,
  });
  const reports = groups.find((group) => group.id === 'relatorios').items.map((item) => item.label);
  assert.ok(reports.includes('Financeiro'));
  assert.ok(reports.includes('Trabalhos científicos'));
  assert.ok(reports.includes('Comunicação'));
  assert.ok(reports.includes('Cupons e descontos'));
  assert.ok(reports.includes('Exportações'));
});
