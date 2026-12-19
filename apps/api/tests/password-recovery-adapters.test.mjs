import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PASSWORD_RECOVERY_MIN_PEPPER_LENGTH,
  isPasswordRecoveryConfigured,
  isPasswordRecoveryEnabled,
  isPasswordResetDisabled,
  readPasswordRecoveryPepper,
} from '../dist/auth/password-recovery-adapters.js';

// Comportamental: estas asercoes exercitam o codigo compilado, entao so rodam
// depois de npm run build. Os testes de contrato ficam em
// password-recovery-wiring.test.mjs e nao dependem do build.

const ambienteCompleto = Object.freeze({
  PASSWORD_RECOVERY_ENABLED: 'true',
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

test('ambiente inteiro pronto, chave desligada, fluxo recusa', () => {
  // E o caso que motiva a chave existir: os segredos podem entrar no ambiente
  // antes de o relay aceitar o kind password-recovery, sem que a plataforma
  // passe a prometer um e-mail que ninguem envia.
  for (const valor of ['false', 'FALSE', '0', 'sim', '', '  ']) {
    assert.equal(
      isPasswordRecoveryConfigured({ ...ambienteCompleto, PASSWORD_RECOVERY_ENABLED: valor }),
      false,
      `com PASSWORD_RECOVERY_ENABLED="${valor}" o fluxo deveria recusar`,
    );
  }
  // So a palavra exata liga, com folga de caixa e de espaco em volta.
  for (const valor of ['true', 'TRUE', ' True ']) {
    assert.equal(isPasswordRecoveryEnabled({ PASSWORD_RECOVERY_ENABLED: valor }), true, valor);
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

test('o interruptor de incidente so corta quando dito explicitamente', () => {
  // Ausente, a redefinicao continua aceitando link em transito.
  for (const ambiente of [{}, { PASSWORD_RECOVERY_RESET_DISABLED: 'false' }, { PASSWORD_RECOVERY_RESET_DISABLED: '' }]) {
    assert.equal(isPasswordResetDisabled(ambiente), false);
  }
  for (const valor of ['true', 'TRUE', ' True ']) {
    assert.equal(isPasswordResetDisabled({ PASSWORD_RECOVERY_RESET_DISABLED: valor }), true, valor);
  }
});

test('os dois interruptores sao independentes', () => {
  // Cortar incidente nao exige desligar a ativacao, e vice-versa.
  const comIncidenteCortado = { ...ambienteCompleto, PASSWORD_RECOVERY_RESET_DISABLED: 'true' };
  assert.equal(isPasswordRecoveryConfigured(comIncidenteCortado), true);
  assert.equal(isPasswordResetDisabled(comIncidenteCortado), true);
});
