import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const tokens = readFileSync(new URL('../app/design-tokens.css', import.meta.url), 'utf8');
const globais = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const acessibilidade = readFileSync(new URL('../app/accessibility.css', import.meta.url), 'utf8');

// Defeito observado em homologacao em 17/12/2026: as bordas de campo, botao
// secundario e cartao selecionavel eram praticamente invisiveis. Medido contra
// as tres superficies em que esses controles aparecem, --color-border (#d9e2ef)
// rende de 1,21:1 a 1,31:1, e a WCAG 2.2 criterio 1.4.11 (Non-text Contrast)
// exige 3:1 para a borda que delimita um componente de interface. Nao e questao
// de gosto: sem a borda o organizador nao distingue o campo do fundo da pagina.

function valorDoToken(nome) {
  const achado = tokens.match(new RegExp(`--${nome}:\\s*(#[0-9a-fA-F]{3,8})\\s*;`, 'u'));
  assert.ok(achado, `token --${nome} nao definido em design-tokens.css`);
  return achado[1];
}

function luminancia(hex) {
  const h = hex.replace('#', '');
  const canais = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const [r, g, b] = canais.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function razao(a, b) {
  const [alto, baixo] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (alto + 0.05) / (baixo + 0.05);
}

// As superficies sobre as quais esses controles sao desenhados hoje.
const superficies = ['color-surface', 'color-surface-subtle', 'color-canvas'];

test('a borda de controle interativo cumpre o minimo de 3:1 da WCAG 1.4.11', () => {
  const borda = valorDoToken('color-border-interactive');
  for (const superficie of superficies) {
    const medida = razao(borda, valorDoToken(superficie));
    assert.ok(
      medida >= 3,
      `${borda} sobre --${superficie} rende ${medida.toFixed(2)}:1, abaixo de 3:1`,
    );
  }
});

// Os nove controles que o organizador realmente aciona. Bordas decorativas de
// contêiner (.card, .metric-card, .event-card, .review-block, .eva-insight,
// .completion-card, .wizard-sidebar, .hero-card, .premium-empty) ficam de fora
// de proposito: a 1.4.11 trata de componente de interface, nao de moldura.
const controles = [
  '.option',
  '.btn-secondary',
  '.input,.select',
  '.profile-option',
  '.subject-area',
  '.choice-card',
  '.pending-toggle',
  '.capability-card',
  '.capability-toggle',
];

test('os controles interativos usam a borda de contraste conferido', () => {
  for (const seletor of controles) {
    const inicio = globais.indexOf(`\n${seletor}{`);
    assert.ok(inicio > 0, `seletor ${seletor} nao encontrado em globals.css`);
    const regra = globais.slice(inicio, globais.indexOf('}', inicio));
    assert.match(
      regra,
      /border:1px solid var\(--color-border-interactive\)/u,
      `${seletor} nao usa --color-border-interactive`,
    );
    // Os dois tokens anteriores reprovam a 1.4.11 em qualquer das superficies.
    assert.doesNotMatch(regra, /border:1px solid var\(--border\)/u, `${seletor} ainda usa --border`);
    assert.doesNotMatch(
      regra,
      /border:1px solid var\(--color-border-strong\)/u,
      `${seletor} ainda usa --color-border-strong`,
    );
  }
});

test('o modo de alto contraste tambem sobrescreve a borda interativa', () => {
  // Sem isto, migrar os controles de --border para o token novo os deixaria de
  // fora do alto contraste: accessibility.css so forcava --border.
  const linhas = acessibilidade
    .split('\n')
    .filter((linha) => linha.trim() === '--color-border-interactive: var(--a11y-high-text) !important;');
  const forcados = acessibilidade
    .split('\n')
    .filter((linha) => linha.trim() === '--border: var(--a11y-high-text) !important;');
  assert.equal(
    linhas.length,
    forcados.length,
    'todo bloco que força --border precisa forçar --color-border-interactive',
  );
  assert.ok(forcados.length >= 2, 'esperava os blocos de alto contraste e de prefers-contrast');
});

test('os campos do painel do evento usam a borda de contraste conferido', () => {
  const painel = readFileSync(new URL('../components/event-admin-dashboard.module.css', import.meta.url), 'utf8');
  const regra = painel.split('\n').find((linha) => linha.startsWith('.page .content :is(input') && linha.includes('border:'));
  assert.ok(regra, 'regra dos campos do painel nao encontrada');
  assert.match(regra, /border: 1px solid var\(--color-border-interactive\)/u);
});
