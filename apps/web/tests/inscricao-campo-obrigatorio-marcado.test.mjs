import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const formulario = readFileSync(
  new URL('../components/public-registration-form.tsx', import.meta.url),
  'utf8',
);
// O marcador saiu deste componente para lib/required-field-mark.ts quando as
// outras telas da ficha — grupo e posto — precisaram dele. O contrato que
// estes casos protegem nao mudou: marcador num lugar so, como no separado.
// Mudou o lugar.
const marcador = readFileSync(
  new URL('../lib/required-field-mark.ts', import.meta.url),
  'utf8',
);

// Observado em homologacao em 18/12/2026, no evento fictricio QA 17-12:
// preenchi tudo menos o CPF e enviei. O formulario recusou, o foco saltou para
// o campo e a mensagem foi "Confira os campos obrigatorios e conclua sua
// inscricao". So que o rotulo do CPF nao tinha marcador nenhum, enquanto
// "Celular / WhatsApp *" e o aceite dos termos tinham. O campo e essencial,
// portanto obrigatorio em qualquer evento da plataforma, e parecia opcional.

test('o marcador de obrigatoriedade sai de um lugar so', () => {
  assert.match(marcador, /export function sufixoObrigatorio\(required: boolean\)/u);
  assert.match(formulario, /from '\.\.\/lib\/required-field-mark'/u);
  assert.doesNotMatch(formulario, /function sufixoObrigatorio\(/u);
  // Montado a mao em cada ramo e como o defeito nasceu: dois lembraram, cinco
  // esqueceram.
  assert.doesNotMatch(formulario, /\{field\.required \? ' \*' : ''\}/u);
});

test('todo rotulo de campo vem seguido do marcador', () => {
  // O defeito era o rotulo aparecer sozinho. Onde {field.label} for conteudo
  // de rotulo, o sufixo tem de vir logo atras.
  const linhas = formulario.split('\n');
  for (const [indice, linha] of linhas.entries()) {
    const ehConteudoDeRotulo = /(>|\/> )\{field\.label\}/u.test(linha);
    if (!ehConteudoDeRotulo) continue;
    assert.match(
      linha,
      /\{field\.label\}\{sufixoObrigatorio\(field\.required\)\}/u,
      `linha ${indice + 1} mostra o rotulo sem marcador: ${linha.trim().slice(0, 90)}`,
    );
  }
});

test('os seis ramos de campo marcam obrigatoriedade', () => {
  // termos, consentimento, texto longo, selecao, caixas e o ramo generico
  // (texto, e-mail, data, numero) — que e onde mora o CPF.
  const usos = formulario.match(/\{field\.label\}\{sufixoObrigatorio\(field\.required\)\}/gu) ?? [];
  assert.equal(usos.length, 6, `esperava 6 ramos marcados, achei ${usos.length}`);
});

test('o rotulo continua sendo o primeiro filho do label', () => {
  // registration-entry-interaction.test.mjs localiza cada campo por
  // children[0] === label. Concatenar o asterisco dentro do rotulo quebra
  // aquele teste — e quebrou, no primeiro CI desta correcao. Por isso o
  // marcador e no separado, e nao parte da string.
  assert.doesNotMatch(formulario, /\$\{label\} \*/u);
  assert.match(marcador, /return required \? ' \*' : '';/u);
});

test('o telefone continua marcando por conta propria', () => {
  assert.match(formulario, /<InternationalPhoneInput[^>]*required=\{field\.required\}/u);
});
