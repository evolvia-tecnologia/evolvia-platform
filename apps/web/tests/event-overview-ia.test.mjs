import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const dash = await readFile(new URL('../components/event-admin-dashboard.tsx', import.meta.url), 'utf8');

test('visão geral concentra datas, localização/formato e contas no financeiro', () => {
  assert.match(dash, /LOCALIZAÇÃO E FORMATO/u);
  assert.match(dash, /Local, endereço e formato/u);
  assert.match(dash, /eventFormatReviewHref/u);
  assert.match(dash, /FINANCEIRO/u);
  assert.match(dash, /hasPayment && <article className=\{styles\.card\}>/u);
  assert.doesNotMatch(dash, /EvaScreenSupport/u);
  assert.doesNotMatch(dash, /eyebrow\}>OPERAÇÃO<\/p>\s*<h3>Contas do evento/u);
});
