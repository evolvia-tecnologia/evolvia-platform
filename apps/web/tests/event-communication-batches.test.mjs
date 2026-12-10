import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function loadPanel(api) {
  const filename = fileURLToPath(new URL('../components/event-communication-batches.tsx', import.meta.url));
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const compiled = new Module(filename);
  compiled.require = name => {
    if (name === '../lib/api') return { api };
    if (name === '../lib/event-communication-draft') return { communicationDraftId: () => crypto.randomUUID() };
    if (name.endsWith('.css')) return { default: {} };
    return require(name);
  };
  compiled._compile(source, filename);
  return compiled.exports.default;
}

test('prepara só a versão conferida e reutiliza a chave após resposta perdida', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const requests = [];
  const Component = loadPanel(async (path, options) => {
    if (!options) return { batches: [], sendingAvailable: false };
    requests.push({ path, body: JSON.parse(options.body) });
    if (requests.length === 1) throw Error('Resposta indisponível');
    return { id: requests[0].body.id, status: 'PREPARED' };
  });
  const props = { eventId: 'evento-A', draft: { id: 'draft', revision: 3, subject: 'Aviso' },
    filters: { audience: 'CONFIRMED_REGISTRATIONS', categoryIds: ['b','a'], payment: 'PAID', filterMode: 'OR' } };
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(Component, props)); });
  t.after(() => act(async () => tree.unmount()));
  const prepare = () => tree.root.findAllByType('button').find(b => b.children.includes('Preparar lote'));
  await act(async () => prepare().props.onClick());
  await act(async () => prepare().props.onClick());
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].path, '/events/evento-A/communication/batches');
  assert.deepEqual(requests[0].body.filters, { categoryIds: ['a','b'], payment: 'PAID',
    audience: 'CONFIRMED_REGISTRATIONS', filterMode: 'OR' });
  assert.equal(requests[0].body.draftRevision, 3);
  await act(async () => tree.update(React.createElement(Component, { ...props, draft: null })));
  assert.equal(prepare().props.disabled, true);
});

test('histórico só oferece autorização se o backend habilitar e o lote estiver preparado', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const requests = [];
  const batch = { id: 'lote', draftId: 'd', draftRevision: 4, status: 'PREPARED', recipientCount: 2,
    receivedCount: 0, createdAt: '2026-11-24T00:00:00Z' };
  let enabled = false;
  const Component = loadPanel(async (path, options) => {
    if (!options) return { batches: [batch], sendingAvailable: enabled };
    requests.push(path);
    batch.status = 'SENDING';
  });
  const prior = globalThis.window;
  globalThis.window = { confirm: () => false };
  t.after(() => { if (prior === undefined) delete globalThis.window; else globalThis.window = prior; });
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(Component, { eventId: 'evento-B', history: true })); });
  t.after(() => act(async () => tree.unmount()));
  const button = name => tree.root.findAllByType('button').find(b => b.children.includes(name));
  assert.ok(button('Cancelar lote'));
  assert.equal(button('Autorizar envio'), undefined);
  enabled = true;
  await act(async () => button('Atualizar histórico').props.onClick());
  await act(async () => button('Autorizar envio').props.onClick());
  assert.equal(requests.length, 0);
  globalThis.window.confirm = () => true;
  await act(async () => button('Autorizar envio').props.onClick());
  assert.deepEqual(requests, ['/events/evento-B/communication/batches/lote/start']);
  assert.equal(button('Autorizar envio'), undefined);
  assert.equal(button('Cancelar lote'), undefined);
});

test('histórico detalha resultados distintos sem oferecer novo envio', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const batch = { id: 'lote-misto', draftRevision: 1, recipientCount: 4, status: 'PARTIAL',
    receivedCount: 1, failedCount: 1, cancelledCount: 2, createdAt: '2026-11-24T13:00:00Z' };
  const Component = loadPanel(async () => ({ batches: [batch], sendingAvailable: true }));
  let tree;
  await act(async () => {
    tree = renderer.create(React.createElement(Component, { eventId: 'evento-A', history: true }));
  });
  t.after(() => act(async () => tree.unmount()));
  const item = tree.root.findByType('li');
  assert.match(item.findByType('strong').children.join(''), /Resultados distintos/);
  const details = item.findAllByType('span').map(span => span.children.join('')).join(' ');
  assert.match(details, /Recebidos: 1/);
  assert.match(details, /Falhas: 1/);
  assert.match(details, /Cancelados: 2/);
  assert.equal(item.findAllByType('button').length, 0);
});

test('cancelamento confirmado libera nova chave compartilhada; resultado incerto preserva a chave', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const previous = globalThis.window;
  globalThis.window = { confirm: () => true };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const requests = [];
  const sharedRequestKey = { current: null };
  let batch = null, loseCancel = true;
  const Component = loadPanel(async (path, options) => {
    if (!options) return { batches: batch ? [batch] : [], sendingAvailable: false };
    if (path.endsWith('/cancel')) {
      if (loseCancel) throw Error('Resposta perdida');
      batch = { ...batch, status: 'CANCELLED' };
      return batch;
    }
    const payload = JSON.parse(options.body);
    requests.push(payload.id);
    batch = { ...payload, recipientCount: 1, receivedCount: 0, status: 'PREPARED', createdAt: '2026-11-24T00:00:00Z' };
    return batch;
  });
  const props = { eventId: 'evento-A', draft: { id: 'draft', revision: 1, subject: 'Aviso' },
    filters: { audience: 'CONFIRMED_REGISTRATIONS', categoryIds: [], payment: 'ALL', filterMode: 'AND' }, sharedRequestKey };
  let prepare, history;
  await act(async () => { prepare = renderer.create(React.createElement(Component, props)); });
  await act(async () => prepare.root.findAllByType('button').find(b => b.children.includes('Preparar lote')).props.onClick());
  await act(async () => { history = renderer.create(React.createElement(Component, { ...props, history: true })); });
  t.after(() => act(async () => { prepare.unmount(); history.unmount(); }));
  const cancel = () => history.root.findAllByType('button').find(b => b.children.includes('Cancelar lote'));
  await act(async () => cancel().props.onClick());
  assert.equal(sharedRequestKey.current.id, requests[0]);
  loseCancel = false;
  await act(async () => cancel().props.onClick());
  assert.equal(sharedRequestKey.current, null);
  await act(async () => prepare.root.findAllByType('button').find(b => b.children.includes('Preparar lote')).props.onClick());
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0], requests[1]);
});

test('histórico navega para lotes antigos e retorna à primeira página', async t => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  const first = { id: 'novo', draftRevision: 1, recipientCount: 1, receivedCount: 0, status: 'PREPARED', createdAt: '2026-11-24T00:00:00Z' };
  const Component = loadPanel(async path => {
    calls.push(path);
    return path.includes('?cursor=') ? { batches: [{ ...first, id: 'antigo', recipientCount: 7 }], sendingAvailable: false, nextCursor: null }
      : { batches: [first], sendingAvailable: false, nextCursor: 'novo' };
  });
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(Component, { eventId: 'evento-A', history: true })); });
  t.after(() => act(async () => tree.unmount()));
  const button = name => tree.root.findAllByType('button').find(b => b.children.includes(name));
  await act(async () => button('Próxima página').props.onClick());
  assert.match(tree.root.findByType('strong').children.join(''), /7 destinatários/);
  await act(async () => button('Primeira página').props.onClick());
  assert.match(tree.root.findByType('strong').children.join(''), /1 destinatários/);
  assert.deepEqual(calls, ['/events/evento-A/communication/batches', '/events/evento-A/communication/batches?cursor=novo', '/events/evento-A/communication/batches']);
});
