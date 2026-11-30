import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FiscalTransportUnavailable,
  MISSING_PROVIDER_DEPENDENCIES,
  resolveFiscalTransport,
  translateInquiry,
  translateTransportAnswer,
  translateTransportFailure,
  unauthorizedFiscalTransport,
} from '../src/nfse-emission-transport.ts';
import { ABSENT_SETTLE_MS, decideTransition } from '../src/nfse-emission-engine.ts';

/**
 * G2.14 — a porta do provedor.
 *
 * O que estes testes protegem não é a tradução em si: é a DIREÇÃO do default.
 * Toda resposta que não seja aceite ou recusa explícitos e bem formados tem de
 * virar `uncertain`, porque é de uma resposta malformada caindo em "pode
 * repetir" que nasce a segunda nota fiscal do mesmo recibo.
 *
 * Vários testes encadeiam tradução e máquina de estados de propósito: o risco
 * real não está em nenhuma das duas sozinhas, está na emenda.
 */

// ---------------------------------------------------------------------------
// O adaptador que recusa — que é o correto enquanto falta dependência externa
// ---------------------------------------------------------------------------

test('o adaptador não autorizado recusa IGUAL em send e inquire', async () => {
  const t = unauthorizedFiscalTransport('enotas', 'SANDBOX');
  assert.equal(t.provider, 'enotas');
  assert.equal(t.environment, 'SANDBOX');
  for (const chamada of [
    () => t.send({ idempotencyKey: 'a'.repeat(64), version: 1 }, { timeoutMs: 1000 }),
    () => t.inquire('a'.repeat(64), { timeoutMs: 1000 }),
  ]) {
    await assert.rejects(chamada, (erro) => {
      assert.ok(erro instanceof FiscalTransportUnavailable);
      assert.match(erro.message, /dependências externas de provedor/u);
      return true;
    });
  }
});

test('a recusa carrega a lista do que falta, e ela é específica', () => {
  const erro = new FiscalTransportUnavailable('x');
  assert.equal(erro.missing, MISSING_PROVIDER_DEPENDENCIES);
  const ids = MISSING_PROVIDER_DEPENDENCIES.map(d => d.id);
  assert.deepEqual(ids, [
    'provider_agreement', 'api_contract', 'credentials',
    'digital_certificate', 'municipal_homologation', 'executive_authorization',
  ]);
  // Cada item diz o que falta E o que isso bloqueia. Lista sem o segundo
  // campo vira "pendência externa" genérica, que é o que se quer evitar.
  for (const d of MISSING_PROVIDER_DEPENDENCIES) {
    assert.equal(typeof d.what, 'string');
    assert.ok(d.what.length > 20, d.id);
    assert.equal(typeof d.blocks, 'string');
    assert.ok(d.blocks.length > 20, d.id);
  }
});

test('SEGURANÇA: nenhum endpoint, credencial ou cabeçalho inventado no módulo', async () => {
  // Esta asserção lê o próprio arquivo. Se alguém "adiantar" a integração com
  // um host suposto, reprova aqui antes de reprovar em homologação.
  const { readFileSync } = await import('node:fs');
  const fonte = readFileSync(new URL('../src/nfse-emission-transport.ts', import.meta.url), 'utf8');
  for (const proibido of [
    /https?:\/\//iu, /api[-_.]?key/iu, /authorization:/iu, /bearer/iu,
    /\.com\.br/iu, /\bfetch\(/u, /axios/iu, /process\.env/u, /secret/iu, /token\s*[:=]/iu,
  ]) {
    assert.doesNotMatch(fonte, proibido, `padrão proibido presente: ${proibido}`);
  }
  // E nenhum import de runtime: o módulo precisa continuar sem dependência.
  const importsDeValor = [...fonte.matchAll(/^import\s+(?!type\b)/gmu)];
  assert.equal(importsDeValor.length, 0, 'import de valor quebra o teste sem build');
});

// ---------------------------------------------------------------------------
// Resolução falha fechada
// ---------------------------------------------------------------------------

const transporteFalso = (provider, environment) => ({
  provider, environment,
  async send() { return { outcome: 'accepted', providerReference: 'NFSE-1' }; },
  async inquire() { return { finding: 'ABSENT' }; },
});

test('resolver transporte falha fechada: par desconhecido devolve o que recusa', async () => {
  const registro = [transporteFalso('enotas', 'SANDBOX')];
  const achado = resolveFiscalTransport(registro, { provider: 'enotas', environment: 'SANDBOX' });
  assert.equal(achado, registro[0]);

  // Provedor diferente, ambiente diferente, registro vazio, nulo, lixo.
  for (const [registry, want] of [
    [registro, { provider: 'notazz', environment: 'SANDBOX' }],
    [registro, { provider: 'enotas', environment: 'PRODUCTION' }],
    [[], { provider: 'enotas', environment: 'SANDBOX' }],
    [null, { provider: 'enotas', environment: 'SANDBOX' }],
    [undefined, { provider: 'enotas', environment: 'SANDBOX' }],
    ['nao e array', { provider: 'enotas', environment: 'SANDBOX' }],
    [[null, undefined, {}], { provider: 'enotas', environment: 'SANDBOX' }],
  ]) {
    const t = resolveFiscalTransport(registry, want);
    await assert.rejects(() => t.send({ idempotencyKey: 'a', version: 1 }, { timeoutMs: 1 }),
      FiscalTransportUnavailable, JSON.stringify(want));
  }
});

test('transporte incompleto no registro não é aceito como transporte', async () => {
  // Entrada com o par certo mas sem os dois métodos: cai no que recusa, em vez
  // de estourar TypeError no meio de uma emissão.
  for (const parcial of [
    { provider: 'enotas', environment: 'SANDBOX' },
    { provider: 'enotas', environment: 'SANDBOX', send: () => {} },
    { provider: 'enotas', environment: 'SANDBOX', inquire: () => {} },
  ]) {
    const t = resolveFiscalTransport([parcial], { provider: 'enotas', environment: 'SANDBOX' });
    await assert.rejects(() => t.inquire('a', { timeoutMs: 1 }), FiscalTransportUnavailable);
  }
});

// ---------------------------------------------------------------------------
// Tradução de resposta — a direção do default
// ---------------------------------------------------------------------------

test('aceite com referência passa adiante; o julgamento da referência é do motor', () => {
  assert.deepEqual(
    translateTransportAnswer({ outcome: 'accepted', providerReference: 'NFSE-9' }),
    { kind: 'accepted', providerReference: 'NFSE-9' },
  );
});

test('SEGURANÇA: resposta malformada NUNCA vira retentativa', () => {
  for (const resposta of [
    undefined, null, {}, [], 'accepted', 0, 1, true,
    { outcome: 'ACCEPTED', providerReference: 'x' },
    { outcome: 'ok', providerReference: 'x' },
    { outcome: '' }, { outcome: 'accept' }, { resultado: 'accepted' },
  ]) {
    const evento = translateTransportAnswer(resposta);
    assert.equal(evento.kind, 'uncertain', JSON.stringify(resposta));
    // E a emenda com o motor: de SENDING isso vai a UNKNOWN, que não é
    // retentável. É a corrente inteira que importa.
    const r = decideTransition('SENDING', evento);
    assert.equal(r.transition.to, 'UNKNOWN');
  }
});

test('SEGURANÇA: recusa sem motivo declarado não é tratada como final', () => {
  // REJECTED é terminal. Declarar terminal a partir de uma resposta que não
  // disse por quê é destruir a chance de reconciliar.
  for (const reason of [undefined, null, '', '   ', 0, {}, []]) {
    const evento = translateTransportAnswer({ outcome: 'rejected', reason });
    assert.equal(evento.kind, 'uncertain', String(reason));
    assert.equal(evento.reason, 'rejected_without_reason');
  }
  const comMotivo = translateTransportAnswer({ outcome: 'rejected', reason: '  CNPJ inválido  ' });
  assert.deepEqual(comMotivo, { kind: 'rejected', reason: 'CNPJ inválido' });
  assert.equal(decideTransition('SENDING', comMotivo).transition.to, 'REJECTED');
});

test('incerteza preserva o motivo, e sem motivo usa um rótulo honesto', () => {
  assert.deepEqual(
    translateTransportAnswer({ outcome: 'uncertain', reason: ' timeout de 6s ' }),
    { kind: 'uncertain', reason: 'timeout de 6s' },
  );
  for (const reason of [undefined, '', '  ', null, 7]) {
    assert.equal(translateTransportAnswer({ outcome: 'uncertain', reason }).reason, 'uncertain', String(reason));
  }
});

// ---------------------------------------------------------------------------
// Tradução de exceção — onde o risco real mora
// ---------------------------------------------------------------------------

test('SEGURANÇA: exceção só vira falha retentável quando o chamador PROVA que não saiu', () => {
  const erro = new Error('socket hang up');
  // O default é ambíguo, inclusive para erro que "parece" de rede.
  for (const proof of [undefined, null, {}, { provablyNotSent: false },
    { provablyNotSent: 'true' }, { provablyNotSent: 1 }, { provablyNotSent: [] }]) {
    const evento = translateTransportFailure(erro, proof);
    assert.equal(evento.kind, 'uncertain', JSON.stringify(proof));
    assert.equal(decideTransition('SENDING', evento).transition.to, 'UNKNOWN');
  }
  // Só a asserção booleana exata libera FAILED.
  const provado = translateTransportFailure(erro, { provablyNotSent: true });
  assert.deepEqual(provado, { kind: 'failed_before_transport', reason: 'socket hang up' });
  assert.equal(decideTransition('SENDING', provado).transition.to, 'FAILED');
});

test('a recusa do adaptador não autorizado é falha ANTES do transporte — nada saiu', async () => {
  // Corrente completa: o adaptador que recusa não deixa a emissão em UNKNOWN,
  // porque de fato nada saiu do processo. Ela fica retentável, como deve.
  const t = unauthorizedFiscalTransport('enotas', 'SANDBOX');
  let evento;
  try {
    await t.send({ idempotencyKey: 'a'.repeat(64), version: 1 }, { timeoutMs: 1000 });
    assert.fail('o adaptador tinha de recusar');
  } catch (erro) {
    assert.ok(erro instanceof FiscalTransportUnavailable);
    evento = translateTransportFailure(erro, { provablyNotSent: true });
  }
  assert.equal(evento.kind, 'failed_before_transport');
  const r = decideTransition('SENDING', evento);
  assert.equal(r.transition.to, 'FAILED');
  assert.notEqual(r.transition.to, 'UNKNOWN');
});

test('exceção sem mensagem e valor que não é erro ainda produzem evento utilizável', () => {
  for (const erro of [new Error(''), 'texto', null, undefined, 42, {}]) {
    const evento = translateTransportFailure(erro, { provablyNotSent: false });
    assert.equal(evento.kind, 'uncertain');
    assert.equal(evento.reason, 'transport_error');
  }
});

// ---------------------------------------------------------------------------
// Tradução de consulta de reconciliação
// ---------------------------------------------------------------------------

test('consulta ISSUED e REJECTED viram reconciliação; a referência segue exigida pelo motor', () => {
  const emitida = translateInquiry({ finding: 'ISSUED', providerReference: 'NFSE-77' }, { unknownForMs: 0 });
  assert.deepEqual(emitida, { kind: 'reconciled', finding: 'ISSUED', providerReference: 'NFSE-77' });
  assert.equal(decideTransition('UNKNOWN', emitida).transition.to, 'ISSUED');

  // ISSUED sem referência: a porta repassa, e o motor é quem recusa.
  const semRef = translateInquiry({ finding: 'ISSUED' }, { unknownForMs: 0 });
  assert.equal(decideTransition('UNKNOWN', semRef).refusal, 'reconciled_issued_without_reference');

  const recusada = translateInquiry({ finding: 'REJECTED', reason: 'x' }, { unknownForMs: 0 });
  assert.deepEqual(recusada, { kind: 'reconciled', finding: 'REJECTED' });
  assert.equal(decideTransition('UNKNOWN', recusada).transition.to, 'REJECTED');
});

test('ABSENT carrega a idade, e a regra de assentamento é do motor', () => {
  const novo = translateInquiry({ finding: 'ABSENT' }, { unknownForMs: 1_000 });
  assert.deepEqual(novo, { kind: 'reconciled', finding: 'ABSENT', unknownForMs: 1_000 });
  assert.equal(decideTransition('UNKNOWN', novo).refusal, 'absent_not_settled');

  const assentado = translateInquiry({ finding: 'ABSENT' }, { unknownForMs: ABSENT_SETTLE_MS });
  assert.equal(decideTransition('UNKNOWN', assentado).transition.to, 'FAILED');
});

test('SEGURANÇA: consulta inconclusiva não move nada — não se inventa achado', () => {
  for (const resposta of [
    { finding: 'INCONCLUSIVE', reason: 'timeout' },
    { finding: 'PENDENTE' }, { finding: '' }, { finding: 'issued' },
    {}, null, undefined, 'ISSUED', 0,
  ]) {
    assert.equal(translateInquiry(resposta, { unknownForMs: 10 ** 6 }), null, JSON.stringify(resposta));
  }
  // Contexto ausente não estoura; a idade indefinida cai na recusa do motor.
  const evento = translateInquiry({ finding: 'ABSENT' }, null);
  assert.equal(decideTransition('UNKNOWN', evento).refusal, 'absent_not_settled');
});
