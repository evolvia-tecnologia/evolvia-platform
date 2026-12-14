import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [hub, css, dashboard, page, catalog, controller] = await Promise.all([
  readFile(new URL('../components/integrations-hub.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../components/integrations-hub.module.css', import.meta.url), 'utf8'),
  readFile(new URL('../components/event-admin-dashboard.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../app/eventos/[id]/painel/integracoes/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../../api/src/integrations-catalog.ts', import.meta.url), 'utf8'),
  readFile(new URL('../../api/src/event-integrations.controller.ts', import.meta.url), 'utf8'),
]);

test('rota autenticada do painel consome o catálogo da API', () => {
  assert.match(page, /section="integrations"/u);
  assert.match(page, /IntegracoesDoEventoPage/u);
  assert.match(hub, /api<IntegrationsPayload>\(`\/events\/\$\{eventId\}\/integrations`\)/u);
  assert.match(controller, /@Controller\('events\/:eventId\/integrations'\)/u);
  assert.doesNotMatch(hub, /INTEGRATION_CATALOG|evolvia_public_api|memberkit/u);
  assert.match(catalog, /export const INTEGRATION_CATALOG/u);
});

test('navegação do painel aponta para a rota real sem CTA de conexão', async () => {
  const [workspace, organizerNav] = await Promise.all([
    readFile(new URL('../components/event-workspace.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../lib/organizer-nav.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(organizerNav, /\/painel\/integracoes/u);
  assert.match(organizerNav, /label: 'Integrações'/u);
  assert.match(workspace, /OrganizerSideNav/u);
  assert.match(workspace, /section === 'integrations'|sectionLabels/u);
  assert.match(dashboard, /Ver catálogo de integrações/u);
  assert.doesNotMatch(hub, /Conectar/u);
  assert.doesNotMatch(dashboard, /Conectar/u);
  assert.doesNotMatch(workspace, /Conectar/u);
  assert.doesNotMatch(page, /Conectar/u);
});

test('busca por objetivo e detalhes locais reduzem texto sem prometer conexão', () => {
  assert.match(hub, /htmlFor="integrations-search"/u);
  assert.match(hub, /payload\.objectives\?\.map/u);
  assert.match(hub, /item\.objectives\?\.some/u);
  assert.match(hub, /item\.recipes\?\.flatMap/u);
  assert.match(hub, /integrations-category/u);
  assert.match(hub, /integrations-objective/u);
  assert.match(hub, /integrations-availability/u);
  assert.match(hub, /Disponíveis agora/u);
  assert.match(hub, /disponível\(is\) neste evento/u);
  assert.match(hub, /AVAILABILITY_RANK/u);
  assert.match(hub, /aria-expanded=\{expanded\}/u);
  assert.match(hub, /integration-detail-\$\{item\.code\}/u);
  assert.match(hub, /\{expanded && <div/u);
  assert.match(hub, /Possibilidades previstas/u);
  assert.match(hub, /role="status" aria-live="polite"/u);
  assert.match(hub, /Limpar filtros/u);
  assert.match(hub, /NFS-e exige regras do município/u);
  assert.match(hub, /item\.foundation/u);
  assert.match(hub, /disabled=\{busy \|\| rows === null\}/u);
  assert.doesNotMatch(hub, /setNotice\('Preparação registrada/u);
  assert.match(hub, /Registrar preparação/u);
  assert.match(hub, /Atualizar preparação/u);
  assert.match(hub, /Consultando preparações deste evento/u);
  assert.match(hub, /Preparação concluída\. Nenhum dado é enviado ao provedor/u);
  assert.match(hub, /Confirmar retirada/u);
  assert.match(hub, /Nenhum dado é enviado ao provedor/u);
  assert.match(hub, /integrations\/preparations/u);
  assert.match(hub, /Criar endpoint/u);
  assert.match(hub, /Endpoint ativo não comprova entrega validada/u);
  assert.match(hub, /lastUsedAt/u);
  assert.match(hub, /Último uso em|Ainda sem uso registrado/u);
  assert.match(hub, /Diagnóstico somente leitura/u);
  assert.match(hub, /Emitir chave/u);
  assert.match(hub, /Copiar trecho/u);
  assert.match(hub, /Copiar segredo/u);
  assert.match(hub, /Copiar chave/u);
  assert.match(hub, /refreshToken/u);
  assert.match(hub, /Desativar/u);
  assert.match(hub, /Revogar/u);
  assert.match(hub, /readOnly/u);
  assert.doesNotMatch(hub, /<section className=\{styles\.eva\}/u);
  assert.doesNotMatch(hub, /Conectar|Adicionar/u);
});

test('estados usam texto, teclado, alvo de 44px e reflow em 320px', () => {
  assert.match(hub, /availabilityLabel/u);
  assert.match(css, /min-height: var\(--space-44\)/u);
  assert.match(css, /outline: 3px solid var\(--color-focus-on-light\)/u);
  assert.match(css, /@media \(max-width: 320px\)/u);
  assert.match(css, /@media \(max-width: 700px\)/u);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u);
  assert.match(css, /@media \(forced-colors: active\)/u);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/iu);
  assert.doesNotMatch(hub, /<iframe|<script/u);
  assert.doesNotMatch(hub, /https?:\/\/|\.png|\.svg/u);
});

test('hub recebe categorias, objetivos e disponibilidade da API', () => {
  assert.match(hub, /payload\.categories\.map/u);
  assert.match(hub, /payload\.objectives\?\.map/u);
  assert.match(hub, /payload\.items\.filter/u);
  assert.match(hub, /item\.availabilityLabel/u);
  assert.doesNotMatch(hub, /HubSpot|Mailchimp|MemberKit|Ploomes/u);
  // Asaas has a read-only diagnostic; its catalogue card still comes from the API.
  assert.match(hub, /payload\.asaas && <section/u);
  assert.match(hub, /\{payload\.asaas\.message\}/u);
  assert.match(hub, /não comprova criação de cobrança, pagamento ou recebimento de webhook/u);
  assert.doesNotMatch(hub, /availability:\s*['"]READY['"]|code:\s*['"]asaas['"]/u);
});

