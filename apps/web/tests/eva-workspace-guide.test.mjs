import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(root, '../lib/eva-support-guides.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('shell autenticado mapeia seções para guias EVA existentes', () => {
  assert.equal(mod.evaGuideForWorkspaceSection('overview'), 'overview');
  assert.equal(mod.evaGuideForWorkspaceSection('communication'), 'communication');
  assert.equal(mod.evaGuideForWorkspaceSection('registrations'), 'registrations');
  assert.equal(mod.evaGuideForWorkspaceSection('check-in'), 'desk');
  assert.equal(mod.evaGuideForWorkspaceSection('financial'), 'financial');
  assert.equal(mod.evaGuideForWorkspaceSection('exhibitors'), 'exhibitorCentral');
  assert.equal(mod.evaGuideForWorkspaceSection('caex'), 'caex');
  assert.equal(mod.evaGuideForWorkspaceSection('reports'), 'reports');
  assert.equal(mod.evaGuideForWorkspaceSection('publication'), 'overview');
});
