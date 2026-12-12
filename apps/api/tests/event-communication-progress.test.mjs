/**
 * G6.8 — contadores do histórico (r4713752585) e paginação (r4713752619).
 *
 * O QUE ESTES CASOS IMPEDEM DE VOLTAR
 * -----------------------------------
 * `summary()` devolvia `receivedCount: 0` FIXO e omitia os outros seis
 * contadores que `list()` acrescentava por fora. O mesmo lote tinha duas formas
 * de resposta, e depois de `reconcile()` marcar RECEIVED o replay afirmava zero
 * recebidos enquanto o `GET` mostrava a contagem real.
 *
 * O caso `a forma nao varia por caminho` é o que prende isso: ele compara os
 * CONJUNTOS DE CHAVES das duas respostas. Um conserto que apenas trocasse o
 * zero por um número certo no replay passaria nos casos de contagem e falharia
 * neste — porque o problema não era só o valor, era a forma.
 *
 * Na paginação, o caso que prende a escolha de keyset é `cursor sai do ultimo
 * item DA PAGINA`: com deslocamento, um lote preparado entre duas páginas faz a
 * página 2 repetir um registro e pular outro.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agruparContagens, codificarCursor, contagemVazia, decodificarCursor, ESTADOS_DO_DESTINATARIO,
  montarPagina, resumoDoLote, TAMANHO_DA_PAGINA, TAMANHO_MAXIMO_DA_PAGINA, tamanhoDaPagina,
} from '../src/event-communication-progress.ts';

const linha = (batchId, status, quantos) => ({ batchId, status, _count: { _all: quantos } });
const lote = (recipientCount) => ({
  id: 'lote-1', draftId: 'rascunho-1', draftRevision: 3, recipientCount,
  status: 'PARTIAL', createdAt: new Date('2026-11-28T12:00:00.000Z'),
});

test('contagemVazia tem os SETE campos, todos zero — nenhum estado esquecido', () => {
  const vazia = contagemVazia();
  assert.equal(Object.keys(vazia).length, 7);
  assert.equal(ESTADOS_DO_DESTINATARIO.length, 7);
  for (const estado of ESTADOS_DO_DESTINATARIO) {
    assert.equal(vazia[`${estado.toLowerCase()}Count`], 0, estado);
  }
});

test('O CASO DO BUG: RECEIVED conciliado aparece no resumo, nao como zero', () => {
  const medicao = agruparContagens([
    linha('lote-1', 'RECEIVED', 4), linha('lote-1', 'ACCEPTED', 1),
  ]).get('lote-1');
  const resumo = resumoDoLote(lote(5), medicao, false);
  assert.equal(resumo.receivedCount, 4, 'voltou a afirmar zero recebidos');
  assert.equal(resumo.acceptedCount, 1);
  assert.equal(resumo.contagemConfere, true);
});

test('a forma NAO varia por caminho: GET e replay tem o mesmo conjunto de chaves', () => {
  const comLinhas = resumoDoLote(lote(2), agruparContagens([linha('lote-1', 'PENDING', 2)]).get('lote-1'), true);
  // o caminho de replay/cancel, que antes devolvia so `receivedCount: 0`
  const semLinhas = resumoDoLote(lote(0), { contagem: contagemVazia(), total: 0, desconhecidos: [] }, false);
  assert.deepEqual(Object.keys(comLinhas).sort(), Object.keys(semLinhas).sort());
  for (const estado of ESTADOS_DO_DESTINATARIO) {
    const chave = `${estado.toLowerCase()}Count`;
    assert.ok(chave in comLinhas, chave);
    assert.ok(chave in semLinhas, chave);
  }
});

test('soma que nao fecha com recipientCount e DECLARADA, nao escondida', () => {
  const medicao = agruparContagens([linha('lote-1', 'PENDING', 3)]).get('lote-1');
  assert.equal(resumoDoLote(lote(5), medicao, false).contagemConfere, false, 'faltou linha e passou batido');
  assert.equal(resumoDoLote(lote(3), medicao, false).contagemConfere, true);
});

test('estado desconhecido do banco entra no total e reprova a conferencia', () => {
  // Se a migration ganhar um estado e este modulo nao acompanhar, os registros
  // dele nao podem desaparecer da soma em silencio.
  const medicao = agruparContagens([linha('lote-1', 'PENDING', 1), linha('lote-1', 'ENVIADO_NOVO', 2)]).get('lote-1');
  assert.deepEqual(medicao.desconhecidos, ['ENVIADO_NOVO']);
  assert.equal(medicao.total, 3, 'estado desconhecido sumiu do total');
  assert.equal(medicao.contagem.pendingCount, 1);
  assert.equal(resumoDoLote(lote(3), medicao, false).contagemConfere, false);
});

test('lote sem linha nenhuma nao aparece no mapa — nao se inventa contagem', () => {
  const mapa = agruparContagens([linha('lote-2', 'PENDING', 1)]);
  assert.equal(mapa.has('lote-1'), false);
  assert.equal(mapa.get('lote-2').contagem.pendingCount, 1);
});

test('linhas tortas do banco sao ignoradas sem lancar', () => {
  const mapa = agruparContagens([
    linha('', 'PENDING', 1), linha('lote-1', 'PENDING', -2), linha('lote-1', 'PENDING', Number.NaN),
    { batchId: 'lote-1', status: 'ACCEPTED', _count: {} }, linha('lote-1', 'ACCEPTED', 2),
  ]);
  assert.equal(mapa.get('lote-1').contagem.acceptedCount, 2);
  assert.equal(mapa.get('lote-1').contagem.pendingCount, 0);
  assert.equal(mapa.has(''), false);
});

test('varios lotes nao misturam contagem', () => {
  const mapa = agruparContagens([
    linha('a', 'RECEIVED', 2), linha('b', 'RECEIVED', 7), linha('a', 'FAILED', 1),
  ]);
  assert.equal(mapa.get('a').contagem.receivedCount, 2);
  assert.equal(mapa.get('a').contagem.failedCount, 1);
  assert.equal(mapa.get('b').contagem.receivedCount, 7);
  assert.equal(mapa.get('b').contagem.failedCount, 0);
});

test('cursor vai e volta sem perder instante nem id', () => {
  const cursor = { createdAt: new Date('2026-11-28T12:34:56.789Z'), id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' };
  const volta = decodificarCursor(codificarCursor(cursor));
  assert.equal(volta.createdAt.toISOString(), cursor.createdAt.toISOString());
  assert.equal(volta.id, cursor.id);
});

test('cursor invalido devolve null, e nao uma data silenciosamente errada', () => {
  for (const bruto of [
    null, undefined, 42, {}, '', 'qualquer-coisa', '2026-11-28T12:00:00.000Z',
    '2026-11-28T12:00:00.000Z|nao-e-uuid', 'ontem|f47ac10b-58cc-4372-a567-0e02b2c3d479',
    '2026-13-45T99:99:99.999Z|f47ac10b-58cc-4372-a567-0e02b2c3d479',
  ]) {
    assert.equal(decodificarCursor(bruto), null, String(bruto));
  }
});

test('tamanho de pagina e saneado: padrao, teto, e nunca "tudo"', () => {
  assert.equal(tamanhoDaPagina(undefined), TAMANHO_DA_PAGINA);
  assert.equal(tamanhoDaPagina(''), TAMANHO_DA_PAGINA);
  assert.equal(tamanhoDaPagina('25'), 25);
  assert.equal(tamanhoDaPagina(10), 10);
  assert.equal(tamanhoDaPagina(99999), TAMANHO_MAXIMO_DA_PAGINA, 'deixou pedir pagina ilimitada');
  for (const torto of ['0', '-5', 'abc', '1.5', {}, true]) {
    assert.equal(tamanhoDaPagina(torto), TAMANHO_DA_PAGINA, String(torto));
  }
});

test('ultima pagina diz que e a ultima', () => {
  const linhas = [1, 2, 3].map((n) => ({ id: `id-${n}`, createdAt: new Date(2026, 0, n) }));
  const pagina = montarPagina(linhas, 3);
  assert.equal(pagina.itens.length, 3);
  assert.equal(pagina.proximoCursor, null);
});

test('cursor sai do ultimo item DA PAGINA, nunca da linha extra lida', () => {
  // Esta e a escolha de keyset: a linha extra existe so para saber que ha mais.
  // Tirar o cursor dela puliria exatamente aquele registro na pagina seguinte.
  const linhas = [1, 2, 3, 4].map((n) => ({ id: `id-${n}`, createdAt: new Date(Date.UTC(2026, 0, n)) }));
  const pagina = montarPagina(linhas, 3);
  assert.equal(pagina.itens.length, 3);
  assert.equal(pagina.itens.at(-1).id, 'id-3');
  assert.match(pagina.proximoCursor, /\|id-3$/u, 'cursor saiu da linha extra e pularia um lote');
  assert.doesNotMatch(pagina.proximoCursor, /id-4/u);
});

test('pagina vazia nao inventa cursor', () => {
  const pagina = montarPagina([], 50);
  assert.deepEqual(pagina.itens, []);
  assert.equal(pagina.proximoCursor, null);
});
