import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { GlobalExceptionFilter } from '../dist/global-exception.filter.js';

const generic = 'Ocorreu um erro interno. Utilize o código de rastreamento ao solicitar suporte.';
const secret = 'PRIVATE_TEST_SENTINEL';
const allowed = [
  ['PASSWORD_RECOVERY_UNAVAILABLE', 'Recuperação de senha indisponível no momento. Fale com o suporte.'],
  ['PASSWORD_RESET_SUSPENDED', 'Redefinição de senha temporariamente suspensa. Tente novamente mais tarde.'],
  ['PASSWORD_RESET_UNAVAILABLE', 'Não foi possível redefinir a senha agora. Tente novamente.'],
];

function capture(exception) {
  let status, payload;
  const response = {
    status(value) { status = value; return this; },
    json(value) { payload = value; return this; },
  };
  const filter = new GlobalExceptionFilter();
  const host = { switchToHttp: () => ({
    getRequest: () => ({ traceId: 'trc_test', method: 'POST', route: { path: '/auth/test' } }),
    getResponse: () => response,
  }) };
  filter.catch(exception, host);
  return { status, error: payload.error };
}

test('503 allowlist emits fixed messages and masks private fields', () => {
  for (const [code, message] of allowed) {
    const result = capture(new ServiceUnavailableException({
      code, message: secret, fields: [secret], context: { secret },
    }));
    assert.deepEqual(result, { status: 503, error: {
      code, message, status: 503, traceId: 'trc_test', fields: [], context: {},
    } });
  }
});

test('unknown codes, raw strings and non-string messages remain masked', () => {
  for (const body of [secret, { code: 'UNKNOWN', message: secret },
    { code: '__proto__', message: secret },
    { code: allowed[0][0], message: [secret] }]) {
    const result = capture(new ServiceUnavailableException(body));
    assert.deepEqual(result, { status: 503, error: {
      code: 'INTERNAL_ERROR', message: generic, status: 503,
      traceId: 'trc_test', fields: [], context: {},
    } });
  }
});

test('500, 502 and 504 never disclose even authorized 503 codes', () => {
  for (const status of [500, 502, 504]) {
    const result = capture(new HttpException({
      code: allowed[0][0], message: secret, fields: [secret], context: { secret },
    }, status));
    assert.deepEqual(result, { status, error: {
      code: 'INTERNAL_ERROR', message: generic, status,
      traceId: 'trc_test', fields: [], context: {},
    } });
  }
});
