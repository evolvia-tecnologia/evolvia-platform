import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const area = readFileSync(new URL('../components/participant-area.tsx', import.meta.url), 'utf8');
const estilos = readFileSync(
  new URL('../components/participant-area.module.css', import.meta.url),
  'utf8',
);
const pagina = readFileSync(new URL('../app/participante/page.tsx', import.meta.url), 'utf8');

// Defeito observado em homologacao em 17/12/2026, reconferido em 18/12 na tela:
// ao abrir um evento, a area do participante mostrava dois cabecalhos completos
// empilhados — o branco publico e, logo abaixo, uma barra escura repetindo
// EVOLVIA. Com isso "Area do participante" aparecia quatro vezes na mesma tela:
// no menu do cabecalho, no sobretitulo da pagina, na barra escura e no
// sobretitulo do cartao de conteudo.

test('a pagina que usa a area do participante ja tem cabecalho proprio', () => {
  // E o que torna o segundo cabecalho redundante em vez de necessario: nao ha
  // uso avulso do componente, entao ele nunca precisa fornecer o seu.
  assert.match(pagina, /<PublicSiteHeader current="participante" \/>/u);
  assert.match(pagina, /<ParticipantArea\b/u);
  // O componente e renderizado dentro do main, depois do cabecalho publico.
  const cabecalho = pagina.indexOf('<PublicSiteHeader current="participante" />');
  const principal = pagina.indexOf('<main id="participant-main"');
  const componente = pagina.indexOf('<ParticipantArea');
  assert.ok(cabecalho < principal && principal < componente);
});

test('a area do participante nao monta um segundo cabecalho', () => {
  assert.doesNotMatch(area, /styles\.workspaceHeader/u);
  // A marca nao se repete dentro do conteudo: quem a exibe e o cabecalho publico.
  assert.doesNotMatch(area, /<strong>EVOLVIA<\/strong>/u);
});

test('a regra de estilo do cabecalho removido nao fica orfa', () => {
  // Regra sem uso vira armadilha: alguem a reaproveita e o defeito volta.
  assert.doesNotMatch(estilos, /^\.workspaceHeader\s*\{/mu);
});
