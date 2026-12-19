/**
 * Regra de aprovacao do ensaio de origem do proxy Master (#757).
 *
 * O ensaio em si precisa de Docker, PostgreSQL e dois caminhos de rede, e nao
 * roda aqui. O que roda aqui e a REGRA: dado o que foi observado, o ensaio
 * aprova ou reprova? Sem isto, um erro meu na comparacao faria o ensaio passar
 * com topologia errada — que e o pior resultado possivel, porque viraria
 * evidencia publicada.
 *
 * Mora em `apps/web/tests/` porque o `test:unit` de `apps/web` e glob e o
 * Dockerfile de `apps/web` NAO executa testes. A familia `scripts/*.test.mjs`
 * e listada linha a linha no workflow, que eu nao tenho autorizacao para
 * editar; e `apps/api/tests/` e copiada para dentro da imagem da API, que
 * roda `test:unit` sem `scripts/` no contexto — foi o erro que me custou tres
 * jobs em 9aa1019d.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CABECALHOS_FORJADOS,
  CLIENTE_A,
  CLIENTE_B,
  FASES,
  FORJA,
  avaliarEnsaio,
  avaliarFase,
  avaliarIdentidadeDoPeer,
  relatar,
  executarFaseComJanela,
} from '../../../scripts/ensaio-proxy-origem.policy.mjs';

const hash = (c) => c.repeat(64);

test('os enderecos simulados sao reservados para documentacao', () => {
  // TEST-NET-2, RFC 5737. Se alguem trocar por endereco real, a evidencia
  // publicada passa a divulgar endereco de alguem.
  for (const endereco of [CLIENTE_A, CLIENTE_B, FORJA]) {
    assert.match(endereco, /^198\.51\.100\.\d{1,3}$/u, endereco);
  }
  assert.notEqual(CLIENTE_A, CLIENTE_B, 'dois clientes iguais nao medem distincao de origem');
  assert.ok(![CLIENTE_A, CLIENTE_B].includes(FORJA), 'a forja nao pode coincidir com um cliente real do ensaio');
});

test('X-Forwarded-For NAO esta entre os cabecalhos forjados, e os outros tres estao', () => {
  // XFF e o canal legitimo da borda. Poe-lo aqui mediria outra coisa.
  const nomes = Object.keys(CABECALHOS_FORJADOS).map((n) => n.toLowerCase());
  assert.ok(!nomes.includes('x-forwarded-for'), 'XFF nao e cabecalho forjado neste ensaio');
  assert.deepEqual(nomes.sort(), ['forwarded', 'x-forwarded-host', 'x-real-ip']);
});

test('pelo peer confiavel, dois clientes tem de dar DUAS origens', () => {
  const bom = avaliarFase('socket_dois_clientes', { distintas: 2, requisicoes: 2 });
  assert.equal(bom.aprovado, true);
  const colapso = avaliarFase('socket_dois_clientes', { distintas: 1, requisicoes: 2 });
  assert.equal(colapso.aprovado, false);
  assert.match(colapso.motivo, /colapsaram/u);
});

test('cabecalho forjado nao pode mudar a origem', () => {
  assert.equal(avaliarFase('socket_forja', { distintas: 1, requisicoes: 2 }).aprovado, true);
  const furo = avaliarFase('socket_forja', { distintas: 2, requisicoes: 2 });
  assert.equal(furo.aprovado, false);
  assert.match(furo.motivo, /falha grave/u);
});

test('por peer NAO confiavel, o X-Forwarded-For e ignorado e tudo colapsa numa origem', () => {
  // Aqui o esperado e o INVERSO da primeira fase, e isso e deliberado: uma
  // origem so e o comportamento CORRETO deste caminho. Ele nega legitimo em
  // vez de liberar forjado.
  assert.equal(avaliarFase('porta_dois_clientes', { distintas: 1, requisicoes: 2 }).aprovado, true);
  const furo = avaliarFase('porta_dois_clientes', { distintas: 2, requisicoes: 2 });
  assert.equal(furo.aprovado, false);
  assert.match(furo.motivo, /NAO confiavel/u);
});

test('zero origens com requisicao feita REPROVA: ensaio que nao mediu nao passou', () => {
  for (const fase of FASES) {
    const v = avaliarFase(fase, { distintas: 0, requisicoes: 2 });
    assert.equal(v.aprovado, false, fase);
    assert.match(v.motivo, /nao mediu nada/u);
  }
});

test('observacao malformada lanca, em vez de virar veredito', () => {
  assert.throws(() => avaliarFase('fase_inexistente', { distintas: 1, requisicoes: 1 }), /Fase desconhecida/u);
  for (const ruim of [{ requisicoes: 1 }, { distintas: -1, requisicoes: 1 }, { distintas: 1.5, requisicoes: 1 }]) {
    assert.throws(() => avaliarFase('socket_forja', ruim), /Observacao invalida/u);
  }
  for (const ruim of [{ distintas: 1 }, { distintas: 1, requisicoes: 0 }]) {
    assert.throws(() => avaliarFase('socket_forja', ruim), /Observacao invalida/u);
  }
});

test('fase ausente REPROVA o ensaio inteiro, e nao e silenciosamente ignorada', () => {
  const parcial = avaliarEnsaio({
    socket_dois_clientes: { distintas: 2, requisicoes: 2 },
    socket_forja: { distintas: 1, requisicoes: 2 },
  });
  assert.equal(parcial.aprovado, false);
  const ausente = parcial.vereditos.find((v) => v.fase === 'porta_dois_clientes');
  assert.equal(ausente.aprovado, false);
  assert.match(ausente.motivo, /nao executada/u);

  const completo = avaliarEnsaio({
    socket_dois_clientes: { distintas: 2, requisicoes: 2 },
    socket_forja: { distintas: 1, requisicoes: 2 },
    porta_dois_clientes: { distintas: 1, requisicoes: 2 },
  });
  assert.equal(completo.aprovado, true);
  assert.equal(completo.vereditos.length, FASES.length);
});

test('E1b aprova quando a origem MUDA ao ligar a confianca, e reprova quando nao muda', () => {
  const mudou = avaliarIdentidadeDoPeer({ semConfianca: hash('a'), comConfianca: hash('b') });
  assert.equal(mudou.aprovado, true);
  const naoMudou = avaliarIdentidadeDoPeer({ semConfianca: hash('a'), comConfianca: hash('a') });
  assert.equal(naoMudou.aprovado, false);
  assert.match(naoMudou.motivo, /Nao presumir gateway/u);
});

test('E1b exige hash de 64 hex: evita comparar undefined com undefined e chamar de aprovado', () => {
  for (const ruim of [
    { semConfianca: 'curto', comConfianca: hash('b') },
    { semConfianca: hash('a'), comConfianca: undefined },
    { semConfianca: hash('a'), comConfianca: 'Z'.repeat(64) },
  ]) {
    assert.throws(() => avaliarIdentidadeDoPeer(ruim), /64 hex/u);
  }
});

test('o relatorio nao emite hash nem endereco de cliente', () => {
  const texto = relatar(avaliarEnsaio({
    socket_dois_clientes: { distintas: 2, requisicoes: 2 },
    socket_forja: { distintas: 1, requisicoes: 2 },
    porta_dois_clientes: { distintas: 1, requisicoes: 2 },
  }));
  assert.match(texto, /ENSAIO APROVADO/u);
  assert.ok(!/[0-9a-f]{32}/u.test(texto), 'o relatorio emitiu algo com cara de hash');
  // O relatorio fala de origens e contagens, nunca do valor delas.
  assert.ok(!texto.includes(CLIENTE_A) && !texto.includes(CLIENTE_B) && !texto.includes(FORJA));
});

test('o relatorio de reprovacao diz QUAL fase caiu e por que', () => {
  const texto = relatar(avaliarEnsaio({
    socket_dois_clientes: { distintas: 1, requisicoes: 2 },
    socket_forja: { distintas: 1, requisicoes: 2 },
    porta_dois_clientes: { distintas: 1, requisicoes: 2 },
  }));
  assert.match(texto, /ENSAIO REPROVADO/u);
  assert.match(texto, /REPROVADO {2}socket_dois_clientes/u);
  assert.match(texto, /APROVADO {2}socket_forja/u);
});

test('fase reinicia integralmente na virada da janela e mede ambas as sondagens', async () => {
  let janela = '1', escritas = 0, chamadas = 0, resets = 0;
  const resultado = await executarFaseComJanela([1, 2], {
    janelaAtual: () => janela, zerar: () => { escritas = 0; resets++; },
    escritasDeOrigem: () => escritas, origensDistintas: () => 2,
    sondar: async () => { chamadas++; if (chamadas === 2) { janela = '2'; escritas = 0; } escritas++; return 400; },
  });
  assert.deepEqual(resultado, { distintas: 2, requisicoes: 2 });
  assert.equal(resets, 2); assert.equal(chamadas, 4);
});
test('fase sem gravacao na mesma janela reprova sem retry', async () => {
  let resets = 0;
  await assert.rejects(executarFaseComJanela([1], {
    janelaAtual: () => '1', zerar: () => { resets++; }, escritasDeOrigem: () => 0,
    origensDistintas: () => 0, sondar: async () => 401,
  }), /nao gravou exatamente uma origem/u);
  assert.equal(resets, 1);
});
test('viradas repetidas encerram com ensaio inconclusivo', async () => {
  let janela = 0, resets = 0;
  await assert.rejects(executarFaseComJanela([1], {
    janelaAtual: () => janela, zerar: () => { resets++; }, escritasDeOrigem: () => 1,
    origensDistintas: () => 1, sondar: async () => { janela++; return 400; },
  }), /ensaio inconclusivo/u);
  assert.equal(resets, 3);
});
