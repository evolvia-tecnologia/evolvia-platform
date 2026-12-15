import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('ficha pública e fila herdam o perfil do SSR sem forçar vocabulário de ingresso', async () => {
  const [registration, waitlist] = await Promise.all([
    read('app/evento/[slug]/inscricao/page.tsx'),
    read('app/evento/[slug]/inscricao/fila/page.tsx'),
  ]);
  assert.match(registration, /fetchPublicEventProfile\(slug\)/u);
  assert.match(registration, /initialProfileCode=\{profile\.profileCode\}/u);
  assert.match(registration, /initialEventType=\{profile\.eventType\}/u);
  assert.match(registration, /publicPageTitle\('registration'/u);
  assert.match(waitlist, /fetchPublicEventProfile\(slug\)/u);
  assert.match(waitlist, /initialProfileCode=\{profile\.profileCode\}/u);
  assert.match(waitlist, /publicPageTitle\('waitlist'/u);
});

test('inscrição conserva o cabeçalho público e a conta tem skip link focável', async () => {
  const registration = await read('app/evento/[slug]/inscricao/page.tsx');
  assert.match(registration, /className="skip-link" href="#registration-main"/u);
  assert.match(registration, /<PublicSiteHeader current="evento" \/>/u);
  assert.match(registration, /<div id="registration-main" tabIndex=\{-1\}>/u);
  const account = await read('app/participante/page.tsx');
  assert.match(account, /className="skip-link" href="#participant-main"/u);
  assert.match(account, /id="participant-main"[\s\S]*tabIndex=\{-1\}/u);
});

test('rotas legadas do participante e da fila convergem para Meus eventos', async () => {
  for (const path of ['app/evento/[slug]/participante/page.tsx', 'app/evento/[slug]/participante/fila/page.tsx']) {
    const source = await read(path);
    assert.match(source, /robots: \{ index: false, follow: false \}/u);
    assert.match(source, /redirect\('\/participante'\)/u);
    assert.doesNotMatch(source, /<ParticipantArea|<ParticipantActivityWaitlist|fetchPublicEventProfile|accessToken|searchParams/u);
  }
  const helper = await read('lib/public-api.ts');
  assert.match(helper, /AbortSignal\.timeout\(timeoutMs\)/u);
  assert.match(helper, /PUBLIC_API_FETCH_TIMEOUT_MS = 5_000/u);
  assert.match(helper, /EMPTY_PUBLIC_EVENT_PROFILE/u);
});

test('ficha pública retorna ao evento e área sem sessão retorna à conta', async () => {
  const [form, area] = await Promise.all([
    read('components/public-registration-form.tsx'),
    read('components/participant-area.tsx'),
  ]);
  assert.match(form, /Inscrição indisponível[\s\S]*Voltar ao evento/u);
  assert.match(form, /← Voltar ao evento/u);
  assert.match(area, /<Link href="\/participante">Acessar meus eventos<\/Link>/u);
});
