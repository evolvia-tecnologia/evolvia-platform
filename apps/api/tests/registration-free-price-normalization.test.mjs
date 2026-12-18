import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const wizard = readFileSync(new URL('../src/event-wizard.service.ts', import.meta.url), 'utf8');
const politica = readFileSync(new URL('../src/registration-commercial-policy.ts', import.meta.url), 'utf8');

// Defeito observado em homologacao em 17/12/2026: a pagina do evento dizia
// "Gratuita" e a de inscricao dizia R$ 450,00 para a mesma categoria e o mesmo
// lote. As duas liam fontes diferentes — registrationMode e priceCents — e o
// banco guardava um estado que a propria politica declara ilegal, porque a
// troca de modelo gravava registrationMode e deixava os lotes intactos.

test('a politica declara ilegal lote com preco em evento gratuito', () => {
  assert.match(politica, /Eventos gratuitos só podem possuir lotes com preço zero/u);
});

test('trocar o modelo para gratuito zera o preco dos lotes do evento', () => {
  const trecho = wizard.slice(wizard.indexOf('private async persistEventData'));
  const corte = trecho.slice(0, trecho.indexOf('private async auditTimeZoneChange'));
  assert.ok(corte.length > 0, 'persistEventData nao encontrado');
  assert.match(corte, /answers\.registrationMode === RegistrationMode\.FREE/u);
  assert.match(corte, /tx\.eventRegistrationLot\.updateMany/u);
  assert.match(corte, /data:\s*\{\s*priceCents:\s*0\s*\}/u);
  // Escopo obrigatorio: zerar lote de outro evento seria pior que o defeito.
  assert.match(corte, /where:\s*\{\s*eventId,\s*organizationId\s*[,}]/u);
  assert.match(corte, /const organizationId = event\.organizationId;/u);
});

test('o zeramento acontece dentro da transacao que grava o modelo', () => {
  const trecho = wizard.slice(wizard.indexOf('private async persistEventData'));
  const corte = trecho.slice(0, trecho.indexOf('private async auditTimeZoneChange'));
  // Fora da transacao, uma falha deixaria o evento gratuito com lote pago.
  assert.ok(corte.indexOf('tx.event.update') < corte.indexOf('tx.eventRegistrationLot.updateMany'));
  assert.match(corte, /await tx\.eventRegistrationLot\.updateMany/u);
});
