import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PASSWORD_RECOVERY_MIN_PEPPER_LENGTH,
  isPasswordRecoveryConfigured,
  readPasswordRecoveryPepper,
} from '../dist/auth/password-recovery-adapters.js';

// Comportamental: estas asercoes exercitam o codigo compilado, entao so rodam
// depois de npm run build. Os testes de contrato ficam em
// password-recovery-wiring.test.mjs e nao dependem do build.

const ambienteCompleto = Object.freeze({
  EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'https://relay.exemplo/mensagens',
  EVOLVIA_EMAIL_DELIVERY_TOKEN: 'valor-ficticio-de-teste',
  EVOLVIA_EMAIL_FROM: 'nao-responda@exemplo.com.br',
  EVOLVIA_PUBLIC_BASE_URL: 'https://exemplo.com.br',
  PASSWORD_RECOVERY_IDENTIFIER_PEPPER: 'i'.repeat(32),
  PASSWORD_RECOVERY_ORIGIN_PEPPER: 'o'.repeat(32),
});

test('ambiente completo libera o fluxo', () => {
  assert.equal(isPasswordRecoveryConfigured({ ...ambienteCompleto }), true);
});

test('cada variavel ausente mantem o fluxo desligado', () => {
  for (const chave of Object.keys(ambienteCompleto)) {
    const parcial = { ...ambienteCompleto };
    delete parcial[chave];
    assert.equal(
      isPasswordRecoveryConfigured(parcial),
      false,
      `faltando ${chave} o fluxo deveria continuar desligado`,
    );
  }
});

test('pepper curto nao passa por completo', () => {
  assert.equal(
    isPasswordRecoveryConfigured({
      ...ambienteCompleto,
      PASSWORD_RECOVERY_ORIGIN_PEPPER: 'curto',
    }),
    false,
  );
});

test('endpoint sem https nao configura entrega', () => {
  assert.equal(
    isPasswordRecoveryConfigured({
      ...ambienteCompleto,
      EVOLVIA_EMAIL_DELIVERY_ENDPOINT: 'http://relay.exemplo/mensagens',
    }),
    false,
  );
});

test('o pepper de boot nunca devolve valor curto', () => {
  // E o que impede a API de nao subir enquanto a variavel nao existir.
  for (const entrada of [undefined, '', '   ', 'curto']) {
    const pepper = readPasswordRecoveryPepper(entrada);
    assert.ok(pepper.length >= PASSWORD_RECOVERY_MIN_PEPPER_LENGTH);
  }
  // Dois boots sem a variavel nao compartilham pepper: o fluxo segue desligado,
  // e um valor fixo embutido no codigo seria pior que nenhum.
  assert.notEqual(readPasswordRecoveryPepper(undefined), readPasswordRecoveryPepper(undefined));
  // Com a variavel presente, e ela que vale.
  assert.equal(readPasswordRecoveryPepper('x'.repeat(40)), 'x'.repeat(40));
});
