import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeEmailDeliveryReadiness,
  describePasswordRecoveryReadiness,
  formatDeliveryWarning,
} from '../dist/email-delivery-readiness.js';

// Importa de dist/: so roda depois do build, entao quem afere e o CI.
// Exercita a logica pura em vez de conferir o texto da fonte.

const completo = {
  EVOLVIA_PUBLIC_BASE_URL: 'https://homologacao.example.com',
  EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://relay.example.com/send',
  EVOLVIA_EMAIL_DELIVERY_TOKEN: 'valor-ficticio-de-teste',
  EVOLVIA_EMAIL_FROM: 'nao-responda@example.com',
};

test('ambiente completo nao acusa impedimento', () => {
  assert.deepEqual(describeEmailDeliveryReadiness(completo), []);
});

test('o caso de homologacao: base URL em http derruba tudo sozinha', () => {
  // Endpoint, token e remetente preenchidos; base no padrao do compose.
  const problemas = describeEmailDeliveryReadiness({ ...completo, EVOLVIA_PUBLIC_BASE_URL: 'http://localhost:3000' });
  assert.equal(problemas.length, 1);
  assert.equal(problemas[0].variable, 'EVOLVIA_PUBLIC_BASE_URL');
  assert.match(problemas[0].problem, /https/u);
});

test('ausente, vazio e URL invalida sao distinguidos', () => {
  assert.equal(describeEmailDeliveryReadiness({ ...completo, EVOLVIA_PUBLIC_BASE_URL: undefined })[0].problem, 'ausente');
  assert.equal(describeEmailDeliveryReadiness({ ...completo, EVOLVIA_PUBLIC_BASE_URL: '   ' })[0].problem, 'ausente');
  assert.match(describeEmailDeliveryReadiness({ ...completo, EVOLVIA_PUBLIC_BASE_URL: 'nao-e-url' })[0].problem, /URL valida/u);
});

test('credencial embutida na URL e recusada', () => {
  const problemas = describeEmailDeliveryReadiness({ ...completo, EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://pessoa:oculto@relay.example.com/send' });
  assert.equal(problemas.length, 1);
  assert.match(problemas[0].problem, /credencial embutida/u);
});

test('o aviso nunca carrega o valor da variavel', () => {
  const aviso = formatDeliveryWarning(describeEmailDeliveryReadiness({
    ...completo,
    EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://pessoa:oculto@relay.example.com/send',
  }));
  assert.doesNotMatch(aviso, /oculto|pessoa|relay\.example\.com/u);
  assert.match(aviso, /EVOLVIA_EMAIL_DELIVERY_ENDPOINT/u);
});

test('pepper so e cobrado com a recuperacao ligada', () => {
  assert.deepEqual(describePasswordRecoveryReadiness({ PASSWORD_RECOVERY_ENABLED: 'false' }, 32), []);
  const ligada = describePasswordRecoveryReadiness({
    PASSWORD_RECOVERY_ENABLED: 'true',
    PASSWORD_RECOVERY_IDENTIFIER_PEPPER: 'curto',
    PASSWORD_RECOVERY_ORIGIN_PEPPER: 'x'.repeat(32),
  }, 32);
  assert.equal(ligada.length, 1);
  assert.equal(ligada[0].variable, 'PASSWORD_RECOVERY_IDENTIFIER_PEPPER');
  assert.match(ligada[0].problem, /curto demais/u);
});
