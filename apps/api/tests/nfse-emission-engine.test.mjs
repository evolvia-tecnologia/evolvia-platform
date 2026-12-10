import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABSENT_SETTLE_MS,
  AUTHORIZATION_PHRASE,
  EMISSION_STATES,
  ENVIRONMENTS,
  PROVIDERS,
  TERMINAL_STATES,
  authorizeEmission,
  decideRetry,
  decideTransition,
  emissionWindow,
  expiredClaim,
} from '../src/nfse-emission-engine.ts';

/**
 * G2.14 — o motor de emissão.
 *
 * A asserção que importa mais está em "ISSUED absorve tudo" e em "nada chega a
 * ISSUED sem referência do provedor": NFS-e é documento legal, emissão
 * duplicada é obrigação tributária duplicada, e registro de emissão sem
 * referência é evidência fabricada. O resto do arquivo existe para que essas
 * duas não passem por acidente.
 */

const KEY = 'a'.repeat(64);
const OUTRA = 'b'.repeat(64);

const pedido = (over = {}) => ({
  receiptId: 'rec-1', idempotencyKey: KEY, draftKey: KEY,
  environment: 'SANDBOX', provider: 'enotas', actorUserId: 'usr-1',
  at: new Date('2026-11-29T12:00:00.000Z'), confirmation: AUTHORIZATION_PHRASE,
  ...over,
});

// ---------------------------------------------------------------------------
// Autorização explícita
// ---------------------------------------------------------------------------

test('autorização válida devolve o registro, e nada além do que foi pedido', () => {
  const r = authorizeEmission(pedido());
  assert.equal(r.allowed, true);
  assert.deepEqual(r.record, {
    receiptId: 'rec-1', idempotencyKey: KEY, environment: 'SANDBOX', provider: 'enotas',
    authorizedByUserId: 'usr-1', authorizedAtMs: Date.parse('2026-11-29T12:00:00.000Z'),
    state: 'AUTHORIZED',
  });
  assert.deepEqual(Object.keys(r.record).sort(), [
    'authorizedAtMs', 'authorizedByUserId', 'environment', 'idempotencyKey',
    'provider', 'receiptId', 'state',
  ]);
});

test('SEGURANÇA: nada que não seja a frase exata autoriza emissão', () => {
  // Uma booleana bastaria a um `true` acidental. A frase não nasce de valor
  // default, de objeto vazio coagido nem de erro de digitação.
  for (const confirmation of [
    true, 1, 'true', 'sim', 'emitir_nfse', 'EMITIR_NFSE ', ' EMITIR_NFSE', 'EMITIRNFSE',
    {}, [], ['EMITIR_NFSE'], null, undefined, 0, '', Number.NaN, { toString: () => AUTHORIZATION_PHRASE },
  ]) {
    const r = authorizeEmission(pedido({ confirmation }));
    assert.equal(r.allowed, false, JSON.stringify(String(confirmation)));
    assert.equal(r.refusal, 'missing_confirmation');
  }
});

test('SEGURANÇA: produção é recusada, e não por ausência de string no enum', () => {
  // PRODUCTION não está no tipo de propósito. Acrescentar a string não é o que
  // libera emissão real — contrato, credencial e homologação são.
  for (const environment of ['PRODUCTION', 'PROD', 'producao', 'sandbox', 'SANDBOX ', '', null, 1, {}]) {
    const r = authorizeEmission(pedido({ environment }));
    assert.equal(r.allowed, false, String(environment));
    assert.equal(r.refusal, 'environment_not_authorized');
  }
  assert.deepEqual([...ENVIRONMENTS], ['SANDBOX']);
});

test('SEGURANÇA: a frase é conferida ANTES de qualquer outra coisa', () => {
  // Quem não quis emitir não aprende nada sobre o recibo pela recusa: mesmo
  // com ambiente, provedor, ator e chave todos inválidos, o motivo é a frase.
  const r = authorizeEmission(pedido({
    confirmation: 'nao', environment: 'PRODUCTION', provider: 'inventado',
    actorUserId: '', idempotencyKey: 'x', draftKey: 'y', at: 'ontem',
  }));
  assert.equal(r.refusal, 'missing_confirmation');
});

test('provedor desconhecido é recusado; só enotas (transporte registrado) autoriza', () => {
  for (const provider of ['', 'sefaz', 'ENOTAS', 'enotas2', 'notazz', null, 1, {}]) {
    assert.equal(authorizeEmission(pedido({ provider })).refusal, 'unknown_provider', String(provider));
  }
  assert.deepEqual([...PROVIDERS], ['enotas']);
  for (const provider of PROVIDERS) {
    assert.equal(authorizeEmission(pedido({ provider })).allowed, true, provider);
  }
});

test('chave divergente do rascunho recusa: autoriza-se UM conteúdo fiscal, não um recibo', () => {
  assert.equal(authorizeEmission(pedido({ draftKey: OUTRA })).refusal, 'draft_key_mismatch');
  assert.equal(authorizeEmission(pedido({ idempotencyKey: OUTRA })).refusal, 'draft_key_mismatch');
  // E chave que não é sha256 hex de 64 não passa, nem igual dos dois lados.
  for (const bad of ['', 'abc', KEY.toUpperCase(), 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
    assert.equal(
      authorizeEmission(pedido({ idempotencyKey: bad, draftKey: bad })).refusal,
      'draft_key_mismatch', bad.slice(0, 8),
    );
  }
});

test('ator e momento inválidos recusam', () => {
  for (const actorUserId of ['', 'a'.repeat(129), 'usr 1', null, 1, {}]) {
    assert.equal(authorizeEmission(pedido({ actorUserId })).refusal, 'invalid_actor', String(actorUserId));
  }
  for (const at of ['', 'ontem', null, undefined, 0, -1, Number.NaN, new Date('x'), {}]) {
    assert.equal(authorizeEmission(pedido({ at })).refusal, 'invalid_moment', String(at));
  }
  // Date, número e ISO são as três formas aceitas.
  for (const at of [new Date('2026-11-29T12:00:00Z'), Date.parse('2026-11-29T12:00:00Z'), '2026-11-29T12:00:00Z']) {
    assert.equal(authorizeEmission(pedido({ at })).allowed, true, String(at));
  }
});

test('emissão que já existe nunca é reautorizada, e o motivo distingue os dois casos', () => {
  for (const state of ['AUTHORIZED', 'SENDING', 'UNKNOWN', 'FAILED']) {
    assert.equal(authorizeEmission(pedido({ currentState: state })).refusal, 'already_authorized', state);
  }
  for (const state of TERMINAL_STATES) {
    assert.equal(authorizeEmission(pedido({ currentState: state })).refusal, 'already_terminal', state);
  }
});

test('entrada ausente não estoura: devolve recusa', () => {
  for (const entrada of [undefined, null, {}, [], 'x', 0]) {
    const r = authorizeEmission(entrada);
    assert.equal(r.allowed, false, String(entrada));
  }
});

// ---------------------------------------------------------------------------
// Máquina de estados
// ---------------------------------------------------------------------------

const TODOS_OS_EVENTOS = [
  { kind: 'claim', atMs: 1_000, leaseMs: 30_000 },
  { kind: 'accepted', providerReference: 'NFSE-1' },
  { kind: 'rejected', reason: 'cnpj' },
  { kind: 'uncertain', reason: 'timeout' },
  { kind: 'failed_before_transport', reason: 'janela' },
  { kind: 'reconciled', finding: 'ISSUED', providerReference: 'NFSE-1' },
  { kind: 'reconciled', finding: 'REJECTED' },
  { kind: 'reconciled', finding: 'ABSENT', unknownForMs: ABSENT_SETTLE_MS },
  { kind: 'cancel', reason: 'pedido do organizador' },
];

test('SEGURANÇA: ISSUED absorve TODOS os eventos — nunca há segundo transporte', () => {
  // Esta é a asserção central do módulo. Documento já registrado no município
  // não pode voltar a SENDING por evento nenhum.
  for (const evento of TODOS_OS_EVENTOS) {
    const r = decideTransition('ISSUED', evento);
    assert.equal(r.moved, false, evento.kind + (evento.finding ?? ''));
    assert.equal(r.refusal, 'terminal_state');
  }
});

test('REJECTED e CANCELLED também são terminais', () => {
  for (const estado of ['REJECTED', 'CANCELLED']) {
    for (const evento of TODOS_OS_EVENTOS) {
      assert.equal(decideTransition(estado, evento).moved, false, `${estado}/${evento.kind}`);
    }
  }
});

test('SEGURANÇA: nada chega a ISSUED sem referência do provedor', () => {
  // Registro de emissão sem referência é evidência fabricada. Aceite sem
  // referência é ambiguidade vestida de sucesso: vai para UNKNOWN.
  for (const providerReference of ['', '   ', null, undefined, 0, {}, []]) {
    const r = decideTransition('SENDING', { kind: 'accepted', providerReference });
    assert.equal(r.moved, true);
    assert.equal(r.transition.to, 'UNKNOWN', String(providerReference));
    assert.equal(r.transition.reason, 'accepted_without_reference');
    assert.equal(r.transition.providerReference, undefined);
  }
  const bom = decideTransition('SENDING', { kind: 'accepted', providerReference: '  NFSE-42  ' });
  assert.equal(bom.transition.to, 'ISSUED');
  assert.equal(bom.transition.providerReference, 'NFSE-42');
  // Reconciliação também exige referência para declarar ISSUED.
  assert.equal(
    decideTransition('UNKNOWN', { kind: 'reconciled', finding: 'ISSUED' }).refusal,
    'reconciled_issued_without_reference',
  );
});

test('SEGURANÇA: resposta ambígua vai para UNKNOWN, e UNKNOWN não é reivindicável', () => {
  const incerto = decideTransition('SENDING', { kind: 'uncertain', reason: 'socket' });
  assert.equal(incerto.transition.to, 'UNKNOWN');
  assert.equal(incerto.transition.countsAsAttempt, false);
  // E de UNKNOWN não se tenta de novo: só reconciliação sai de lá.
  assert.equal(decideTransition('UNKNOWN', { kind: 'claim', atMs: 1, leaseMs: 1 }).refusal, 'not_claimable');
  assert.equal(decideTransition('UNKNOWN', { kind: 'accepted', providerReference: 'x' }).refusal, 'not_in_transport');
  assert.equal(decideTransition('UNKNOWN', { kind: 'uncertain', reason: 'x' }).refusal, 'not_in_transport');
});

test('só AUTHORIZED e FAILED são reivindicáveis, e o lease entra na transição', () => {
  for (const estado of ['AUTHORIZED', 'FAILED']) {
    const r = decideTransition(estado, { kind: 'claim', atMs: 1_000, leaseMs: 30_000 });
    assert.equal(r.transition.to, 'SENDING', estado);
    assert.equal(r.transition.claimUntilMs, 31_000);
    assert.equal(r.transition.countsAsAttempt, true, 'reivindicar conta tentativa, senão o teto não vale');
  }
  for (const estado of ['SENDING', 'UNKNOWN']) {
    assert.equal(decideTransition(estado, { kind: 'claim', atMs: 1, leaseMs: 1 }).refusal, 'not_claimable', estado);
  }
  for (const lease of [0, -1, 1.5, Number.NaN, null, undefined]) {
    assert.equal(
      decideTransition('AUTHORIZED', { kind: 'claim', atMs: 1_000, leaseMs: lease }).refusal,
      'invalid_lease', String(lease),
    );
  }
});

test('recusa do provedor é resposta, logo é final', () => {
  const r = decideTransition('SENDING', { kind: 'rejected', reason: 'inscrição municipal inválida' });
  assert.equal(r.transition.to, 'REJECTED');
  assert.equal(r.transition.reason, 'inscrição municipal inválida');
});

test('só falha provada ANTES do transporte vira FAILED', () => {
  for (const estado of ['SENDING', 'AUTHORIZED']) {
    assert.equal(decideTransition(estado, { kind: 'failed_before_transport', reason: 'x' }).transition.to, 'FAILED', estado);
  }
  assert.equal(
    decideTransition('UNKNOWN', { kind: 'failed_before_transport', reason: 'x' }).refusal,
    'not_in_transport',
  );
});

test('ABSENT só libera retentativa depois de assentar', () => {
  for (const idade of [undefined, null, 0, 1, ABSENT_SETTLE_MS - 1, -1, 1.5, Number.NaN]) {
    assert.equal(
      decideTransition('UNKNOWN', { kind: 'reconciled', finding: 'ABSENT', unknownForMs: idade }).refusal,
      'absent_not_settled', String(idade),
    );
  }
  const r = decideTransition('UNKNOWN', { kind: 'reconciled', finding: 'ABSENT', unknownForMs: ABSENT_SETTLE_MS });
  assert.equal(r.transition.to, 'FAILED');
  assert.equal(r.transition.reason, 'reconciled_absent');
});

test('reconciliação só vale a partir de UNKNOWN, e achado desconhecido falha fechado', () => {
  for (const estado of ['AUTHORIZED', 'SENDING', 'FAILED']) {
    assert.equal(
      decideTransition(estado, { kind: 'reconciled', finding: 'ISSUED', providerReference: 'x' }).refusal,
      'nothing_to_reconcile', estado,
    );
  }
  for (const finding of ['PENDENTE', '', null, undefined, 'issued', {}]) {
    assert.equal(
      decideTransition('UNKNOWN', { kind: 'reconciled', finding }).refusal,
      'unknown_finding', String(finding),
    );
  }
});

test('cancelar é proibido em transporte, e permitido no resto do que não é terminal', () => {
  assert.equal(decideTransition('SENDING', { kind: 'cancel', reason: 'x' }).refusal, 'cannot_cancel_in_transport');
  for (const estado of ['AUTHORIZED', 'UNKNOWN', 'FAILED']) {
    assert.equal(decideTransition(estado, { kind: 'cancel', reason: 'x' }).transition.to, 'CANCELLED', estado);
  }
});

test('evento e estado desconhecidos falham fechado', () => {
  assert.equal(decideTransition('AUTHORIZED', { kind: 'emitir_agora' }).refusal, 'unknown_event');
  assert.equal(decideTransition('AUTHORIZED', {}).refusal, 'unknown_event');
  assert.equal(decideTransition('AUTHORIZED', null).refusal, 'unknown_event');
  for (const estado of ['', 'PENDING', 'ready', null, 1, {}]) {
    assert.equal(decideTransition(estado, TODOS_OS_EVENTOS[0]).refusal, 'unknown_state', String(estado));
  }
});

test('INVARIANTE: a matriz estado × evento nunca produz destino fora do conjunto, nem SENDING indevido', () => {
  // Varredura completa. Protege de um ramo novo que devolva estado inventado,
  // e prende que SENDING só se alcança por `claim`.
  let transicoes = 0;
  for (const estado of EMISSION_STATES) {
    for (const evento of TODOS_OS_EVENTOS) {
      const r = decideTransition(estado, evento);
      if (!r.moved) {
        assert.equal(typeof r.refusal, 'string');
        assert.ok(r.refusal.length > 0);
        continue;
      }
      transicoes += 1;
      assert.ok(EMISSION_STATES.includes(r.transition.to), `${estado}/${evento.kind} -> ${r.transition.to}`);
      assert.equal(r.transition.from, estado);
      assert.ok(!TERMINAL_STATES.includes(estado), `terminal ${estado} nao pode transicionar`);
      if (r.transition.to === 'SENDING') {
        assert.equal(evento.kind, 'claim', 'so claim leva a SENDING');
      }
      if (r.transition.to === 'ISSUED') {
        assert.ok(
          typeof r.transition.providerReference === 'string' && r.transition.providerReference !== '',
          'ISSUED sem referencia e evidencia fabricada',
        );
      }
    }
  }
  // Se este número cair, alguma transição desapareceu sem ninguém notar.
  assert.equal(transicoes, 13, `a matriz mudou: ${transicoes} transicoes`);
});

test('INVARIANTE: todo estado declarado é alcançável por alguma transição, menos o inicial', () => {
  const alcancados = new Set();
  for (const estado of EMISSION_STATES) {
    for (const evento of TODOS_OS_EVENTOS) {
      const r = decideTransition(estado, evento);
      if (r.moved) alcancados.add(r.transition.to);
    }
  }
  // AUTHORIZED é o estado inicial: vem da autorização, não de transição.
  assert.deepEqual([...alcancados].sort(), ['CANCELLED', 'FAILED', 'ISSUED', 'REJECTED', 'SENDING', 'UNKNOWN']);
  assert.equal(authorizeEmission(pedido()).record.state, 'AUTHORIZED');
});

// ---------------------------------------------------------------------------
// Janela de transporte
// ---------------------------------------------------------------------------

test('a janela recusa começar o que não termina antes do commit', () => {
  assert.deepEqual(
    emissionWindow({ elapsedMs: 0, budgetMs: 20_000, commitMarginMs: 6_000, transportMs: 6_000 }),
    { mayStart: true, remainingMs: 20_000 },
  );
  // Sobram 8s; transporte 6s + margem 6s = 12s. Não começa.
  assert.deepEqual(
    emissionWindow({ elapsedMs: 12_000, budgetMs: 20_000, commitMarginMs: 6_000, transportMs: 6_000 }),
    { mayStart: false, refusal: 'window_closed' },
  );
  // Exatamente no limite também não: `<` deixaria passar o empate.
  assert.equal(
    emissionWindow({ elapsedMs: 8_000, budgetMs: 20_000, commitMarginMs: 6_000, transportMs: 6_000 }).mayStart,
    true,
  );
  assert.equal(
    emissionWindow({ elapsedMs: 8_001, budgetMs: 20_000, commitMarginMs: 6_000, transportMs: 6_000 }).mayStart,
    false,
  );
  assert.equal(
    emissionWindow({ elapsedMs: 20_000, budgetMs: 20_000, commitMarginMs: 0, transportMs: 0 }).mayStart,
    false, 'orcamento esgotado nao comeca nada',
  );
});

test('janela com entrada inválida recusa, em vez de calcular com lixo', () => {
  for (const entrada of [
    { elapsedMs: -1, budgetMs: 10, commitMarginMs: 1, transportMs: 1 },
    { elapsedMs: 0, budgetMs: 0, commitMarginMs: 1, transportMs: 1 },
    { elapsedMs: 1.5, budgetMs: 10, commitMarginMs: 1, transportMs: 1 },
    { elapsedMs: 0, budgetMs: Number.NaN, commitMarginMs: 1, transportMs: 1 },
    {}, null, undefined,
  ]) {
    const r = emissionWindow(entrada);
    assert.equal(r.mayStart, false, JSON.stringify(entrada));
  }
});

// ---------------------------------------------------------------------------
// Retentativa e lease
// ---------------------------------------------------------------------------

const retentativa = (over = {}) => ({
  state: 'FAILED', attempts: 0, maxAttempts: 3, baseBackoffMs: 1_000,
  lastTransitionAtMs: 10_000, ...over,
});

test('SEGURANÇA: UNKNOWN não é retentável, e nem os terminais', () => {
  for (const state of ['UNKNOWN', 'ISSUED', 'REJECTED', 'CANCELLED', 'SENDING']) {
    const r = decideRetry(retentativa({ state }));
    assert.equal(r.retry, false, state);
    assert.equal(r.refusal, 'state_not_retryable');
  }
});

test('retentativa cresce em potência e respeita o teto', () => {
  assert.deepEqual(decideRetry(retentativa({ attempts: 0 })), { retry: true, attempt: 1, notBeforeMs: 11_000 });
  assert.deepEqual(decideRetry(retentativa({ attempts: 1 })), { retry: true, attempt: 2, notBeforeMs: 12_000 });
  assert.deepEqual(decideRetry(retentativa({ attempts: 2 })), { retry: true, attempt: 3, notBeforeMs: 14_000 });
  assert.equal(decideRetry(retentativa({ attempts: 3 })).refusal, 'attempts_exhausted');
  assert.equal(decideRetry(retentativa({ attempts: 99 })).refusal, 'attempts_exhausted');
  // AUTHORIZED ainda não tentado também é retentável.
  assert.equal(decideRetry(retentativa({ state: 'AUTHORIZED' })).retry, true);
  // Expoente limitado: não estoura o deslocamento com contagem absurda.
  const alto = decideRetry(retentativa({ attempts: 20, maxAttempts: 50 }));
  assert.equal(Number.isSafeInteger(alto.notBeforeMs), true);
});

test('retentativa com entrada inválida recusa', () => {
  for (const over of [
    { attempts: -1 }, { attempts: 1.5 }, { maxAttempts: 0 }, { baseBackoffMs: 0 },
    { lastTransitionAtMs: 0 }, { attempts: Number.NaN },
  ]) {
    assert.equal(decideRetry(retentativa(over)).refusal, 'invalid_input', JSON.stringify(over));
  }
  assert.equal(decideRetry(null).retry, false);
});

test('SEGURANÇA: lease expirado em transporte vai para UNKNOWN, nunca de volta a AUTHORIZED', () => {
  // O worker morreu no meio. Não se sabe o que ele mandou antes de parar.
  const r = expiredClaim({ state: 'SENDING', claimUntilMs: 1_000, nowMs: 1_001 });
  assert.deepEqual(r, { expired: true, to: 'UNKNOWN', reason: 'claim_expired' });
  assert.notEqual(r.to, 'AUTHORIZED');
  // Lease sem prazo é tratado como expirado, não como eterno.
  assert.deepEqual(
    expiredClaim({ state: 'SENDING', claimUntilMs: null, nowMs: 1_000 }),
    { expired: true, to: 'UNKNOWN', reason: 'claim_without_deadline' },
  );
  // Dentro do prazo não varre, e o empate não expira.
  assert.deepEqual(expiredClaim({ state: 'SENDING', claimUntilMs: 1_000, nowMs: 1_000 }), { expired: false });
  assert.deepEqual(expiredClaim({ state: 'SENDING', claimUntilMs: 1_000, nowMs: 999 }), { expired: false });
  // E só SENDING é varrido.
  for (const state of EMISSION_STATES.filter(s => s !== 'SENDING')) {
    assert.deepEqual(expiredClaim({ state, claimUntilMs: 1, nowMs: 2 }), { expired: false }, state);
  }
});
