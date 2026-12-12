import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { identidadeDoEventoParaOperador } from '../src/operator-event-identity.ts';

/**
 * CL01-B — contrato de contexto operacional.
 *
 * Duas metades, e as duas são necessárias.
 *
 * A primeira é comportamento puro: o que a função devolve, com entrada boa e
 * com entrada estranha. Pode ser importada porque o módulo não tem decorator
 * nenhum, de propósito.
 *
 * A segunda lê CÓDIGO-FONTE como texto, e isso não é preguiça: repositório e
 * service têm decorators, o Node não os parseia, e sem `@prisma/client` nem
 * banco não há como executá-los aqui. O que essas asserções protegem é a parte
 * que um teste de unidade não alcança — a FORMA do `select` e a FORMA da
 * resposta. A rota de capacidades é a única do seu controller que dispensa
 * organizador; se alguém trocar a lista branca por um espalhamento do registro
 * do evento, nenhum teste de função pura notaria, e a rota passaria a entregar
 * status, datas e slug a quem só devia saber onde está.
 *
 * Cada recorte é conferido antes de ser usado: recorte vazio faria a asserção
 * passar por vacuidade, que é o mesmo verde falso que estes testes existem
 * para impedir.
 */

const REPOSITORIO = new URL('../src/operator-capability.repository.ts', import.meta.url);
const SERVICE = new URL('../src/operator-capability.service.ts', import.meta.url);
const repositorio = readFileSync(REPOSITORIO, 'utf8');
const servico = readFileSync(SERVICE, 'utf8');

// ---------------------------------------------------------------------------
// Comportamento da função pura
// ---------------------------------------------------------------------------

test('extrai nome do evento e da organização, sem espaço nas pontas', () => {
  const r = identidadeDoEventoParaOperador({
    name: '  Congresso de Cardiologia  ',
    organization: { name: '\tSociedade Mineira\n' },
  });
  assert.deepEqual(r, { nome: 'Congresso de Cardiologia', organizacao: 'Sociedade Mineira' });
});

test('devolve EXATAMENTE duas chaves, mesmo recebendo a linha inteira do evento', () => {
  // Esta é a asserção que importa para segurança: ela reprova um dia em que
  // alguém trocar a lista branca por `...evento`. Os campos abaixo existem no
  // modelo e nenhum deles é da conta do operador.
  const r = identidadeDoEventoParaOperador({
    id: 'evt-1',
    name: 'Evento',
    slug: 'evento',
    status: 'DRAFT',
    startDate: '2026-12-01T00:00:00.000Z',
    endDate: null,
    venue: 'Rua X, 10',
    estimatedAudience: 4000,
    ownerId: 'usr-9',
    organizationId: 'org-1',
    registrationMode: 'PAID',
    organization: { id: 'org-1', name: 'Org', slug: 'org', status: 'ACTIVE' },
  });
  assert.deepEqual(Object.keys(r).sort(), ['nome', 'organizacao']);
  assert.deepEqual(r, { nome: 'Evento', organizacao: 'Org' });
  for (const proibido of ['slug', 'status', 'startDate', 'venue', 'estimatedAudience', 'ownerId', 'id']) {
    assert.equal(Object.prototype.hasOwnProperty.call(r, proibido), false, `vazou ${proibido}`);
  }
});

test('organização ausente, nula ou sem nome não vira erro nem "null" escrito na tela', () => {
  for (const entrada of [
    { name: 'Evento' },
    { name: 'Evento', organization: null },
    { name: 'Evento', organization: {} },
    { name: 'Evento', organization: { name: null } },
  ]) {
    assert.deepEqual(
      identidadeDoEventoParaOperador(entrada),
      { nome: 'Evento', organizacao: '' },
      JSON.stringify(entrada),
    );
  }
});

test('valor que não é texto vira texto vazio, nunca [object Object] nem número', () => {
  for (const valor of [42, {}, [], true, null, undefined, new Date()]) {
    const r = identidadeDoEventoParaOperador({ name: valor, organization: { name: valor } });
    assert.deepEqual(r, { nome: '', organizacao: '' }, `name=${String(valor)}`);
  }
});

test('linha ausente ou de forma errada devolve identidade vazia, e não estoura', () => {
  for (const bruto of [null, undefined, 0, '', 'evento', [], true, Number.NaN]) {
    assert.deepEqual(identidadeDoEventoParaOperador(bruto), { nome: '', organizacao: '' }, String(bruto));
  }
});

test('texto só de espaço conta como ausente: a interface não deve mostrar nome em branco', () => {
  const r = identidadeDoEventoParaOperador({ name: '   ', organization: { name: '\n\t ' } });
  assert.deepEqual(r, { nome: '', organizacao: '' });
});

test('objeto sem protótipo funciona: a função não depende de herança', () => {
  const linha = Object.create(null);
  linha.name = 'Evento';
  linha.organization = { name: 'Org' };
  assert.deepEqual(identidadeDoEventoParaOperador(linha), { nome: 'Evento', organizacao: 'Org' });
});

// ---------------------------------------------------------------------------
// Forma do `select` no repositório
// ---------------------------------------------------------------------------

/** Recorta o corpo de `contextoDoAtor`, conferindo que o recorte é real. */
function corpoDoContexto() {
  const inicio = repositorio.indexOf('  async contextoDoAtor(');
  assert.notEqual(inicio, -1, 'não achei contextoDoAtor: as asserções abaixo não significariam nada');
  const resto = repositorio.slice(inicio + 1);
  const proximo = resto.indexOf('\n  /** Ações ativas');
  assert.notEqual(proximo, -1, 'não achei o fim do método');
  const bloco = resto.slice(0, proximo);
  assert.ok(bloco.includes('cliente.event.findUnique('), 'recorte não contém a consulta do evento');
  assert.ok(bloco.length > 400 && bloco.length < 2500, `recorte suspeito: ${bloco.length} bytes`);
  return bloco;
}

test('o evento é lido com lista branca de campos, e são exatamente estes quatro', () => {
  const bloco = corpoDoContexto();
  const inicio = bloco.indexOf('      select: {');
  assert.notEqual(inicio, -1, 'o select do evento tem de ser um bloco, para que as chaves sejam conferíveis');
  const fim = bloco.indexOf('\n      },', inicio);
  assert.notEqual(fim, -1, 'não achei o fim do select');
  const select = bloco.slice(inicio, fim);
  const chaves = [...select.matchAll(/^ {8}([a-zA-Z][A-Za-z0-9_]*):/gmu)].map((m) => m[1]);
  assert.deepEqual(
    chaves.sort(),
    ['capabilities', 'name', 'organization', 'organizationId'],
    'campo novo no select do evento: confira se ele pode ser visto por um OPERATOR antes de aceitar',
  );
});

test('a identidade do evento entra no contexto pela função de lista branca', () => {
  const bloco = corpoDoContexto();
  assert.ok(
    bloco.includes('evento: identidadeDoEventoParaOperador(evento),'),
    'sem esta linha o contexto não carrega identidade e o shell restrito volta a depender do wizard',
  );
});

test('o contexto NUNCA espalha a linha do evento nem a da organização', () => {
  const bloco = corpoDoContexto();
  assert.doesNotMatch(bloco, /\.\.\.evento/u, 'espalhar o evento vazaria todo campo futuro do modelo');
  assert.doesNotMatch(bloco, /\.\.\.membership/u, 'espalhar o membership vazaria dados de vínculo');
  assert.doesNotMatch(repositorio, /select: \{ \.\.\./u, 'select por espalhamento não é lista branca');
});

test('a organização continua vindo DO EVENTO, nunca de quem chamou', () => {
  // Invariante multi-tenant declarado no comentário do arquivo. Vale conferir
  // por máquina: é o que impede um id do token de ampliar alcance.
  const bloco = corpoDoContexto();
  assert.ok(bloco.includes('const organizationId = evento.organizationId;'));
  assert.ok(bloco.includes('if (!evento || !evento.organizationId) return null;'));
});

// ---------------------------------------------------------------------------
// Forma da resposta de autoatendimento
// ---------------------------------------------------------------------------

/** Recorta o corpo de `minhasAcoes`, conferindo que o recorte é real. */
function corpoDeMinhasAcoes() {
  const inicio = servico.indexOf('  async minhasAcoes(');
  assert.notEqual(inicio, -1, 'não achei minhasAcoes');
  const resto = servico.slice(inicio + 1);
  const proximo = resto.indexOf('\n  /** Histórico append-only');
  assert.notEqual(proximo, -1, 'não achei o fim do método');
  const bloco = resto.slice(0, proximo);
  assert.ok(bloco.includes('acoesPermitidas('), 'recorte não contém a decisão de política');
  assert.ok(bloco.length > 400 && bloco.length < 2000, `recorte suspeito: ${bloco.length} bytes`);
  return bloco;
}

test('a resposta de autoatendimento entrega a identidade do evento', () => {
  const bloco = corpoDeMinhasAcoes();
  assert.ok(
    bloco.includes('evento: contexto.evento,'),
    'sem identidade na resposta, o operador recebe tela sem saber de que evento ela é',
  );
});

test('a resposta tem exatamente quatro campos, e nenhum deles é o contexto inteiro', () => {
  const bloco = corpoDeMinhasAcoes();
  const inicio = bloco.indexOf('    return {');
  assert.notEqual(inicio, -1, 'não achei o retorno');
  const retorno = bloco.slice(inicio);
  const campos = [...retorno.matchAll(/^ {6}([a-zA-Z][A-Za-z0-9_]*):/gmu)].map((m) => m[1]);
  assert.deepEqual(
    campos.sort(),
    ['acoes', 'escopado', 'evento', 'papel'],
    'campo novo na resposta de uma rota que dispensa organizador: confira o que ele revela',
  );
  assert.doesNotMatch(retorno, /\.\.\.contexto/u, 'espalhar o contexto entregaria concessões e organizationId');
});

test('a identidade não substitui autorização: o 404 de não-membro continua antes dela', () => {
  const bloco = corpoDeMinhasAcoes();
  assert.ok(
    bloco.indexOf('this.contexto(') < bloco.indexOf('evento: contexto.evento,'),
    'a identidade só pode ser montada depois do portão que recusa quem não é membro',
  );
  assert.equal((servico.match(/NotFoundException\(/gu) || []).length, 1, 'o 404 continua em um único lugar');
});
