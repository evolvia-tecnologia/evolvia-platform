// Cross-app contract: run in the monorepo, not the isolated API image.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('G6.8: parser de prévia e transporte não divergem silenciosamente', () => {
  const web = readFileSync(new URL('../apps/web/lib/public-rich-text.ts', import.meta.url), 'utf8').trim();
  const api = readFileSync(new URL('../apps/api/src/event-communication-render.ts', import.meta.url), 'utf8');
  const start = 'export type PublicRichInline =';
  assert.ok(web.includes(start), 'Parser canônico não encontrado.');
  const canonical = web.slice(web.indexOf(start));
  assert.ok(api.includes(canonical), 'Atualize o espelho do parser e teste a equivalência da prévia.');
});
