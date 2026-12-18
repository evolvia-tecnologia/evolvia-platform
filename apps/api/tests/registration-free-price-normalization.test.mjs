import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const wizard = readFileSync(new URL('../src/event-wizard.service.ts', import.meta.url), 'utf8');
const reservas = readFileSync(new URL('../src/registration-reservations.service.ts', import.meta.url), 'utf8');
const politica = readFileSync(new URL('../src/registration-commercial-policy.ts', import.meta.url), 'utf8');

// Contexto do defeito: a politica comercial ja recusava preco em evento gratuito,
// mas so ao salvar o catalogo. A troca de modelo gravava registrationMode e deixava
// os lotes intactos, entao um evento convertido para gratuito ficava com lote de
// R$ 450,00 no banco — estado que a propria politica declara ilegal. A pagina do
// evento lia registrationMode e dizia "Gratuita"; a de inscricao lia priceCents e
// dizia R$ 450,00; e a reserva nascia com basePriceCents do preco antigo.

test('a politica continua declarando ilegal lote com preco em evento gratuito', () => {
  assert.match(politica, /Eventos gratuitos só podem possuir lotes com preço zero/u);
});

test('trocar o modelo para gratuito zera o preco dos lotes do evento', () => {
  const trecho = wizard.slice(wizard.indexOf('private async persistEventData'));
  const corte = trecho.slice(0, trecho.indexOf('private async auditTimeZoneChange'));
  assert.match(corte, /answers\.registrationMode === RegistrationMode\.FREE/u);
  assert.match(corte, /tx\.eventRegistrationLot\.updateMany/u);
  assert.match(corte, /data:\s*\{\s*priceCents:\s*0\s*\}/u);
  // Precisa ser escopado ao evento e a organizacao: zerar lote de outro evento
  // seria pior que o defeito original.
  assert.match(corte, /where:\s*\{\s*eventId,\s*organizationId: event\.organizationId/u);
});

test('a oferta publica nao anuncia preco em evento gratuito', () => {
  // Ancora na montagem da oferta publica: o bloco imediatamente anterior a
  // activeReservation, e nao na primeira mensagem igual do arquivo.
  const fim = reservas.indexOf('const activeReservation = {');
  assert.ok(fim > 0, 'montagem da oferta publica nao encontrada');
  const corte = reservas.slice(fim - 900, fim);
  assert.match(corte, /event\.registrationMode === RegistrationMode\.FREE/u);
  assert.match(corte, /lot\.priceCents = 0/u);
});

test('a reserva de evento gratuito nasce valendo zero', () => {
  const corte = reservas.slice(reservas.indexOf('lotPrices.set('), reservas.indexOf('const paid ='));
  assert.match(corte, /event\.registrationMode === RegistrationMode\.FREE \? 0 : lot\.priceCents/u);
});

test('as tres camadas existem: origem, leitura e reserva', () => {
  // Uma so nao basta. A origem corrige o dado novo; a leitura protege os eventos
  // ja corrompidos; a reserva impede que o pedido nasca errado com dado sujo.
  const camadas = [
    /tx\.eventRegistrationLot\.updateMany/u.test(wizard),
    /lot\.priceCents = 0/u.test(reservas),
    /RegistrationMode\.FREE \? 0 : lot\.priceCents/u.test(reservas),
  ];
  assert.deepEqual(camadas, [true, true, true]);
});
