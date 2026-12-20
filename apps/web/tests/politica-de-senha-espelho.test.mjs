import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Observado em 19/12/2026, em parecer de terceiro sobre a tela de redefinicao.
// O servidor (apps/api/src/password-policy.ts) exige cinco coisas: 8
// caracteres, maiuscula, numero, simbolo e no maximo 72 bytes UTF-8, que e
// onde o bcrypt corta. A tela validava duas, e as duas erradas: minimo 8 e
// maximo 256 caracteres.
//
// Em link de uso unico, cada recusa depois do envio e uma tentativa gasta com
// uma regra que ninguem mostrou — e quem esta ali ja esta sem acesso a conta.

const politicaApi = readFileSync(
  new URL('../../api/src/password-policy.ts', import.meta.url),
  'utf8',
);
const politicaWeb = readFileSync(new URL('../lib/password-policy.ts', import.meta.url), 'utf8');
const cadastro = readFileSync(new URL('../app/cadastro/page.tsx', import.meta.url), 'utf8');
const redefinicao = readFileSync(new URL('../app/redefinir-senha/page.tsx', import.meta.url), 'utf8');

function extrairPolitica(fonte) {
  return {
    minimo: fonte.match(/PASSWORD_MIN_LENGTH = (\d+)/u)?.[1],
    bytes: fonte.match(/PASSWORD_MAX_BCRYPT_BYTES = (\d+)/u)?.[1],
    maiuscula: fonte.match(/UPPERCASE_PATTERN = (\/.*\/u)/u)?.[1],
    numero: fonte.match(/NUMBER_PATTERN = (\/.*\/u)/u)?.[1],
    simbolo: fonte.match(/SYMBOL_PATTERN = (\/.*\/u)/u)?.[1],
  };
}

const servidor = extrairPolitica(politicaApi);

test('o espelho do web nao pode divergir do servidor', () => {
  const web = extrairPolitica(politicaWeb);
  for (const chave of Object.keys(servidor)) {
    assert.ok(servidor[chave], `nao achei ${chave} no servidor`);
    assert.equal(web[chave], servidor[chave], `${chave} divergiu entre lib/password-policy.ts e o servidor`);
  }
});

test('a copia que ainda vive no cadastro tambem nao pode divergir', () => {
  // O cadastro nasceu com a politica embutida. Unificar exige reescrever o
  // arquivo inteiro, o que fica para PR propria; ate la, esta guarda impede
  // que as duas copias sigam caminhos diferentes do servidor.
  const copia = extrairPolitica(cadastro);
  for (const chave of Object.keys(servidor)) {
    assert.equal(copia[chave], servidor[chave], `${chave} divergiu entre o cadastro e o servidor`);
  }
});

test('os cinco requisitos do servidor reprovam o que a tela deixava passar', () => {
  const { maiuscula, numero, simbolo, minimo, bytes } = extrairPolitica(politicaWeb);
  const regex = (literal) => new RegExp(literal.slice(1, -2), 'u');
  const forte = (valor) => Array.from(valor).length >= Number(minimo)
    && regex(maiuscula).test(valor)
    && regex(numero).test(valor)
    && regex(simbolo).test(valor)
    && valor.length > 0
    && new TextEncoder().encode(valor).length <= Number(bytes);

  // O caso do parecer: passava na tela, era recusado no servidor.
  assert.equal(forte('trocadeacesso1'), false, 'sem maiuscula e sem simbolo nao pode passar');
  assert.equal(forte('Trocadeacesso1'), false, 'sem simbolo nao pode passar');
  assert.equal(forte('Troca1!'), false, 'com menos de 8 caracteres nao pode passar');
  // Frase longa: o campo anunciava 256 caracteres, o bcrypt corta em 72 bytes.
  assert.equal(forte(`Frase${' comprida'.repeat(12)}1!`), false, 'acima de 72 bytes nao pode passar');
  assert.equal(forte('TrocaSegura2026!'), true, 'o que cumpre os cinco requisitos precisa passar');
});

test('a tela de redefinicao usa o espelho, sem copia propria', () => {
  assert.match(redefinicao, /from '\.\.\/\.\.\/lib\/password-policy'/u);
  assert.match(redefinicao, /getPasswordChecks\(senha\)/u);
  for (const padrao of [/UPPERCASE_PATTERN =/u, /NUMBER_PATTERN =/u, /SYMBOL_PATTERN =/u]) {
    assert.doesNotMatch(redefinicao, padrao, 'a tela nao pode redefinir a politica por conta propria');
  }
});

test('a tela parou de prometer limite que o servidor nao aceita', () => {
  // O erro anunciava 256 caracteres e o placeholder dizia "Pelo menos 8
  // caracteres". As duas afirmacoes estavam erradas.
  assert.doesNotMatch(redefinicao, /no máximo \$\{SENHA_MAX_LENGTH\} caracteres/u);
  assert.doesNotMatch(redefinicao, /placeholder="Pelo menos 8 caracteres"/u);
  // E os requisitos aparecem antes de enviar, nao depois da recusa.
  assert.match(redefinicao, /requisitos atendidos/u);
  assert.match(redefinicao, /aria-live="polite"/u);
});
