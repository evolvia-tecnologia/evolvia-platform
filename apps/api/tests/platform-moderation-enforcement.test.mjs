import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESTADOS, OPERACOES, barradasPor } from '../src/platform-moderation-policy.ts';
import {
  PONTOS_DE_CONSUMO,
  estadoDe,
  podeOperar,
  revalidarModeracao,
  travarEventoParaModeracao,
} from '../src/platform-moderation-enforcement.ts';

const RAIZ_SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');
const ESTADOS_CONHECIDOS = ESTADOS;

test('evento SEM linha de moderação se comporta como hoje', () => {
  for (const linha of [null, undefined]) {
    assert.equal(estadoDe(linha), 'ATIVO');
    for (const o of OPERACOES) {
      assert.equal(podeOperar(linha, o).permitido, true,
        `${o} foi barrada sem moderação: aplicar a migration bloquearia todo evento existente`);
    }
  }
});

test('linha com estado irreconhecível NEGA, ao contrário da ausência', () => {
  for (const state of ['', 'ativo', 'ATIVO ', 42, null, undefined, {}, 'DELETADO']) {
    const d = podeOperar({ state }, 'nova_inscricao');
    assert.equal(d.estado, 'INDETERMINADO', `aceitou state=${JSON.stringify(state)}`);
    assert.equal(d.permitido, false);
  }
  assert.equal(estadoDe({}), 'INDETERMINADO', 'linha sem campo state é malformada, não ativa');
});

test('os três estados reconhecidos atravessam para a política', () => {
  assert.equal(podeOperar({ state: 'ATIVO' }, 'nova_inscricao').permitido, true);
  assert.equal(podeOperar({ state: 'SUSPENSO' }, 'nova_inscricao').permitido, false);
  assert.equal(podeOperar({ state: 'REMOVIDO' }, 'listagem_publica').permitido, false);
  assert.equal(podeOperar({ state: 'SUSPENSO' }, 'listagem_publica').permitido, true);
});

test('leitura administrativa e histórico passam em qualquer estado', () => {
  for (const state of ['ATIVO', 'SUSPENSO', 'REMOVIDO']) {
    for (const o of ['leitura_administrativa', 'historico_e_auditoria']) {
      assert.equal(podeOperar({ state }, o).permitido, true, `${state} barrou ${o}`);
    }
  }
});

test('operação desconhecida nega, mesmo em evento ativo', () => {
  for (const o of ['', 'qualquer', undefined, null, 42]) {
    assert.equal(podeOperar({ state: 'ATIVO' }, o).permitido, false, `liberou operação ${String(o)}`);
    assert.equal(podeOperar(null, o).permitido, false, `liberou operação ${String(o)} sem linha`);
  }
});

test('toda operação do catálogo tem ponto de consumo nomeado', () => {
  const cobertas = new Set(PONTOS_DE_CONSUMO.map((p) => p.operacao));
  for (const o of OPERACOES) {
    assert.ok(cobertas.has(o), `operação "${o}" existe e nunca é consultada: efeito que não existe`);
  }
  for (const ponto of PONTOS_DE_CONSUMO) {
    assert.ok(OPERACOES.includes(ponto.operacao), `ponto cita operação inexistente: ${ponto.operacao}`);
    assert.ok(ponto.onde.length > 0 && ponto.efeitoEsperado.length > 0, `ponto incompleto: ${ponto.operacao}`);
  }
});

test('a decisão devolve o estado observado, para a mensagem não mentir', () => {
  assert.equal(podeOperar({ state: 'SUSPENSO' }, 'nova_inscricao').estado, 'SUSPENSO');
  assert.equal(podeOperar(null, 'nova_inscricao').estado, 'ATIVO');
  assert.equal(podeOperar({ state: 'x' }, 'nova_inscricao').estado, 'INDETERMINADO');
});

// --- a fiação virou contrato, e não mais promessa ---------------------------
//
// Acrescentado com a decisão de 12/12/2026: a moderação deixou de escrever
// `Event.status`, então a restrição passou a depender INTEIRAMENTE destes
// pontos. Antes, um ponto sem guard ainda era barrado de raspão porque o evento
// saía de `PUBLISHED`. Agora não há rede, e por isso o que era documentação
// passa a ser conferido contra o código.
test('toda operação que algum estado barra tem guarda LIGADA e conferível no código', () => {
  const barradas = new Set(ESTADOS_CONHECIDOS.flatMap((estado) => barradasPor(estado)));
  assert.ok(barradas.size >= 5, `só ${barradas.size} operações barradas: a varredura encolheu`);

  for (const operacao of barradas) {
    const pontos = PONTOS_DE_CONSUMO.filter((p) => p.operacao === operacao);
    assert.ok(pontos.length > 0, `${operacao} é barrada e não tem ponto de consumo nomeado`);
    const ligados = pontos.filter((p) => p.ligado);
    assert.ok(ligados.length > 0,
      `${operacao} é barrada e nenhum ponto está ligado: sem Event.status, isso é operação LIBERADA`);

    for (const ponto of ligados) {
      assert.ok(ponto.arquivos.length > 0, `${operacao}: ponto ligado sem arquivo declarado`);
      // TODO-nenhum: a exigência é de TODOS os arquivos, e não de ao menos um.
      // Com "ao menos um", apagar a guarda de seis dos sete caminhos passaria
      // calado enquanto o sétimo sobrasse — e foi justamente caminho sem
      // guarda o que a varredura de 12/12/2026 encontrou.
      for (const relativo of ponto.arquivos) {
        const caminho = join(RAIZ_SRC, relativo);
        assert.ok(existsSync(caminho), `${operacao}: ${relativo} não existe`);
        assert.ok(readFileSync(caminho, 'utf8').includes(`'${operacao}'`),
          `${operacao}: ${relativo} está declarado como guarda e não consulta a operação`);
      }
    }
  }
});

test('operação nunca barrada não precisa de guarda, e isso é deliberado', () => {
  const barradas = new Set(ESTADOS_CONHECIDOS.flatMap((estado) => barradasPor(estado)));
  for (const ponto of PONTOS_DE_CONSUMO.filter((p) => !p.ligado)) {
    assert.equal(barradas.has(ponto.operacao), false,
      `${ponto.operacao} é barrada por algum estado e está marcada como não ligada`);
    assert.ok(/nunca barrad/u.test(ponto.efeitoEsperado),
      `${ponto.operacao} não está ligada e o efeito esperado não diz que ela nunca é barrada`);
  }
});

// --- matrícula em atividade (decisão do fundador, 13/12/2026) ----------------
//
// SUSPENSO e REMOVIDO barram matrícula nova e entrada nova em fila. O que estes
// casos protegem é a OUTRA metade da decisão: cancelar, desistir e recusar
// continuam possíveis, porque prender alguém numa atividade de evento sob
// apuração seria o contrário do que a moderação existe para fazer.
//
// Estático de propósito: os dois serviços importam `@nestjs/common` e
// `@prisma/client`, então não rodam em suíte pura. Ler o texto detecta o que
// importa — a guarda sumir de onde deve estar, ou aparecer onde não pode.
test('matrícula nova e entrada na fila são barradas em SUSPENSO e em REMOVIDO', () => {
  for (const estado of ['SUSPENSO', 'REMOVIDO']) {
    assert.ok(barradasPor(estado).includes('nova_matricula_em_atividade'),
      `${estado} deixou passar matrícula nova em atividade`);
  }
  assert.equal(barradasPor('ATIVO').includes('nova_matricula_em_atividade'), false,
    'ATIVO barrou matrícula: a moderação passou a atrapalhar evento sem moderação');
});

test('cancelar, desistir e recusar continuam fora da guarda de moderação', () => {
  const agenda = readFileSync(join(RAIZ_SRC, 'participant-agenda.service.ts'), 'utf8');
  const fila = readFileSync(join(RAIZ_SRC, 'activity-waitlist.service.ts'), 'utf8');

  // A guarda tem de estar nos caminhos que CRIAM participação.
  for (const [fonte, nome, metodos] of [
    [agenda, 'participant-agenda.service.ts', ['private async enrollOnce(', '  async confirmRequested(']],
    [fila, 'activity-waitlist.service.ts', ['private async joinOnce(', 'private async promoteOnce(']],
  ]) {
    for (const metodo of metodos) {
      // A DEFINIÇÃO, e não a chamada: procurar só o nome acharia o call site e
      // o teste passaria por olhar o corpo errado.
      const i = fonte.indexOf(metodo);
      assert.ok(i >= 0, `${nome}: ${metodo.trim()} desapareceu`);
      const corpo = fonte.slice(i, i + 2600);
      assert.ok(corpo.includes('exigirModeracaoLiberada'),
        `${nome}: ${metodo.trim()} deixou de consultar a moderação`);
    }
  }

  // E NÃO pode estar nos caminhos que liberam vaga ou devolvem direito.
  for (const [fonte, nome, metodos] of [
    [agenda, 'participant-agenda.service.ts', ['async cancel(', 'async declineRequested(']],
    [fila, 'activity-waitlist.service.ts', ['async leave(']],
  ]) {
    for (const metodo of metodos) {
      const i = fonte.indexOf(metodo);
      assert.ok(i >= 0, `${nome}: ${metodo} desapareceu`);
      // O corpo termina no próximo método do mesmo nível, seja ele `async` ou
      // `private` — parar só em `async` deixaria a janela invadir o método
      // seguinte e o teste reprovaria por olhar código de outro lugar.
      const seguintes = ['\n  async ', '\n  private '].map((marca) => fonte.indexOf(marca, i + metodo.length))
        .filter((pos) => pos > 0);
      const ate = seguintes.length > 0 ? Math.min(...seguintes) : -1;
      const corpo = fonte.slice(i, ate > 0 ? ate : i + 1800);
      assert.equal(corpo.includes('exigirModeracaoLiberada'), false,
        `${nome}: ${metodo} passou a ser barrado pela moderação — a decisão preserva desistência e cancelamento`);
    }
  }
});

// --- o ponto único de escrita de presença -----------------------------------
//
// `check-in-record.ts` é o único caminho de escrita de presença do produto, e
// tem três chamadores: o balcão, o check-in por credencial e a catraca. Os dois
// últimos eram barrados apenas de raspão, por `EventStatus.PUBLISHED`, e
// voltariam a registrar presença em evento suspenso quando a moderação parou de
// escrever `Event.status`.
//
// Este teste é estático de propósito: `check-in-record.ts` importa
// `@prisma/client`, logo não roda em suíte pura. Conferir o texto do arquivo
// detecta o que importa aqui — a guarda ter sido removida, ou ter descido para
// depois da primeira escrita.
test('as seis funções de escrita de presença chamam a guarda antes de qualquer coisa', () => {
  const caminho = join(RAIZ_SRC, 'check-in-record.ts');
  assert.ok(existsSync(caminho), 'check-in-record.ts não existe');
  const fonte = readFileSync(caminho, 'utf8');

  assert.ok(fonte.includes("'acesso_operacional'"),
    'check-in-record.ts não consulta acesso_operacional');
  assert.ok(/\| 'MODERATION'/u.test(fonte),
    "CheckInRecordError perdeu o código MODERATION: o balcão deixa de traduzir a recusa");

  const funcoes = [
    'recordCheckIn',
    'reverseCheckIn',
    'recordMaterial',
    'reverseMaterial',
    'recordDayPresence',
    'reverseDayPresence',
  ];
  for (const nome of funcoes) {
    const i = fonte.indexOf(`export async function ${nome}(`);
    assert.ok(i >= 0, `${nome} não é mais exportada de check-in-record.ts`);
    const corpo = fonte.slice(i);
    const abre = corpo.indexOf('> {\n');
    assert.ok(abre > 0, `${nome}: não achei o início do corpo`);
    const primeiras = corpo.slice(abre + 4).split('\n').slice(0, 2).join('\n');
    assert.ok(primeiras.includes('await exigirModeracaoLiberada(tx, scope)'),
      `${nome} não chama a guarda de moderação como primeira instrução`);
  }
});

// --- revalidação dentro da transação operacional ----------------------------

/** Cliente transacional de mentira que registra COMO foi consultado. */
function leitorFalso(state, { falhar = false, falharTrava = false } = {}) {
  const consultas = [];
  const tx = {
    // Método (não arrow): espelha o Prisma — extrair `$queryRaw` e reembrulhar
    // em `{ $queryRaw }` perde o `this` e explode no check-in real.
    async $queryRaw(strings, ...values) {
      if (this !== tx || typeof this.platformEventModeration?.findUnique !== 'function') {
        throw new TypeError('$queryRaw chamado sem this do TransactionClient');
      }
      consultas.push({
        tipo: 'trava',
        sql: strings.join('?'),
        values,
      });
      if (falharTrava) throw new Error('falha injetada na trava');
      return [{ id: values[0] }];
    },
    platformEventModeration: {
      async findUnique(args) {
        consultas.push({ tipo: 'leitura', args });
        if (falhar) throw new Error('falha injetada na leitura');
        return state === undefined ? null : { state };
      },
    },
  };
  return { consultas, tx };
}

test('a trava por evento usa FOR UPDATE em Event, inclusive sem linha de moderação', async () => {
  const { tx, consultas } = leitorFalso(undefined);
  await travarEventoParaModeracao(tx, 'evt-1');
  assert.equal(consultas.length, 1);
  assert.match(consultas[0].sql, /SELECT "id" FROM "Event" WHERE "id" = \? FOR UPDATE/u);
  assert.deepEqual(consultas[0].values, ['evt-1']);
});

test('revalidar SEM travarEvento só relê — contrato da fila Serializable', async () => {
  const { tx, consultas } = leitorFalso('ATIVO');
  await revalidarModeracao(tx, 'evt-1', 'acesso_operacional');
  assert.equal(consultas.filter((c) => c.tipo === 'trava').length, 0,
    'FOR UPDATE global em Event serializa a disputa de vaga da waitlist');
  assert.equal(consultas.length, 1);
  assert.equal(consultas[0].tipo, 'leitura');
  assert.deepEqual(consultas[0].args, { where: { eventId: 'evt-1' }, select: { state: true } });
});

test('revalidar COM travarEvento trava Event antes de ler — fecha TOCTOU do balcão', async () => {
  const { tx, consultas } = leitorFalso('ATIVO');
  await revalidarModeracao(tx, 'evt-1', 'acesso_operacional', { travarEvento: true });
  assert.equal(consultas.length, 2, 'faltou trava ou leitura: a janela continua aberta');
  assert.equal(consultas[0].tipo, 'trava', 'ler sem travar deixa a suspensão concorrente passar');
  assert.match(consultas[0].sql, /FOR UPDATE/u);
  assert.deepEqual(consultas[0].values, ['evt-1']);
  assert.equal(consultas[1].tipo, 'leitura');
  assert.deepEqual(consultas[1].args, { where: { eventId: 'evt-1' }, select: { state: true } },
    'ler fora da transação, ou sem o eventId, reabriria a janela que a trava fecha');
});

test('revalidar relê a moderação pelo PRÓPRIO tx, e não por um cliente global', async () => {
  const { tx, consultas } = leitorFalso('ATIVO');
  await revalidarModeracao(tx, 'evt-1', 'nova_matricula_em_atividade');
  const leituras = consultas.filter((c) => c.tipo === 'leitura');
  assert.equal(leituras.length, 1, 'a revalidação não releu nada: a janela continua inteira');
  assert.deepEqual(leituras[0].args, { where: { eventId: 'evt-1' }, select: { state: true } },
    'ler fora da transação, ou sem o eventId, reabriria a janela que isto fecha');
});

test('revalidar permite evento sem linha e evento ATIVO', async () => {
  for (const state of [undefined, 'ATIVO']) {
    const { tx } = leitorFalso(state);
    await revalidarModeracao(tx, 'evt-1', 'acesso_operacional');
    await revalidarModeracao(tx, 'evt-1', 'acesso_operacional', { travarEvento: true });
  }
});

test('revalidar BARRA o que o estado barra, e nomeia operação e estado', async () => {
  for (const [state, operacao] of [
    ['SUSPENSO', 'acesso_operacional'],
    ['SUSPENSO', 'nova_inscricao'],
    ['SUSPENSO', 'novo_pagamento'],
    ['REMOVIDO', 'listagem_publica'],
  ]) {
    const { tx } = leitorFalso(state);
    await assert.rejects(() => revalidarModeracao(tx, 'evt-1', operacao), (erro) => {
      assert.equal(erro.name, 'ModeracaoBloqueouError');
      assert.equal(erro.operacao, operacao);
      assert.equal(erro.estado, state);
      return true;
    }, `${state} deixou passar ${operacao}`);
  }
});

test('revalidar falha FECHADA: estado e operação desconhecidos barram', async () => {
  for (const state of ['', 'ativo', 'DELETADO', 42]) {
    const { tx } = leitorFalso(state);
    await assert.rejects(() => revalidarModeracao(tx, 'evt-1', 'acesso_operacional'),
      { name: 'ModeracaoBloqueouError' }, `estado ${String(state)} não barrou`);
  }
  const { tx } = leitorFalso('ATIVO');
  await assert.rejects(() => revalidarModeracao(tx, 'evt-1', 'operacao_inventada'),
    { name: 'ModeracaoBloqueouError' }, 'operação desconhecida não barrou');
});

test('revalidar NÃO engole falha de leitura: erro de banco sobe e desfaz a transação', async () => {
  const { tx } = leitorFalso('ATIVO', { falhar: true });
  await assert.rejects(() => revalidarModeracao(tx, 'evt-1', 'acesso_operacional'), /falha injetada/u,
    'engolir a falha de leitura permitiria gravar sem saber se o evento está barrado');
});

test('revalidar COM travarEvento NÃO engole falha da trava: sem lock a janela reabre', async () => {
  const { tx, consultas } = leitorFalso('ATIVO', { falharTrava: true });
  await assert.rejects(
    () => revalidarModeracao(tx, 'evt-1', 'acesso_operacional', { travarEvento: true }),
    /falha injetada na trava/u,
  );
  assert.equal(consultas.filter((c) => c.tipo === 'leitura').length, 0,
    'ler depois de falha na trava decidiria sem serializar com o escritor');
});

test('travarEvento sem $queryRaw falha FECHADO antes de decidir', async () => {
  const tx = {
    platformEventModeration: {
      findUnique: async () => {
        throw new Error('não deveria ler sem trava');
      },
    },
  };
  await assert.rejects(
    () => revalidarModeracao(tx, 'evt-1', 'acesso_operacional', { travarEvento: true }),
    /travarEvento exige tx\.\$queryRaw/u,
  );
});

test('revalidar COM travarEvento preserva this do $queryRaw (regressão smoke check-in)', async () => {
  const { tx, consultas } = leitorFalso('ATIVO');
  await revalidarModeracao(tx, 'evt-1', 'acesso_operacional', { travarEvento: true });
  assert.equal(consultas[0]?.tipo, 'trava');
  // Se o código voltar a `{ $queryRaw: tx.$queryRaw }` sem bind, o fake acima
  // (e o Prisma no CI) lança TypeError — o smoke POST /check-in virava 500.
});

test('toda operação barrada passa pela revalidação sem exceção de forma', async () => {
  // Varredura: nenhuma operação barrada pode ter tratamento especial que a
  // deixe passar dentro da transação.
  for (const estado of ESTADOS_CONHECIDOS) {
    for (const operacao of OPERACOES) {
      const { tx } = leitorFalso(estado);
      const barrada = barradasPor(estado).includes(operacao);
      if (barrada) {
        await assert.rejects(() => revalidarModeracao(tx, 'evt-1', operacao),
          { name: 'ModeracaoBloqueouError' }, `${estado}/${operacao} passou e deveria barrar`);
      } else {
        await revalidarModeracao(tx, 'evt-1', operacao);
      }
    }
  }
});
