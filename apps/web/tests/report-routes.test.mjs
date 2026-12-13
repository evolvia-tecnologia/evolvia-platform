import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(root, '../lib/report-routes.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('catálogo de relatórios permanece em /relatorios sem redirect de gestão', () => {
  const slugs = mod.REPORT_ROUTE_DEFS.map((item) => item.slug);
  for (const required of [
    'visao-geral', 'inscricoes', 'perfil', 'cientifico', 'financeiro', 'cupons', 'cortesias',
    'avaliacoes-cientificas', 'avaliacoes-satisfacao', 'credenciamento', 'credenciais',
    'controle-acesso', 'visitas', 'comunicacao', 'certificados', 'expositores', 'exportacoes',
  ]) {
    assert.ok(slugs.includes(required), required);
  }
  assert.equal(mod.REPORT_ROUTE_DEFS.some((item) => item.kind === 'module'), false);
  assert.equal(mod.reportRouteBySlug('cupons').kind, 'benefits');
  assert.equal(mod.reportRouteBySlug('credenciais').focus, 'credentials');
  assert.deepEqual(mod.reportRouteBySlug('credenciais').sectionIds, ['credentials']);
  assert.equal(mod.reportRouteBySlug('credenciamento').focus, 'attendance');
  assert.equal(mod.reportsHubHref('evt'), '/eventos/evt/painel/relatorios/visao-geral');
  assert.equal(mod.slugForReportSection('payment'), 'financeiro');
  assert.equal(mod.slugForReportSection('credentials'), 'credenciais');
});
