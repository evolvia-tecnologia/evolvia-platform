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

test('configuração do evento não compete com configuração do posto', () => {
  const groups = mod.buildOrganizerNav({
    eventId: 'demo',
    capabilities: ['credential', 'registration', 'material_delivery'],
    format: 'IN_PERSON',
    profileCode: 'CORPORATE_TRAINING',
    isShow: false,
  });
  const items = groups.flatMap((group) => group.items);
  const byId = Object.fromEntries(items.map((item) => [item.id, item]));
  const deskCfg = '/eventos/demo/painel/check-in/configuracao';
  const foundation = '/eventos/demo/configuracao?review=foundation';
  const identity = '/eventos/demo/configuracao?review=foundation&step=identity';
  assert.equal(byId.foundation.match(deskCfg), false);
  assert.equal(byId.foundation.match(foundation), true);
  assert.equal(byId['foundation-identity'].match(identity), true);
  assert.equal(byId['foundation-identity'].match(foundation), false);
  assert.equal(byId['desk-labels'].match(deskCfg), true);
  assert.equal(byId['check-in'].href.endsWith('/painel/check-in/busca'), true);
  assert.equal(byId['check-in'].match('/eventos/demo/painel/check-in/busca'), true);
  assert.ok(items.some((item) => item.id === 'desk-register'));
  assert.ok(items.some((item) => item.id === 'desk-kit'));
});

test('posto omite kits e nova inscrição sem capacidade', () => {
  const groups = mod.buildOrganizerNav({
    eventId: 'demo',
    capabilities: ['credential'],
    format: 'IN_PERSON',
    profileCode: 'CORPORATE_TRAINING',
    isShow: false,
  });
  const ids = groups.find((group) => group.id === 'operacao').items.map((item) => item.id);
  assert.ok(ids.includes('check-in'));
  assert.equal(ids.includes('desk-register'), false);
  assert.equal(ids.includes('desk-kit'), false);
});

test('relatórios mostram um único destino para Visão consolidada', () => {
  const groups = mod.buildOrganizerNav({
    eventId: 'demo',
    capabilities: ['registration', 'credential'],
    profileCode: 'SCIENTIFIC_EVENT',
    isShow: false,
  });
  const reports = groups.find((group) => group.id === 'relatorios');
  const links = [reports.hub, ...reports.items].filter(Boolean);
  assert.equal(links.filter((link) => link.href.endsWith('/relatorios/visao-geral')).length, 1);
});
