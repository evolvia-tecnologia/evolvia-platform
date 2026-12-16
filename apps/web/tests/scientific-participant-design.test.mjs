import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
const panel = readFileSync(new URL('../components/scientific-author-panel.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../components/participant-area.module.css', import.meta.url), 'utf8');
test('jornada científica agrupa campos com títulos acessíveis e tokens Evolvia', () => {
  for (const name of ['authorship','identification','summary','details','documents']) {
    assert.ok(panel.includes('aria-labelledby="scientific-' + name + '"'));
    assert.ok(panel.includes('id="scientific-' + name + '"'));
  }
  assert.ok(css.includes('.scientificGroup'));
  assert.ok(css.includes('var(--color-brand-blue-700)'));
  assert.ok(css.includes('@media (max-width: 480px)'));
  assert.ok(panel.includes('aria-busy={busy}'));
});
