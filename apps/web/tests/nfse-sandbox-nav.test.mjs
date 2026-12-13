import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [workspace, organizerNav] = await Promise.all([
  readFile(new URL('../components/event-workspace.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../lib/organizer-nav.ts', import.meta.url), 'utf8'),
]);

test('menu do organizador coloca reembolsos no Financeiro e homologação fiscal nas Integrações', () => {
  assert.match(organizerNav, /\/painel\/reembolsos/u);
  assert.match(organizerNav, /\/painel\/nfse-sandbox/u);
  assert.match(organizerNav, /Homologação fiscal/u);
  assert.match(organizerNav, /Ambiente de testes do recibo/u);
  assert.match(organizerNav, /Reembolsos/u);
  assert.match(organizerNav, /label: 'Financeiro'/u);
  assert.match(organizerNav, /label: 'Configurações e integrações'/u);
  assert.match(organizerNav, /id: 'nfse'/u);
  assert.match(workspace, /OrganizerSideNav/u);
  assert.doesNotMatch(organizerNav, /NFS-e Sandbox/u);
});
