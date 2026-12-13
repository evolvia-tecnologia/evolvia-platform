import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [guides, widget, help, registration, participant, desk, kiosk, invitation, access, financial, helpLayout, helpIndex, helpArticle, account, workspace, caex, certificate] = await Promise.all([
  '../lib/eva-support-guides.ts',
  '../components/eva-screen-support.tsx',
  '../components/scientific-eva-help.tsx',
  '../components/public-registration-form.tsx',
  '../components/participant-area.tsx',
  '../components/event-desk.tsx',
  '../components/self-service-kiosk.tsx',
  '../app/convites/cientificos/[token]/page.tsx',
  '../app/acesso/page.tsx',
  '../app/eventos/[id]/painel/financeiro/page.tsx',
  '../app/ajuda/layout.tsx',
  '../app/ajuda/page.tsx',
  '../components/public-help-article.tsx',
  '../app/participante/page.tsx',
  '../components/event-workspace.tsx',
  '../components/exhibitor-caex.tsx',
  '../components/event-certificate.tsx',
].map((path) => readFile(new URL(path, import.meta.url), 'utf8')));

test('a ajuda da EVA permanece local e não encaminha dados para fora', () => {
  assert.match(help, /não envia dados pessoais, documentos ou segredos para fora do Evolvia/u);
  assert.doesNotMatch(help, /eva-support-guides/u);
  assert.doesNotMatch(`${guides}\n${widget}\n${help}`, /fetch\(|openai|anthropic|api\.openai|https?:\/\//iu);
  for (const guide of ['participant', 'registration', 'kiosk', 'desk', 'registrations', 'help', 'invitation', 'access', 'financial', 'overview', 'communication', 'exhibitorCentral', 'caex', 'reports']) {
    assert.match(guides, new RegExp(`${guide}:`, 'u'));
  }
});

test('cada perfil de apoio abre a mesma EVA, sem outro componente', () => {
  const mounts = [
    [registration, 'registration'],
    [participant, 'participant'],
    [account, 'participant'],
    [kiosk, 'kiosk'],
    [invitation, 'invitation'],
    [access, 'access'],
    [financial, 'financial'],
    [helpLayout, 'help'],
  ];
  for (const [source, guide] of mounts) {
    const found = source.match(new RegExp(`<EvaScreenSupport guide="${guide}"`, 'gu')) ?? [];
    assert.equal(found.length, 1, guide);
  }

  // Credenciamento: EVA contextual por modo (URL), reutilizando o mesmo componente.
  assert.match(desk, /EvaScreenSupport guide=\{evaGuideForDeskMode\(mode\)\}/u);
  assert.match(guides, /export function evaGuideForDeskMode/u);
  assert.match(guides, /deskReader:/u);
  assert.match(guides, /deskLabels:/u);
  assert.match(guides, /deskPrint:/u);

  // Shell autenticado concentra overview/comunicação/inscrições/expositor/relatórios.
  // CAEX fica fora do shell e mantém montagem local; científico/certificados usam ScientificEvaHelp.
  assert.match(workspace, /EvaScreenSupport guide=\{evaGuideForWorkspaceSection\(section, reportSlug, deskMode\)\}/u);
  assert.match(workspace, /section !== 'scientific'/u);
  assert.match(workspace, /section !== 'certificates'/u);
  assert.match(caex, /<EvaScreenSupport guide="caex"/u);
  assert.match(certificate, /ScientificEvaHelp/u);
  assert.match(guides, /evaGuideForWorkspaceSection/u);
  assert.match(guides, /case 'registrations':\s*return 'registrations'/u);
  assert.match(guides, /case 'communication':\s*return 'communication'/u);
  assert.match(guides, /case 'overview':\s*return 'overview'/u);
  assert.match(guides, /case 'exhibitors':\s*return 'exhibitorCentral'/u);
  assert.match(guides, /case 'caex':\s*return 'caex'/u);
  assert.match(guides, /if \(section === 'reports'\) \{\s*return evaGuideForReportSlug\(reportSlug\);/u);
  assert.match(guides, /export function evaGuideForReportSlug/u);

  assert.doesNotMatch(helpIndex, /EvaScreenSupport/u);
  assert.doesNotMatch(helpArticle, /EvaScreenSupport/u);
  assert.match(guides, /Na aba Escrever, o botão Salvar rascunho fica abaixo da mensagem/u);
  assert.match(guides, /Nesta tela, o envio não está disponível/u);
  assert.match(widget, /ScientificEvaHelp/u);
  assert.doesNotMatch(widget, /fetch\(/u);
});
