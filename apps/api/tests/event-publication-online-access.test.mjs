import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const servico = readFileSync(
  new URL('../src/event-publication/event-publication.service.ts', import.meta.url),
  'utf8',
);
const politica = readFileSync(
  new URL('../src/transmission-policy.ts', import.meta.url),
  'utf8',
);
const transmissao = readFileSync(
  new URL('../src/transmission.service.ts', import.meta.url),
  'utf8',
);

// A-03, observado em 18/12/2026. buildChecklist dava LOCATION por satisfeito com
// `event.format === EventFormat.ONLINE || Boolean(event.venue?.trim())`: evento
// online passava pelo formato sozinho e hibrido passava so com o local fisico.
// Resultado: nenhum evento online ou hibrido era obrigado a ter onde o
// participante entra antes de publicar.

test('o checklist tem um item proprio de acesso online', () => {
  assert.match(servico, /\|\s*'ONLINE_ACCESS'/u, 'ONLINE_ACCESS precisa estar no tipo do checklist');
  assert.match(servico, /code:\s*'ONLINE_ACCESS' as const/u);
  assert.match(servico, /label:\s*'Acesso online do participante'/u);
});

test('o item so aparece, e e obrigatorio, em evento online ou hibrido', () => {
  const inicio = servico.indexOf("code: 'ONLINE_ACCESS' as const");
  assert.ok(inicio > 0);
  const guarda = servico.slice(Math.max(0, inicio - 320), inicio);
  assert.match(guarda, /event\.format === EventFormat\.ONLINE \|\| event\.format === EventFormat\.HYBRID/u);
  const item = servico.slice(inicio, inicio + 220);
  assert.match(item, /required:\s*true/u);
});

test('a prontidao vem da capability de transmissao, ativa e com link valido', () => {
  const inicio = servico.indexOf('private async readOnlineAccessReady(');
  assert.ok(inicio > 0, 'leitura da capability nao encontrada');
  const corpo = servico.slice(inicio, servico.indexOf('private buildChecklist(', inicio));
  // Presencial nao tem acesso online a exigir.
  assert.match(corpo, /event\.format !== EventFormat\.ONLINE && event\.format !== EventFormat\.HYBRID\) return true/u);
  assert.match(corpo, /code: TRANSMISSION_CAPABILITY_CODE/u);
  assert.match(corpo, /row\?\.status !== CapabilityStatus\.ACTIVE\) return false/u);
  // Capability ativa com config invalida nao pode contar como acesso.
  assert.match(corpo, /readTransmission\(row\.config\) !== null/u);
});

test('o codigo da capability vem de um lugar so', () => {
  assert.match(politica, /export const TRANSMISSION_CAPABILITY_CODE = 'transmission';/u);
  assert.match(transmissao, /const CODE = TRANSMISSION_CAPABILITY_CODE;/u);
  // Se cada lado escrever a string por conta propria, uma divergencia faz o
  // portao aprovar evento online sem acesso sem que nada reclame.
  assert.doesNotMatch(servico, /code:\s*'transmission'/u);
});

test('o portao de transicao consulta o acesso online antes de montar o checklist', () => {
  const inicio = servico.indexOf('const onlineAccessReady = await this.readOnlineAccessReady(tx, lockedEvent);');
  assert.ok(inicio > 0, 'a transicao precisa ler o acesso online dentro da transacao');
  const depois = servico.slice(inicio, inicio + 420);
  assert.match(depois, /this\.buildChecklist\(lockedEvent, publication, readiness, onlineAccessReady\)/u);
  assert.match(depois, /checklist\.filter\(\(item\) => item\.required && !item\.ready\)/u);
});
