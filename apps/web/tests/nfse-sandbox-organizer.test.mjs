import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const organizer = await readFile(new URL('../components/nfse-sandbox-organizer.tsx', import.meta.url), 'utf8');
const css = await readFile(new URL('../components/nfse-sandbox-organizer.module.css', import.meta.url), 'utf8');
const page = await readFile(new URL('../app/eventos/[id]/painel/nfse-sandbox/page.tsx', import.meta.url), 'utf8');
const finance = await readFile(new URL('../app/eventos/[id]/painel/financeiro/page.tsx', import.meta.url), 'utf8');

test('financeiro aponta para a jornada NFS-e Sandbox sem emitir nota na própria tela', () => {
  assert.match(finance, /\/painel\/nfse-sandbox/u);
  assert.match(finance, /NFS-e Sandbox/u);
  assert.match(finance, /emissão fiscal de produção permanece desligada/iu);
  assert.match(finance, /sandboxFiscalTransportAvailable/u);
});

test('página do painel carrega organização e monta o organizador', () => {
  assert.match(page, /NfseSandboxOrganizer/u);
  assert.match(page, /financial-responsibility/u);
  assert.match(page, /organizationId/u);
  assert.match(page, /section="financial"/u);
});

test('estados de carregamento, vazio e erro ficam anunciados', () => {
  assert.match(organizer, /role="status"/u);
  assert.match(organizer, /role="alert"/u);
  assert.match(organizer, /Carregando recibos fiscais/u);
  assert.match(organizer, /Nenhum recibo pago elegível/u);
});

test('painel aciona prévia, preparação, autorização, processamento e conciliação', () => {
  assert.match(organizer, /nfse-draft/u);
  assert.match(organizer, /nfse-sandbox\/preparation/u);
  assert.match(organizer, /nfse-sandbox\/emission\/authorization/u);
  assert.match(organizer, /nfse-sandbox\/emission\/processing/u);
  assert.match(organizer, /nfse-sandbox\/emission\/reconciliation/u);
  assert.match(organizer, /confirmation: 'EMITIR_NFSE'/u);
  assert.match(organizer, /environment: 'SANDBOX'/u);
  assert.match(organizer, /provider: 'enotas'/u);
  assert.doesNotMatch(organizer, /environment: 'PRODUCTION'/u);
  assert.match(organizer, /Produção permanece desligada/u);
});

test('lista e ações usam controles nativos e o breakpoint de 700px', () => {
  assert.match(organizer, /type="radio"/u);
  assert.match(organizer, /type="submit"/u);
  assert.match(organizer, /type="button"/u);
  assert.match(css, /max-width: 700px/u);
  assert.match(css, /:focus-visible/u);
  assert.match(css, /overflow-x: auto/u);
  assert.doesNotMatch(organizer, /localStorage|sessionStorage|document\.cookie/u);
});

test('503 de transporte vira orientação fail-closed', () => {
  assert.match(organizer, /status === 503/u);
  assert.match(organizer, /Homologação fiscal indisponível/u);
  assert.match(organizer, /transportAvailable/u);
  // Após a prévia, sem transporte armado a UI não dispara preparação/emissão.
  assert.match(organizer, /selected\.draftReady\) && page !== null && !page\.transportAvailable/u);
});
