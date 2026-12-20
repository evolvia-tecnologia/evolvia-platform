import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const filtro = readFileSync(new URL('../src/global-exception.filter.ts', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../src/auth.controller.ts', import.meta.url), 'utf8');

// Observado em homologacao em 20/12/2026. POST /api/auth/password-recovery
// respondeu 503 com:
//   {"code":"INTERNAL_ERROR","message":"Ocorreu um erro interno. Utilize o
//    codigo de rastreamento ao solicitar suporte."}
// O controller tinha escrito "Recuperacao de senha indisponivel no momento.
// Fale com o suporte." O filtro trocava, porque tratava todo status >= 500
// como erro interno.
//
// Para 500 isso esta certo e e deliberado: nao vazar interno. Mas 503 e, na
// maior parte dos casos aqui, um estado que a plataforma escolheu comunicar —
// recuperacao nao configurada, checkout em conciliacao. O usuario lia que a
// plataforma tinha quebrado.

test('o 503 que adere explicitamente preserva code e mensagem', () => {
  assert.match(filtro, /const disclosable503 = status === HttpStatus\.SERVICE_UNAVAILABLE/u);
  // Adesao exige os dois: code E message proprios no corpo da excecao.
  const bloco = filtro.slice(filtro.indexOf('const disclosable503'), filtro.indexOf('const message ='));
  assert.match(bloco, /typeof body\.code === 'string'/u);
  assert.match(bloco, /typeof body\.message === 'string'/u);
  assert.match(filtro, /serverError && !disclosable503\n\s*\? 'Ocorreu um erro interno/u);
});

test('500 continua generico, e nada mais foi afrouxado', () => {
  // A troca vale so para 503 com adesao. Qualquer outro 5xx segue mascarado.
  assert.match(filtro, /const serverError = status >= 500;/u);
  // fields e context continuam vazios em TODO 5xx, inclusive no 503 liberado:
  // a liberacao e da mensagem, nao do envelope.
  assert.match(filtro, /fields: serverError \? \[\] : clientFields/u);
  assert.match(filtro, /context: serverError \|\| typeof body\.context !== 'object'/u);
  // E o 5xx continua sendo registrado no log com traceId.
  assert.match(filtro, /if \(serverError\) \{/u);
});

test('503 com string solta continua generico', () => {
  // asaas-checkout chega a repassar error.message de origem interna num 503.
  // Sem code proprio, o filtro nao deixa passar — a adesao e que protege.
  const bloco = filtro.slice(filtro.indexOf('const disclosable503'), filtro.indexOf('const message ='));
  assert.doesNotMatch(bloco, /typeof raw === 'string'/u);
});

test('as tres portas de recuperacao de senha aderem', () => {
  for (const code of ['PASSWORD_RECOVERY_UNAVAILABLE', 'PASSWORD_RESET_SUSPENDED', 'PASSWORD_RESET_UNAVAILABLE']) {
    assert.match(auth, new RegExp(`code: '${code}'`, 'u'), `${code} deveria existir`);
  }
  // E continuam sendo 503, nao viraram 200 nem 400.
  assert.match(auth, /throw new ServiceUnavailableException\(\{\n\s*code: 'PASSWORD_RECOVERY_UNAVAILABLE'/u);
});
