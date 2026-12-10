import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCommunicationMessage } from '../dist/event-communication-render.js';

test('G6.8: conteúdo da prévia converte título, alinhamento, lista, link, estilos e texto alternativo', () => {
  const body = '## Título\n\n@center [[fmt serif 24 blue]]**Aviso**[[/fmt]]\n\n- *Item*\n- [Site](https://example.test/info)';
  const result = renderCommunicationMessage(body);
  assert.equal(result.textoSimples, 'Título\n\nAviso\n\n- Item\n- Site (https://example.test/info)');
  assert.match(result.html, /<h3>Título<\/h3>/u);
  assert.match(result.html, /text-align:center/u);
  assert.match(result.html, /font-size:24px;color:#0b64e5/u);
  assert.match(result.html, /<strong>Aviso<\/strong>/u);
  assert.match(result.html, /<ul><li><em>Item<\/em><\/li>/u);
  assert.match(result.html, /href="https:\/\/example.test\/info"/u);
  assert.doesNotMatch(result.html, /\[\[fmt|@center/u);
});
test('G6.8: HTML legado escapado, link perigoso não vira âncora e marcador inválido bloqueia entrega', () => {
  const result = renderCommunicationMessage('<img src=x onerror=alert(1)> [X](javascript:alert(1))');
  assert.match(result.html, /&lt;img/u);
  assert.doesNotMatch(result.html, /<img|<a /u);
  assert.equal(renderCommunicationMessage('[[fmt serif 24 blue]]sem fechamento'), null);
});
