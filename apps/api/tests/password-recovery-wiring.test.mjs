import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const modulo = readFileSync(new URL('../src/app.module.ts', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../src/auth.controller.ts', import.meta.url), 'utf8');
const adaptadores = readFileSync(
  new URL('../src/auth/password-recovery-adapters.ts', import.meta.url),
  'utf8',
);

// A-04 da auditoria de 17/12/2026. O fluxo de recuperacao ja existia inteiro em
// src/auth/, com rate limit, pepper, duracao minima de resposta e auditoria —
// e nao estava ligado a modulo nem a controller, entao nao havia rota alguma.

test('os dois servicos de recuperacao viram provedores', () => {
  assert.match(modulo, /provide: PasswordRecoveryRequestService/u);
  assert.match(modulo, /provide: PasswordResetService/u);
});

test('o pedido de recuperacao e a redefinicao tem rota', () => {
  assert.match(controller, /@Post\('auth\/password-recovery'\)/u);
  assert.match(controller, /@Post\('auth\/password-reset'\)/u);
});

test('a rota recusa enquanto o envio nao estiver configurado', () => {
  // Sem isto a resposta publica uniforme ("se o e-mail existir, enviamos
  // instrucoes") sairia sem envio nenhum: mentir para quem perdeu o acesso.
  const trecho = controller.slice(controller.indexOf("@Post('auth/password-recovery')"));
  const corpo = trecho.slice(0, trecho.indexOf("@Post('auth/password-reset')"));
  assert.match(corpo, /if \(!isPasswordRecoveryConfigured\(process\.env\)\)/u);
  assert.match(corpo, /ServiceUnavailableException/u);
  // A guarda vem antes de qualquer geracao de token.
  assert.ok(corpo.indexOf('isPasswordRecoveryConfigured') < corpo.indexOf('this.passwordRecovery.request'));
});

test('a porta de configuracao exige entrega e os dois peppers', () => {
  const trecho = adaptadores.slice(adaptadores.indexOf('export function isPasswordRecoveryConfigured'));
  const corpo = trecho.slice(0, trecho.indexOf('\n}'));
  assert.match(corpo, /isPasswordRecoveryDeliveryConfigured\(env\)/u);
  assert.match(corpo, /PASSWORD_RECOVERY_IDENTIFIER_PEPPER/u);
  assert.match(corpo, /PASSWORD_RECOVERY_ORIGIN_PEPPER/u);
});

test('a API sobe mesmo sem os peppers configurados', () => {
  // O construtor do servico recusa pepper curto. Passar a variavel crua
  // derrubaria a API inteira enquanto ela nao existisse no ambiente.
  assert.match(modulo, /identifierPepper: readPasswordRecoveryPepper\(/u);
  assert.doesNotMatch(modulo, /identifierPepper: process\.env\.[A-Z_]+ \?\? ''/u);
  assert.match(adaptadores, /randomBytes\(32\)\.toString\('hex'\)/u);
});

test('o corpo entregue ao relay nao leva evento nem protocolo', () => {
  const trecho = adaptadores.slice(adaptadores.indexOf('class RelayPasswordRecoveryDelivery'));
  const corpo = trecho.slice(0, trecho.indexOf('\n}'));
  assert.match(corpo, /kind: PASSWORD_RECOVERY_DELIVERY_KIND/u);
  assert.match(corpo, /resetUrl/u);
  assert.match(corpo, /expiresAt/u);
  // Recuperacao de senha nao tem evento nem protocolo; mandar campo vazio so
  // confundiria quem mantem o relay.
  assert.doesNotMatch(corpo, /eventName/u);
  assert.doesNotMatch(corpo, /protocol:/u);
  // Recusa do relay tem de propagar, para o chamador revogar o token.
  assert.match(corpo, /throw new PasswordRecoveryDeliveryUnavailableError\(\)/u);
});

test('desligar os pedidos nao derruba link em transito', () => {
  // Assimetria deliberada: PASSWORD_RECOVERY_ENABLED corta pedidos novos e
  // deixa quem ja recebeu o link concluir. Se cortasse os dois, uma parada de
  // rotina trancaria fora da conta quem estivesse no meio do caminho.
  const pedido = controller.slice(controller.indexOf("@Post('auth/password-recovery')"));
  const corpoPedido = pedido.slice(0, pedido.indexOf("@Post('auth/password-reset')"));
  const redefinicao = controller.slice(controller.indexOf("@Post('auth/password-reset')"));
  const corpoRedefinicao = redefinicao.slice(0, redefinicao.indexOf('@UseGuards(AuthGuard)'));

  assert.match(corpoPedido, /isPasswordRecoveryConfigured\(process\.env\)/u);
  assert.doesNotMatch(corpoRedefinicao, /isPasswordRecoveryConfigured\(process\.env\)/u);
});

test('existe corte separado para incidente', () => {
  // Vazamento de token ou relay comprometido pedem cortar tambem a troca de
  // senha. Sem este interruptor, a unica saida seria mexer no banco sob pressao.
  const redefinicao = controller.slice(controller.indexOf("@Post('auth/password-reset')"));
  const corpo = redefinicao.slice(0, redefinicao.indexOf('@UseGuards(AuthGuard)'));
  assert.match(corpo, /isPasswordResetDisabled\(process\.env\)/u);
  assert.match(corpo, /ServiceUnavailableException/u);
  // O corte vem antes de qualquer consumo de token.
  assert.ok(corpo.indexOf('isPasswordResetDisabled') < corpo.indexOf('this.passwordReset.reset'));
  // Ausente, o comportamento de rotina se mantem: nada de bloquear por omissao.
  assert.match(adaptadores, /PASSWORD_RECOVERY_RESET_DISABLED\?\.trim\(\)\.toLowerCase\(\) === 'true'/u);
});
