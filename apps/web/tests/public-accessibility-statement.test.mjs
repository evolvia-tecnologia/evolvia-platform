import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function source(path) {
  return readFile(new URL(path, import.meta.url), 'utf8');
}

const FORBIDDEN = [
  /selo de acessibilidade/iu,
  /certifica[cç][aã]o WCAG/iu,
  /conforme à WCAG/iu,
  /conformidade total/iu,
  /WCAG 2\.2 AA certificado/iu,
];

test('rota pública de acessibilidade usa o artigo de ajuda tip', async () => {
  const page = await source('../app/acessibilidade/page.tsx');
  assert.match(page, /publicHelpArticle\('acessibilidade'\)/u);
  assert.match(page, /PublicHelpArticleView/u);
});

test('textos permanecem honestos e não afirmam selo ou conformidade homologada', async () => {
  const help = await source('../lib/public-help.ts');
  assert.match(help, /não declara conformidade WCAG 2\.2 AA/u);
  assert.match(help, /não apresenta selo/u);
  assert.match(help, /conformidade homologada/u);
  for (const pattern of FORBIDDEN) {
    assert.doesNotMatch(help, pattern, String(pattern));
  }
});
