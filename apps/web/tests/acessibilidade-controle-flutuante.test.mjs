import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const painel = readFileSync(new URL('../components/accessibility-panel.tsx', import.meta.url), 'utf8');
const acessibilidade = readFileSync(new URL('../app/accessibility.css', import.meta.url), 'utf8');
const modulo = readFileSync(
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
  const inicio = acessibilidade.indexOf('body:has([data-a11y-chrome="floating"])');
  assert.ok(inicio > 0, 'nenhuma regra condicionada a variante flutuante');
  const bloco = acessibilidade.slice(inicio, acessibilidade.indexOf('}', inicio) + 1);
  assert.match(bloco, /padding-bottom:/u);
  // A altura minima de alvo de toque e o piso do espaco a reservar.
  assert.match(bloco, /var\(--space-44\)/u);
  // Em telas com recorte, o rodape do aparelho entra na conta.
  assert.match(bloco, /env\(safe-area-inset-bottom/u);
  // O painel ja esconde a variante flutuante; reservar espaco para um controle
  // invisivel deixaria uma faixa morta no fim de toda tela administrativa.
  assert.match(bloco, /:not\(:has\(\[data-shell="panel"\]\)\)/u);
});

test('a reserva nao mora no modulo CSS, que exige seletor puro', () => {
  // Next.js recusa regra de nivel superior sem classe local num .module.css, e
  // o sujeito desta regra e o body. Todas as regras :global() do repositorio
  // trazem classe local por esse motivo; esta nao teria como trazer.
  assert.doesNotMatch(modulo, /padding-bottom:\s*calc\(var\(--space-44\)/u);
  for (const linha of modulo.split('\n')) {
    const corte = linha.trim();
    if (!corte.startsWith(':global(')) continue;
    assert.match(corte, /\)\s*\.[A-Za-z]/u, `regra :global sem classe local: ${corte.slice(0, 80)}`);
  }
});
