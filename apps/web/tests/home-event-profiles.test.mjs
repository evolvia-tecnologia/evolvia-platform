import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function homeSource() {
  return readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
}

async function pickerSource() {
  return readFile(new URL('../components/public-profile-picker.tsx', import.meta.url), 'utf8');
}

async function profileCatalogSource() {
  return readFile(new URL('../lib/event-profile-catalog.ts', import.meta.url), 'utf8');
}

test('Home e Wizard compartilham um único catálogo de perfis', async () => {
  const [home, picker, catalog] = await Promise.all([homeSource(), pickerSource(), profileCatalogSource()]);

  assert.match(home, /import \{ findEventProfileGroup \} from '\.\.\/lib\/event-profile-catalog'/u);
  assert.match(picker, /EVENT_PROFILE_GROUPS, findEventProfileGroup/u);
  assert.match(picker, /EVENT_PROFILE_GROUPS\.map/u);
  assert.match(picker, /family\.options\.map/u);
  assert.doesNotMatch(picker, /EVENT_PROFILE_GROUPS\s*=/u);
  assert.match(catalog, /value: 'Corrida', icon: '◎', title: 'Corrida'/u);

  for (const group of [
    'Científicos e acadêmicos',
    'Corporativos e capacitação',
    'Feiras e exposições',
    'Entretenimento',
    'Comunidades, causas e esportes',
    'Outros perfis',
  ]) {
    assert.match(catalog, new RegExp(group, 'u'), group);
  }
});

test('Home mostra uma família por vez e esconde a versão interna', async () => {
  const [home, picker] = await Promise.all([homeSource(), pickerSource()]);

  assert.match(home, /<h2 id="home-hero-title">Seu evento começa com uma conversa\.<\/h2>/u);
  assert.doesNotMatch(home, /EVOLVIA CORE v0\.2/u);
  assert.doesNotMatch(home, /<h1(?:\s|>)/u);
  const discovery = await readFile(new URL('../components/public-discovery-strip.tsx', import.meta.url), 'utf8');
  assert.equal((discovery.match(/<h1(?:\s|>)/gu) || []).length, 1,
    'a descoberta fornece o único título principal da composição');
  assert.match(picker, /<h3 id=\{\x60home-profile-/u,
    'família permanece subordinada ao h2 do herói');
  assert.match(picker, /Voltar às famílias/u);
  assert.match(picker, /criação do evento/u);
  assert.doesNotMatch(picker, /Wizard/u);
  assert.doesNotMatch(home, /max-height/u);
});

test('Home restaura e persiste somente tipos válidos do catálogo', async () => {
  const source = await homeSource();

  assert.match(source, /findEventProfileGroup\(parsed\.eventType\)/u);
  assert.match(source, /setSelectedEventType\(readPersistedEventType\(\)\)/u);
  assert.match(source, /JSON\.stringify\(\{ \.\.\.previous, eventType \}\)/u);
  assert.match(source, /evolvia_wizard_prestart_v2/u);
});

test('seletores públicos mantêm nome, estado e anúncio para tecnologia assistiva', async () => {
  const [home, picker, css] = await Promise.all([
    homeSource(),
    pickerSource(),
    readFile(new URL('../components/public-profile-picker.module.css', import.meta.url), 'utf8'),
  ]);

  assert.match(home, /id="event-type-question"/u);
  assert.match(picker, /role="group"/u);
  assert.match(picker, /aria-labelledby=\{`home-profile-\$\{family\.id\}`\}/u);
  assert.match(picker, /aria-pressed=\{selected\}/u);
  assert.match(picker, /aria-live="polite"/u);
  assert.match(css, /\.families:focus-visible \{\s*outline: 3px solid var\(--color-focus-on-light\);/u);
  assert.match(css, /@media \(max-width: 390px\)/u);
  assert.match(css, /min-height: 44px/u);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}/iu);
  assert.doesNotMatch(css, /max-height/u);
});

test('jornada inicial preserva landmark, salto e foco na composição atual', async () => {
  const [home, picker] = await Promise.all([homeSource(), pickerSource()]);
  assert.equal([...home.matchAll(/<main\b/gu)].length, 1);
  assert.match(home, /href="#main-content">Pular para o conteúdo principal<\/a>/u);
  assert.match(home, /<main id="main-content"[^>]*tabIndex=\{-1\}/u);
  assert.match(home, /aria-labelledby="home-hero-title"/u);
  assert.match(picker, /focusElement\('home-profile-families'\)/u);
  assert.match(picker, /focusElement\(\x60home-profile-\$\{group\.id\}\x60\)/u);
  assert.match(picker, /<strong>\{group\.label\}<\/strong>/u);
  assert.match(picker, /<span>\{group\.description\}<\/span>/u);
  assert.match(picker, /<strong>\{profile\.title\}<\/strong>/u);
  assert.match(picker, /<span>\{profile\.description\}<\/span>/u);
  assert.match(picker, /aria-hidden="true">Selecionado/u);
  assert.doesNotMatch(picker, /onKeyDown|onKeyPress|tabIndex=\{0\}/u);
});

test('home mantém CTAs públicos e reutiliza a vitrine existente', async () => {
  const home = await homeSource();
  assert.deepEqual([...new Set([...home.matchAll(/href="([^"]+)"/gu)].map(m => m[1]))], ['#main-content', '/cadastro', '/eventos']);
  assert.match(home, /<PublicEventsPreview \/>/u);
  assert.doesNotMatch(home, /href=["']\/api\/|organizationSecret|fetch\(/u);
});

test('home preserva reflow e alvos dos CTAs sem cortar conteúdo', async () => {
  const css = await readFile(new URL('../app/home-viewport.module.css', import.meta.url), 'utf8');
  assert.match(css, /\.primaryActions :global\(a\) \{[^}]*min-height: 44px/u);
  assert.match(css, /\.primaryActions :global\(a\):focus-visible \{[^}]*outline: 3px solid var\(--color-focus-on-light\)/u);
  assert.match(css, /@media \(max-width: 768px\) \{[^}]*min-height: auto/u);
  assert.match(css, /@media \(max-width: 520px\) \{ \.primaryActions \{[^}]*flex-direction: column/u);
  assert.match(css, /@media \(max-width: 390px\)[\s\S]*padding: var\(--space-16\)/u);
  assert.doesNotMatch(css, /white-space:\s*nowrap|text-overflow:\s*ellipsis|-webkit-line-clamp|overflow:\s*hidden/u);
});
