import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const formulario = readFileSync(
  new URL('../components/public-registration-form.tsx', import.meta.url),
  'utf8',
);

// Observado em homologacao em 18/12/2026, no evento fictricio QA 17-12:
// preenchi tudo menos o CPF e enviei. O formulario recusou, o foco saltou para
// o campo e a mensagem foi "Confira os campos obrigatorios e conclua sua
// inscricao". So que o rotulo do CPF nao tinha marcador nenhum, enquanto
// "Celular / WhatsApp *" e o aceite dos termos tinham. O campo e essencial,
// portanto obrigatorio em qualquer evento da plataforma, e parecia opcional.

test('o marcador de obrigatoriedade sai de um lugar so', () => {
  assert.match(formulario, /function marcaObrigatorio\(label: string, required: boolean\)/u);
  // Marcador montado a mao em cada ramo e como o defeito nasceu: dois ramos
  // lembraram, cinco esqueceram.
  assert.doesNotMatch(formulario, /\{field\.required \? ' \*' : ''\}/u);
});

test('nenhum rotulo de campo escapa do marcador', () => {
  // field.label cru ainda e legitimo em dois lugares: na mensagem de erro
  // (template literal) e como prop do componente de telefone, que monta o
  // proprio rotulo. O que nao pode e aparecer como conteudo de rotulo, que e
  // onde o defeito morava.
  const linhas = formulario.split('\n');
  for (const [indice, linha] of linhas.entries()) {
    if (!/>\{field\.label\}|\/> \{field\.label\}/u.test(linha)) continue;
    assert.fail(`linha ${indice + 1} usa {field.label} cru como rotulo: ${linha.trim().slice(0, 90)}`);
  }
  // E os dois usos legitimos seguem de pe.
  assert.match(formulario, /setError\(`\$\{field\.label\}: \$\{problem\}`\)/u);
  assert.match(formulario, /label=\{field\.label\}/u);
});

test('os seis ramos de campo passam pelo marcador', () => {
  // termos, consentimento, texto longo, selecao, caixas e o ramo generico
  // (texto, e-mail, data, numero) — que e onde mora o CPF.
  const usos = formulario.match(/marcaObrigatorio\(field\.label, field\.required\)/gu) ?? [];
  assert.equal(usos.length, 6, `esperava 6 ramos marcados, achei ${usos.length}`);
});

test('o telefone continua marcando por conta propria', () => {
  // InternationalPhoneInput recebe required e monta o proprio rotulo; era um
  // dos dois unicos campos que acertavam antes desta correcao.
  assert.match(formulario, /<InternationalPhoneInput[^>]*required=\{field\.required\}/u);
});
