import test from 'node:test';
import assert from 'node:assert/strict';
import { validateScientificRichText as validate, scientificRichTextToEditorHtml } from '../lib/scientific-rich-text-contract.ts';

test('scientific symbols and combined marks survive without counting markup', () => {
  const input = { version: 1, runs: [{ text: 'p < 0.05', bold: true, italic: true }, { text: '\nA > B' }] };
  assert.deepEqual(validate(input, 14), { document: input, plainText: 'p < 0.05\nA > B' });
  assert.throws(() => validate(input, 13));
});
test('rejects HTML fields, event handlers, links, unknown versions and invalid marks', () => {
  for (const run of [{ text: 'x', html: '<img src=x onerror=alert(1)>' }, { text: 'x', href: 'javascript:alert(1)' }, { text: 'x', onclick: 'alert(1)' }, { text: 'x', bold: 'true' }]) {
    assert.throws(() => validate({ version: 1, runs: [run] }, 100));
  }
  assert.throws(() => validate({ version: 2, runs: [] }, 100));
});
test('literal markup remains text only; renderer must use text nodes, never innerHTML', () => {
  const text = '<script>alert(1)</script>';
  assert.equal(validate({ version: 1, runs: [{ text }] }, 100).plainText, text);
});
test('rejects excessive runs and control characters', () => {
  assert.throws(() => validate({ version: 1, runs: [{ text: 'a' }, { text: 'b' }] }, 10, 1));
  assert.throws(() => validate({ version: 1, runs: [{ text: 'a\u0000' }] }, 10));
});

test('accepts exact empty limit and rejects nonempty text at zero limit', () => {
  assert.deepEqual(validate({ version: 1, runs: [] }, 0), { document: { version: 1, runs: [] }, plainText: '' });
  assert.throws(() => validate({ version: 1, runs: [{ text: 'x' }] }, 0));
});
test('rejects nested markup payloads and invalid limit configuration', () => {
  assert.throws(() => validate({ version: 1, runs: [{ text: { html: '<svg onload=alert(1)>' } }] }, 100));
  assert.throws(() => validate({ version: 1, runs: [], html: '<script>' }, 100));
  for (const limit of [-1, NaN, Infinity, 1.5]) assert.throws(() => validate({ version: 1, runs: [] }, limit));
});

test('editor hydration escapes literal markup and preserves fixed marks and line breaks', () => {
  const input = { version: 1, runs: [{ text: '<img src=x onerror=alert(1)> &', bold: true, italic: true }, { text: '\np < 0.05' }] };
  assert.equal(scientificRichTextToEditorHtml(input, 100), '<p><strong><i>&lt;img src=x onerror=alert(1)&gt; &amp;</i></strong><br>p &lt; 0.05</p>');
  assert.throws(() => scientificRichTextToEditorHtml(input, 1));
  assert.throws(() => scientificRichTextToEditorHtml({ version: 1, runs: [{ text: 'x', href: 'https://example.com' }] }, 100));
});


test('rejects prototype-bearing runs and escapes entity-shaped payloads', () => {
  const inherited = Object.create({ bold: true });
  inherited.text = 'x';
  assert.throws(() => validate({ version: 1, runs: [inherited] }, 100));
  const text = '&lt;svg onload=alert(1)&gt;';
  assert.equal(scientificRichTextToEditorHtml({ version: 1, runs: [{ text }] }, 100), '<p>&amp;lt;svg onload=alert(1)&amp;gt;</p>');
});


test('astral code points count once across formatted runs', () => {
  const input = { version: 1, runs: [{ text: '🧬', bold: true }, { text: 'β' }] };
  assert.equal(validate(input, 2).plainText, '🧬β');
  assert.throws(() => validate(input, 1));
  assert.equal(scientificRichTextToEditorHtml(input, 2), '<p><strong>🧬</strong>β</p>');
});


test('hydration escapes quotes and ampersands and normalizes CRLF without enabling attributes', () => {
  const input = { version: 1, runs: [{ text: '"\' & <a href="javascript:alert(1)">\r\nnext', italic: true }] };
  assert.equal(scientificRichTextToEditorHtml(input, 100), '<p><i>&quot;&#39; &amp; &lt;a href=&quot;javascript:alert(1)&quot;&gt;<br>next</i></p>');
});

 test('canonical line endings count once even across formatting boundaries', () => {
  const input = { version: 1, runs: [{ text: 'a\r', bold: true }, { text: '\nb\r\nc\rd' }] };
  const result = validate(input, 7);
  assert.equal(result.plainText, 'a\nb\nc\nd');
  assert.deepEqual(result.document.runs, [{ text: 'a\n', bold: true }, { text: 'b\nc\nd' }]);
  assert.deepEqual(validate(result.document, 7), result);
  assert.throws(() => validate(input, 6));
  assert.equal(scientificRichTextToEditorHtml(input, 7), '<p><strong>a<br></strong>b<br>c<br>d</p>');
});


test('rejects malformed UTF-16 and split surrogate pairs', () => {
  for (const runs of [[{ text: '\uD800' }], [{ text: '\uDC00' }], [{ text: '\uD83E', bold: true }, { text: '\uDDEC' }]]) {
    const input = { version: 1, runs };
    assert.throws(() => validate(input, 100), /Invalid scientific Unicode/);
    assert.throws(() => scientificRichTextToEditorHtml(input, 100), /Invalid scientific Unicode/);
  }
  assert.equal(validate({ version: 1, runs: [{ text: '\uD83E\uDDEC' }] }, 1).plainText, '🧬');
});

test('requires own version, runs and text properties even with polluted Object.prototype', () => {
  for (const [key, value, input] of [
    ['version', 1, { runs: [] }],
    ['runs', [], { version: 1 }],
    ['text', 'inherited', { version: 1, runs: [{}] }],
  ]) {
    Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true });
    try {
      assert.throws(() => validate(input, 100));
    } finally {
      delete Object.prototype[key];
    }
  }
});

test('ignores inherited formatting flags rather than emitting markup', () => {
  Object.defineProperty(Object.prototype, 'bold', { value: true, configurable: true, writable: true });
  Object.defineProperty(Object.prototype, 'italic', { value: true, configurable: true, writable: true });
  try {
    const input = { version: 1, runs: [{ text: 'plain' }] };
    assert.equal(scientificRichTextToEditorHtml(input, 5), '<p>plain</p>');
  } finally {
    delete Object.prototype.bold;
    delete Object.prototype.italic;
  }
});
