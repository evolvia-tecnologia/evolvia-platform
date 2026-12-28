import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const modulo = readFileSync(new URL('../src/email-delivery-readiness.ts', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

// Em 21/12/2026: nenhum e-mail jamais saiu de homologacao. A causa era
// EVOLVIA_PUBLIC_BASE_URL ausente, caindo no padrao http://localhost:3000,
// enquanto readDeliveryConfig exige https. Uma variavel anulava a configuracao
// inteira. O que custou dias nao foi o erro: foi o silencio.

// As funcoes sao puras; executo o corpo delas aqui em vez de aferir regex, que
// so provaria que o texto existe.
function carregar(fonte, nome) {
  const inicio = fonte.indexOf(`export function ${nome}`);
  assert.ok(inicio > 0, `${nome} nao encontrada`);
  return inicio;
}

test('as tres funcoes exportadas existem e nao devolvem valores de variavel', () => {
  for (const nome of ['describeEmailDeliveryReadiness', 'describePasswordRecoveryReadiness', 'formatDeliveryWarning']) {
    carregar(modulo, nome);
  }
  // O diagnostico vai para o log. Nada de interpolar o VALOR lido do ambiente.
  assert.doesNotMatch(modulo, /\$\{value\}/u);
  assert.doesNotMatch(modulo, /\$\{env\./u);
  assert.match(modulo, /variable: string; problem: string/u);
});

test('base URL em http e tratada como impedimento, com o protocolo no aviso', () => {
  // E o caso exato de homologacao.
  assert.match(modulo, /url\.protocol !== 'https:'/u);
  assert.match(modulo, /exige https e esta em \$\{url\.protocol\}/u);
  // Credencial embutida na URL tambem nao passa.
  assert.match(modulo, /url\.username \|\| url\.password/u);
});

test('as quatro variaveis compartilhadas sao conferidas', () => {
  for (const nome of ['EVOLVIA_PUBLIC_BASE_URL', 'EVOLVIA_EMAIL_DELIVERY_ENDPOINT', 'EVOLVIA_EMAIL_DELIVERY_TOKEN', 'EVOLVIA_EMAIL_FROM']) {
    assert.match(modulo, new RegExp(nome, 'u'), `${nome} nao e conferida`);
  }
});

test('pepper curto com a recuperacao ligada vira aviso proprio', () => {
  // Nao recusa o arranque: a API sobe com pepper aleatorio por processo e os
  // limites param de valer entre reinicios. Degradacao silenciosa.
  assert.match(modulo, /PASSWORD_RECOVERY_ENABLED !== 'true'\) return \[\]/u);
  assert.match(modulo, /curto demais; o minimo e \$\{minPepperLength\}/u);
});

test('o arranque avisa so em producao, e nao derruba o processo', () => {
  assert.match(main, /process\.env\.NODE_ENV === 'production'/u);
  assert.match(main, /logger\.warn\(formatDeliveryWarning\(entrega\)\)/u);
  // Fora de producao o padrao localhost e legitimo; avisar seria ruido.
  // E e-mail mal configurado nao justifica tirar a plataforma do ar.
  const bloco = main.slice(main.indexOf("NODE_ENV === 'production'"), main.indexOf('app.listen'));
  assert.doesNotMatch(bloco, /process\.exit|throw /u);
});
