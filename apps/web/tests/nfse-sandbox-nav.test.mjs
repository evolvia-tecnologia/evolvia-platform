import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const workspace = await readFile(new URL('../components/event-workspace.tsx', import.meta.url), 'utf8');

test('menu do organizador expõe reembolsos e NFS-e Sandbox ao lado do financeiro', () => {
  assert.match(workspace, /\/painel\/reembolsos/u);
  assert.match(workspace, /\/painel\/nfse-sandbox/u);
  assert.match(workspace, /function refundsPath/u);
  assert.match(workspace, /function nfseSandboxPath/u);
  assert.match(workspace, /NFS-e Sandbox/u);
  assert.match(workspace, /Reembolsos/u);
});
