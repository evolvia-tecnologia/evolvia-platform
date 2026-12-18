import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('a jornada comum escolhe o evento antes da recuperação excepcional', async () => {
  const account = await read('app/participante/page.tsx');
  assert.match(account, /\/participant\/me/u);
  assert.match(account, /\/participant\/events\/\$\{encodeURIComponent\(slug\)\}\/sessions/u);
  assert.match(account, /<ParticipantArea[\s\S]*initialAccessToken=\{selected\.token\}/u);
  assert.match(account, /Voltar aos meus eventos/u);
  assert.ok(account.indexOf('dashboard.events.map') < account.indexOf('Preciso recuperar uma inscrição antiga'));
  assert.match(account, /onClick=\{\(\) => openEvent\(item\.slug\)\}/u);
  assert.match(account, /\/auth\/login/u);
});

test('detalhe e fila não contêm formulário de segunda autenticação', async () => {
  const [area, agenda, queue] = await Promise.all(['components/participant-area.tsx', 'components/participant-agenda.tsx', 'components/participant-activity-waitlist.tsx'].map(read));
  assert.doesNotMatch(area, /onSubmit=\{enter\}|identityDocument: document|setProtocol/u);
  assert.match(area, /initialAccessToken/u);
  assert.match(agenda, /<ParticipantActivityWaitlist slug=\{slug\} token=\{token\}/u);
  assert.doesNotMatch(queue, /identityDocument|protocol|<form/u);
});
