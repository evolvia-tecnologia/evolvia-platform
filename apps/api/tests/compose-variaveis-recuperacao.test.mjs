import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const composePath = new URL('../../../docker-compose.yml', import.meta.url);
// The API image has only the API build context. The mandatory host CI
// executes this same suite with the repository Compose file present.
const isolatedApiImage = import.meta.url.startsWith('file:///app/tests/') && !existsSync(composePath);
const compose = isolatedApiImage ? null : readFileSync(composePath, 'utf8');
const composeTest = (name, fn) => test(name, { skip: isolatedApiImage ? 'Compose contract is checked by mandatory host CI' : false }, fn);
const adaptadores = readFileSync(
  new URL('../src/auth/password-recovery-adapters.ts', import.meta.url),
  'utf8',
);
const controller = readFileSync(new URL('../src/auth.controller.ts', import.meta.url), 'utf8');

// Conferido em homologacao em 20/12/2026: POST /auth/password-recovery
// respondia 503 "nao configurado". A causa nao era o .env do servidor — era
// que o docker-compose nao passava nenhuma variavel PASSWORD_RECOVERY_* ao
// contêiner da API. A PR que ligou o fluxo entregou o codigo e esqueceu a
// fiacao: por mais que alguem preenchesse os segredos no servidor,
// isPasswordRecoveryConfigured leria undefined e a funcionalidade seria
// impossivel de ligar.

function ambienteDaApi(texto) {
  const inicio = texto.indexOf('\n  api:');
  assert.ok(inicio > 0, 'servico api nao encontrado no compose');
  const depois = texto.slice(inicio + 1);
  const fim = depois.search(/\n {2}[a-z][a-z0-9_-]*:\n/u);
  return fim > 0 ? depois.slice(0, fim) : depois;
}

composeTest('o compose passa a API toda variavel que a recuperacao exige', () => {
  const bloco = ambienteDaApi(compose);
  const exigidas = [
    'PASSWORD_RECOVERY_ENABLED',
    'PASSWORD_RECOVERY_IDENTIFIER_PEPPER',
    'PASSWORD_RECOVERY_ORIGIN_PEPPER',
    'PASSWORD_RECOVERY_RESET_DISABLED',
    'PASSWORD_RECOVERY_TRUSTED_PROXIES',
  ];
  for (const nome of exigidas) {
    assert.match(bloco, new RegExp(`^\\s+${nome}: \\$\\{${nome}:-\\}`, 'mu'), `${nome} nao chega ao contêiner`);
  }
});

composeTest('as quatro de entrega de e-mail continuam passando', () => {
  // Sem estas, readDeliveryConfig devolve null e nenhum e-mail sai: nem
  // confirmacao de inscricao, nem verificacao de conta, nem recuperacao.
  const bloco = ambienteDaApi(compose);
  for (const nome of ['EVOLVIA_EMAIL_DELIVERY_ENDPOINT', 'EVOLVIA_EMAIL_DELIVERY_TOKEN', 'EVOLVIA_EMAIL_FROM', 'EVOLVIA_PUBLIC_BASE_URL']) {
    assert.match(bloco, new RegExp(`^\\s+${nome}:`, 'mu'), `${nome} nao chega ao contêiner`);
  }
});

composeTest('a lista do compose cobre o que o codigo de fato le para ligar o fluxo', () => {
  // Se alguem acrescentar uma variavel nova a porta de configuracao, este caso
  // reprova ate que ela entre no compose tambem.
  const bloco = ambienteDaApi(compose);
  // So contam LEITURAS de ambiente — env.X ou process.env.X. Nomes soltos no
  // codigo sao outra coisa: PASSWORD_RECOVERY_MIN_PEPPER_LENGTH, por exemplo,
  // e constante exportada, nao variavel, e nao deve ir para o compose. Expor
  // o minimo do pepper como variavel seria convite a afrouxa-lo no servidor.
  const leituras = (fonte) => (fonte.match(/(?:process\.)?env\.((?:PASSWORD_RECOVERY|EVOLVIA)_[A-Z_]+)/gu) ?? [])
    .map((item) => item.replace(/^.*env\./u, ''));
  const porta = adaptadores.slice(adaptadores.indexOf('export function isPasswordRecoveryConfigured'));
  const lidas = new Set([...leituras(porta), ...leituras(controller)]);
  assert.ok(lidas.size > 0, 'nenhuma leitura de ambiente encontrada; o caso perderia o sentido');
  for (const nome of lidas) {
    assert.match(bloco, new RegExp(`^\\s+${nome}:`, 'mu'), `${nome} e lido pelo codigo e nao chega ao contêiner`);
  }
});
