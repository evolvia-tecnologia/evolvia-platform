import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const painel = readFileSync(new URL('../components/accessibility-panel.tsx', import.meta.url), 'utf8');
const estilos = readFileSync(
  new URL('../components/accessibility-panel.module.css', import.meta.url),
  'utf8',
);

// Defeito observado em homologacao em 17/12/2026: a pilula "Acessibilidade"
// e fixa no canto inferior esquerdo e cobria os links do rodape publico. O
// controle precisa continuar fixo — e um atalho de acessibilidade, tem de
// estar sempre alcancavel — entao quem cede espaco e o documento.

test('a variante flutuante se identifica no DOM', () => {
  // Sem distinguir flutuante de embutida nao da para reservar espaco so onde
  // o controle de fato flutua: a embutida vive no cabecalho do painel.
  assert.match(painel, /data-a11y-chrome=\{inline \? 'inline' : 'floating'\}/u);
});

test('o documento reserva o espaco ocupado pelo controle flutuante', () => {
  const regra = estilos.slice(estilos.indexOf('[data-a11y-chrome="floating"]'));
  assert.ok(regra.length > 0, 'nenhuma regra condicionada a variante flutuante');
  const bloco = regra.slice(0, regra.indexOf('}') + 1);
  assert.match(bloco, /padding-bottom:/u);
  // A altura minima de alvo de toque e o piso do espaco a reservar.
  assert.match(bloco, /var\(--space-44\)/u);
  // Em telas com recorte, o rodape do aparelho entra na conta.
  assert.match(bloco, /env\(safe-area-inset-bottom/u);
});

test('a reserva nao sobra nas telas que embutem o controle no painel', () => {
  const regra = estilos.slice(estilos.indexOf('[data-a11y-chrome="floating"]'));
  const bloco = regra.slice(0, regra.indexOf('{'));
  // O painel ja esconde a variante flutuante; reservar espaco para um controle
  // invisivel deixaria uma faixa morta no fim de toda tela administrativa.
  assert.match(bloco, /:not\(:has\(\[data-shell="panel"\]\)\)/u);
});
