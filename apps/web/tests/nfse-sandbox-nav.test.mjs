import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workspace = await readFile(new URL('../components/event-workspace.tsx', import.meta.url), 'utf8');

test('menu do organizador coloca reembolsos no Financeiro e homologação fiscal nas Integrações', () => {
  assert.match(workspace, /\/painel\/reembolsos/u);
  assert.match(workspace, /\/painel\/nfse-sandbox/u);
  assert.match(workspace, /function refundsPath/u);
  assert.match(workspace, /function nfseSandboxPath/u);
  assert.match(workspace, /Homologação fiscal/u);
  assert.match(workspace, /Ambiente de testes do recibo/u);
  assert.match(workspace, /Reembolsos/u);
  assert.match(workspace, /hasPayment && <>\s*\n\s*<span className=\{styles\.navGroupLabel\}>Financeiro<\/span>/u);
  assert.match(workspace, /Configurações e integrações/u);
  assert.match(workspace, /hasPayment && <Link[\s\S]*nfse-sandbox/u);
  assert.doesNotMatch(workspace, /NFS-e Sandbox/u);
});
