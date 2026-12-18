import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const builder = readFileSync(new URL('../components/registration-form-builder.tsx', import.meta.url), 'utf8');

// Impasse observado em homologacao em 17/12/2026, com o evento publicado e a
// inscricao aberta: numa ficha nova, "Salvar rascunho" nascia desabilitado
// (nada havia sido alterado) e "Preservar versao para testes" tambem, porque
// exige revisao >= 1. O organizador que aceitasse a ficha padrao de 7 campos —
// o caminho natural, ja que ela vem completa — nao conseguia clicar em nenhum
// dos dois, e a inscricao publica nunca abria. A pagina do evento mostrava
// "Quero me inscrever" e a de inscricao respondia que os termos faltavam.
// So escapava do impasse quem por acaso editasse alguma coisa.

test('a primeira versao da ficha padrao pode ser salva sem edicao artificial', () => {
  const salvar = builder.slice(
    builder.indexOf('CAMPOS DA FICHA'),
    builder.indexOf('Adicionar campos do catálogo'),
  );
  assert.ok(salvar.length > 0, 'cabecalho dos campos da ficha nao encontrado');
  assert.match(salvar, /disabled=\{\(!dirty && payload\.form\.revision >= 1\) \|\| Boolean\(saving\)\}/u);
  // O guard antigo travava a ficha intocada; se voltar, o impasse volta junto.
  assert.doesNotMatch(salvar, /disabled=\{!dirty \|\| Boolean\(saving\)\}/u);
});

test('a previa explica por que preservar ainda esta bloqueado numa ficha nova', () => {
  assert.match(builder, /!dirty && payload\.form\.revision < 1 && <small>/u);
  assert.match(builder, /Salve o rascunho uma vez para preservar a primeira versão/u);
});
