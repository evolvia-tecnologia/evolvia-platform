import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(root, '../lib/desk-routes.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const css = readFileSync(path.join(root, '../components/event-admin-dashboard.module.css'), 'utf8');
const modePage = readFileSync(path.join(root, '../app/eventos/[id]/painel/check-in/[modo]/page.tsx'), 'utf8');

test('rotas dedicadas do posto mapeiam slug ↔ modo sem inventar capacidade', () => {
  assert.equal(mod.deskModeFromSlug('leitor'), 'reader');
  assert.equal(mod.deskModeFromSlug('etiquetas'), 'labels');
  assert.equal(mod.deskModeFromSlug('impressao'), 'print');
  assert.equal(mod.deskModeFromSlug('totens'), 'kiosk');
  assert.equal(mod.deskHref('demo', 'reader'), '/eventos/demo/painel/check-in/leitor');
  assert.equal(mod.DESK_HASH_MODE['#leitor'], 'reader');
  assert.match(modePage, /deskModeFromSlug/u);
  assert.match(modePage, /initialMode=\{mode\}/u);
});

test('submenu recolhido não permanece visível por display:flex', () => {
  assert.match(css, /\.navTreePanel\[hidden\]\s*\{\s*display:\s*none\s*!important;/u);
});
