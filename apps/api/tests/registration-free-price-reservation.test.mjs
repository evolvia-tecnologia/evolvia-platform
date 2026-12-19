import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const reservas = readFileSync(
  new URL('../src/registration-reservations.service.ts', import.meta.url),
  'utf8',
);

// Defeito observado em homologacao em 17/12/2026: o evento QA 17-12 foi criado
// como pago (lote "Profissional", R$ 450,00) e depois convertido para gratuito.
// A pagina do evento passou a dizer "Gratuita" e a de inscricao continuou
// dizendo R$ 450,00 para a mesma categoria e o mesmo lote. A causa esta na
// origem (corrigida em PR separada: a troca de modelo nao zerava os lotes),
// mas enquanto houver linha antiga no banco a leitura publica e a reserva
// precisam recusar o preco residual. Sem isso, a reserva gratuita nasce com
// basePriceCents/finalPriceCents do preco antigo e o relatorio financeiro
// registra dinheiro que ninguem pagou.

const inicioDaOferta = reservas.indexOf('const activeReservation = {');

test('a oferta publica nao anuncia preco em evento gratuito', () => {
  assert.ok(inicioDaOferta > 0, 'ancora da oferta publica nao encontrada');
  const guarda = reservas.slice(Math.max(0, inicioDaOferta - 900), inicioDaOferta);
  assert.match(guarda, /event\.registrationMode === RegistrationMode\.FREE/u);
  assert.match(guarda, /lot\.priceCents = 0/u);
});

test('a reserva de evento gratuito nasce valendo zero', () => {
  const marca = reservas.indexOf('lotPrices.set(');
  assert.ok(marca > 0, 'lotPrices.set nao encontrado');
  const trecho = reservas.slice(marca, reservas.indexOf('const paid =', marca));
  assert.ok(trecho.length > 0, 'trecho da reserva nao delimitado');
  assert.match(
    trecho,
    /event\.registrationMode === RegistrationMode\.FREE \? 0 : lot\.priceCents/u,
  );
  // O estado anterior herdava o preco do lote sem olhar o modelo do evento.
  assert.doesNotMatch(trecho, /lotPrices\.set\(demand\.lotId, lot\.priceCents\);/u);
});

test('a reserva individual usa a base normalizada na cobrança e nos dois registros', () => {
  const inicio = reservas.indexOf('  async reserve(');
  const trecho = reservas.slice(inicio);
  assert.ok(inicio > 0);
  assert.match(trecho, /const basePriceCents = event\.registrationMode === RegistrationMode\.FREE \? 0 : lot\.priceCents;/u);
  assert.match(trecho, /calculateRegistrationPrice\(basePriceCents, discountPercent\)/u);
  assert.equal((trecho.match(/^\s+basePriceCents,$/gmu) ?? []).length, 2);
  assert.doesNotMatch(trecho, /basePriceCents: lot\.priceCents/u);
});
