import assert from 'node:assert/strict';
import test from 'node:test';
import { ACOES, decidirModeracao } from '../src/platform-moderation-policy.ts';
import {
  LIMITE_DA_CORRELACAO,
  LIMITE_DO_STATUS,
  ModeracaoDesatualizadaError,
  ModeracaoNaoGravavelError,
  acaoNoBanco,
  aplicarPlano,
  planejarGravacao,
} from '../src/platform-moderation-transaction.ts';

const STATUS_DO_EVENTO = ['DRAFT', 'SETUP', 'HOMOLOGATION', 'READY_TO_PUBLISH', 'PUBLISHED', 'FINISHED', 'CANCELLED'];

const pedido = (extra = {}) => ({
  acao: 'suspender',
  estadoAtual: 'ATIVO',
  statusDoEvento: 'PUBLISHED',
  ehMaster: true,
  atorUserId: 'master-1',
  classificacao: 'VIOLACAO_DE_REGRA',
  motivo: 'Denúncia confirmada.',
  referenciaDoCaso: 'CASO-2026-001',
  ...extra,
});

const entrada = (extra = {}) => ({
  eventId: 'evt-1',
  organizationId: 'org-1',
  acao: 'suspender',
  classificacao: 'VIOLACAO_DE_REGRA',
  linhaAtual: null,
  statusDoEvento: 'PUBLISHED',
  atorUserId: 'master-1',
  correlationId: 'corr-1',
  ...extra,
});

/**
 * Cliente transacional de mentira: registra a ORDEM das escritas.
 *
 * `contagens` existe para simular plano desatualizado: as escritas
 * condicionais decidem por contagem de linhas afetadas, e contagem zero é o
 * caso que importa — é por ele que uma moderação concorrente é recusada em vez
 * de sobrescrever a outra.
 */
function clienteFalso(falharEm = '', contagens = {}) {
  const chamadas = [];
  const registrar = (nome, retorno = {}) => async (args) => {
    if (falharEm === nome) throw new Error(`falha injetada em ${nome}`);
    chamadas.push({ nome, args });
    return retorno;
  };
  const conta = (nome) => registrar(nome, { count: contagens[nome] ?? 1 });
  return {
    chamadas,
    tx: {
      // Mesma trava de `revalidarModeracao`: fecha o TOCTOU com o balcão.
      async $queryRaw(strings, ...values) {
        if (falharEm === 'trava') throw new Error('falha injetada em trava');
        chamadas.push({ nome: 'trava', args: { sql: strings.join('?'), values } });
        return [{ id: values[0] }];
      },
      platformEventModeration: { create: registrar('moderacao'), updateMany: conta('moderacao') },
      platformEventModerationEvent: { create: registrar('trilha') },
      // ARMADILHA, e não omissão: `ClienteTransacional` não declara `event`,
      // então este ramo é inalcançável enquanto a decisão de 12/12/2026 valer.
      // Ele existe para que, se alguém voltar a escrever `Event.status` aqui, a
      // escrita APAREÇA em `chamadas` e os casos abaixo reprovem — em vez de o
      // teste quebrar com "cannot read property of undefined", que é falha de
      // andaime e não de comportamento.
      event: {
        update: registrar('ESCREVEU_EM_EVENT'),
        updateMany: conta('ESCREVEU_EM_EVENT'),
        upsert: registrar('ESCREVEU_EM_EVENT'),
      },
    },
  };
}

/** Nenhuma escrita em `Event`, afirmado sobre a sequência inteira. */
const semEscritaEmEvent = (chamadas, onde) => {
  const invasoras = chamadas.filter((c) => c.nome === 'ESCREVEU_EM_EVENT');
  assert.deepEqual(invasoras, [],
    `${onde}: a moderação voltou a escrever em Event — ${invasoras.length} escrita(s)`);
};

// --- nomeação da ação -------------------------------------------------------

test('toda ação da política tem equivalente no banco, e só elas', () => {
  for (const acao of ACOES) {
    assert.equal(typeof acaoNoBanco(acao), 'string', acao);
    assert.equal(acaoNoBanco(acao), acao.toUpperCase());
  }
  assert.equal(acaoNoBanco('banir'), null);
  assert.equal(acaoNoBanco(''), null);
  assert.equal(acaoNoBanco(null), null);
  // Herdado de Object.prototype não é ação: sem hasOwnProperty isto viraria função.
  assert.equal(acaoNoBanco('toString'), null);
  assert.equal(acaoNoBanco('constructor'), null);
});

// --- o que NÃO vira escrita -------------------------------------------------

test('veredito recusado não produz escrita alguma', () => {
  const veredito = decidirModeracao(pedido({ ehMaster: false }));
  assert.equal(veredito.permitido, false);
  const plano = planejarGravacao(entrada({ veredito }));
  assert.equal(plano.gravar, false);
  assert.equal(plano.motivo, 'veredito_nao_permitido');
  assert.equal(plano.moderacao, null);
  assert.equal(plano.trilha, null);
});

test('veredito idempotente não vira trilha, e se distingue de recusa', () => {
  // Liberar evento que já está ATIVO: nada a fazer, e não é erro. Gravar uma
  // linha de trilha aqui inventaria uma mudança de estado que não houve.
  const veredito = decidirModeracao(pedido({ acao: 'liberar', estadoAtual: 'ATIVO' }));
  assert.equal(veredito.idempotente, true);
  const plano = planejarGravacao(entrada({ acao: 'liberar', veredito }));
  assert.equal(plano.gravar, false);
  assert.equal(plano.motivo, 'nada_a_fazer');
  assert.equal(plano.trilha, null);
});

test('aplicarPlano recusa plano não gravável em vez de escrever parcialmente', async () => {
  const veredito = decidirModeracao(pedido({ ehMaster: false }));
  const plano = planejarGravacao(entrada({ veredito }));
  const { tx, chamadas } = clienteFalso();
  await assert.rejects(() => aplicarPlano(tx, plano), ModeracaoNaoGravavelError);
  assert.equal(chamadas.length, 0, 'houve escrita a partir de um plano recusado');
});

// --- as duas CHECK, conferidas antes de qualquer escrita --------------------

// Substitui os dois casos das `CHECK` de fotografia, que deixaram de existir
// junto com a coluna. O que precisa ser garantido mudou de nível: não é mais
// "a fotografia está coerente", é "não há status de evento em jogo". Este caso
// percorre as quatro ações, os três estados e os sete status, e afirma as duas
// coisas de uma vez — o plano não carrega status, e a aplicação não escreve em
// `Event`.
test('NENHUMA ação escreve em Event, em nenhum estado, vindo de nenhum status', async () => {
  let aplicados = 0;
  for (const acao of ACOES) {
    for (const partida of [
      { estadoAtual: 'ATIVO', linha: null },
      { estadoAtual: 'SUSPENSO', linha: { state: 'SUSPENSO' } },
      { estadoAtual: 'REMOVIDO', linha: { state: 'REMOVIDO', previousState: 'SUSPENSO' } },
    ]) {
      for (const statusDoEvento of STATUS_DO_EVENTO) {
        const veredito = decidirModeracao(pedido({
          acao, estadoAtual: partida.estadoAtual, statusDoEvento,
          estadoAnterior: partida.linha?.previousState ?? 'SUSPENSO',
          permitirSemSuspensaoPrevia: true, segundaAprovacaoPor: 'master-2',
        }));
        if (!veredito.permitido) continue;
        const plano = planejarGravacao(entrada({
          acao, veredito, statusDoEvento, linhaAtual: partida.linha,
          segundaAprovacaoPor: 'master-2',
        }));
        const onde = `${acao} de ${partida.estadoAtual} com status ${statusDoEvento}`;
        assert.equal(plano.gravar, true, `${onde}: ${plano.motivo}`);
        assert.equal('statusDoEventoNovo' in plano, false, `${onde}: plano voltou a carregar status`);
        assert.equal('originalEventStatus' in plano.moderacao, false, `${onde}: escrita voltou a ter fotografia`);
        assert.equal('originalEventStatus' in plano.linhaResultante, false, `${onde}: linha resultante tem fotografia`);

        const { tx, chamadas } = clienteFalso();
        await aplicarPlano(tx, plano);
        semEscritaEmEvent(chamadas, onde);
        assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao', 'trilha'], `${onde}: ordem ou número de escritas mudou`);
        aplicados += 1;
      }
    }
  }
  // Número EXATO, e não mínimo: 4 ações x 3 estados x 7 status dão 84
  // combinações, das quais 35 têm veredito permitido — suspender só de ATIVO
  // (7), liberar só de SUSPENSO (7), remover de ATIVO e de SUSPENSO (14),
  // restaurar só de REMOVIDO (7). Um mínimo passaria tanto se a varredura
  // encolhesse quanto se uma transição nova fosse liberada sem ninguém notar.
  assert.equal(aplicados, 35, `aplicadas ${aplicados} transições, esperadas 35`);
});

test('status terminal não precisa de regra própria: nada é escrito em Event de todo modo', async () => {
  for (const statusDoEvento of ['FINISHED', 'CANCELLED']) {
    const veredito = decidirModeracao(pedido({ statusDoEvento }));
    const plano = planejarGravacao(entrada({ veredito, statusDoEvento }));
    assert.equal(plano.gravar, true);
    assert.equal(plano.trilha.eventStatusObserved, statusDoEvento,
      'a trilha tem de registrar que o evento já estava encerrado quando foi moderado');
    const { tx, chamadas } = clienteFalso();
    await aplicarPlano(tx, plano);
    semEscritaEmEvent(chamadas, `moderar evento ${statusDoEvento}`);
  }
});

test('toda transição permitida pela política gera plano gravável', () => {
  const partidas = [
    { estadoAtual: 'ATIVO', linha: null },
    { estadoAtual: 'SUSPENSO', linha: { state: 'SUSPENSO' } },
    { estadoAtual: 'REMOVIDO', linha: { state: 'REMOVIDO', previousState: 'SUSPENSO' } },
    { estadoAtual: 'REMOVIDO', linha: { state: 'REMOVIDO', previousState: 'ATIVO' } },
  ];
  let permitidas = 0;
  for (const { estadoAtual, linha } of partidas) {
    for (const acao of ACOES) {
      const veredito = decidirModeracao(pedido({
        acao, estadoAtual,
        estadoAnterior: linha?.previousState ?? null,
        statusDoEvento: 'PUBLISHED',
        permitirSemSuspensaoPrevia: true,
        segundaAprovacaoPor: 'master-2',
      }));
      if (!veredito.permitido) continue;
      permitidas += 1;
      const plano = planejarGravacao(entrada({
        acao, veredito, linhaAtual: linha,
        statusDoEvento: 'PUBLISHED', segundaAprovacaoPor: 'master-2',
      }));
      assert.equal(plano.gravar, true, `${estadoAtual} -> ${acao}: ${plano.motivo}`);
      assert.equal(plano.linhaResultante.state, veredito.estadoNovo, `${estadoAtual} -> ${acao}`);
    }
  }
  assert.ok(permitidas >= 6, `só ${permitidas} transições permitidas: a varredura não cobriu o esperado`);
});

// --- a propriedade que impede publicar o que nunca foi publicado ------------

// --- a escrita de estado não carrega coluna de status -----------------------

// Era "preservar a fotografia OMITE a coluna no update". A fotografia saiu do
// esquema, então não há o que omitir nem o que preservar. O que precisa seguir
// garantido é que a escrita de estado não carregue coluna de status alguma —
// mandá-la agora seria erro de banco.
test('a escrita da moderação não carrega nenhuma coluna de status', () => {
  const veredito = decidirModeracao(pedido({
    acao: 'remover', estadoAtual: 'SUSPENSO',
    statusDoEvento: 'PUBLISHED', segundaAprovacaoPor: 'master-2',
  }));
  const plano = planejarGravacao(entrada({
    acao: 'remover', veredito, statusDoEvento: 'PUBLISHED',
    linhaAtual: { state: 'SUSPENSO' }, segundaAprovacaoPor: 'master-2',
  }));
  assert.equal(plano.gravar, true);
  for (const coluna of ['originalEventStatus', 'eventStatusBefore', 'eventStatusAfter', 'status']) {
    assert.equal(Object.prototype.hasOwnProperty.call(plano.moderacao, coluna), false,
      `a escrita voltou a carregar ${coluna}`);
  }
  assert.equal(plano.moderacao.previousState, 'SUSPENSO',
    'o estado anterior continua necessário: é o que a restauração lê');
});

// "ida e volta devolve o status EXATO" e "liberar apaga a fotografia" saíram
// daqui: as duas descreviam o desfazer de uma escrita que não acontece mais. O
// que sobra, e é mais forte, está no caso exaustivo acima — o status do evento
// nunca entra no plano, então não há ida, volta nem fotografia a apagar.
test('liberar devolve a linha a ATIVO sem nenhum vestígio de status', () => {
  const veredito = decidirModeracao(pedido({
    acao: 'liberar', estadoAtual: 'SUSPENSO', statusDoEvento: 'DRAFT',
  }));
  const plano = planejarGravacao(entrada({
    acao: 'liberar', veredito, statusDoEvento: 'DRAFT',
    linhaAtual: { state: 'SUSPENSO' },
  }));
  assert.equal(plano.gravar, true);
  assert.equal(plano.moderacao.state, 'ATIVO');
  assert.equal(plano.moderacao.previousState, null);
  assert.equal('originalEventStatus' in plano.moderacao, false);
  assert.equal(plano.trilha.eventStatusObserved, 'DRAFT',
    'a trilha registra que o evento era rascunho quando foi liberado');
});

// --- previousState ----------------------------------------------------------

test('previousState é guardado ao entrar em REMOVIDO e limpo ao sair', () => {
  const remover = decidirModeracao(pedido({
    acao: 'remover', estadoAtual: 'SUSPENSO',
    statusDoEvento: 'SUSPENDED', segundaAprovacaoPor: 'master-2',
  }));
  const planoRemover = planejarGravacao(entrada({
    acao: 'remover', veredito: remover, statusDoEvento: 'SUSPENDED',
    linhaAtual: { state: 'SUSPENSO' },
    segundaAprovacaoPor: 'master-2',
  }));
  assert.equal(planoRemover.moderacao.previousState, 'SUSPENSO');

  const restaurar = decidirModeracao(pedido({
    acao: 'restaurar', estadoAtual: 'REMOVIDO', estadoAnterior: 'SUSPENSO',
    statusDoEvento: 'SUSPENDED',
  }));
  const planoRestaurar = planejarGravacao(entrada({
    acao: 'restaurar', veredito: restaurar, statusDoEvento: 'SUSPENDED',
    linhaAtual: planoRemover.linhaResultante,
  }));
  assert.equal(planoRestaurar.moderacao.previousState, null,
    'sair de REMOVIDO sem limpar previousState faria uma remoção futura herdar o anterior de outra');
});

// --- trilha fiel ao que foi escrito ----------------------------------------

test('a trilha registra o status OBSERVADO e a transição de estado, sem inferir', () => {
  for (const statusDoEvento of STATUS_DO_EVENTO) {
    const veredito = decidirModeracao(pedido({ statusDoEvento }));
    const plano = planejarGravacao(entrada({ veredito, statusDoEvento }));
    assert.equal(plano.trilha.eventStatusObserved, statusDoEvento, `trilha perdeu o status observado de ${statusDoEvento}`);
    assert.equal('eventStatusAfter' in plano.trilha, false,
      'não existe depois diferente do antes: um campo assim só pode mentir');
    assert.equal('originalEventStatus' in plano.trilha, false);
    assert.equal(plano.trilha.fromState, 'ATIVO');
    assert.equal(plano.trilha.toState, 'SUSPENSO');
  }
});

// --- obrigatórios e limites -------------------------------------------------

test('correlação, evento, organização e status observado são obrigatórios', () => {
  const veredito = decidirModeracao(pedido());
  const casos = [
    [{ correlationId: '' }, 'correlacao_obrigatoria'],
    [{ correlationId: '   ' }, 'correlacao_obrigatoria'],
    [{ correlationId: 'c'.repeat(LIMITE_DA_CORRELACAO + 1) }, 'correlacao_muito_longa'],
    [{ eventId: '' }, 'evento_obrigatorio'],
    [{ organizationId: '' }, 'organizacao_obrigatoria'],
    [{ statusDoEvento: '' }, 'status_do_evento_obrigatorio'],
    [{ statusDoEvento: 'S'.repeat(LIMITE_DO_STATUS + 1) }, 'status_muito_longo'],
    [{ acao: 'banir' }, 'acao_sem_equivalente_no_banco'],
  ];
  for (const [extra, esperado] of casos) {
    const plano = planejarGravacao(entrada({ veredito, ...extra }));
    assert.equal(plano.gravar, false, JSON.stringify(extra));
    assert.equal(plano.motivo, esperado, JSON.stringify(extra));
  }
});

// --- ordem e atomicidade ----------------------------------------------------

test('aplicarPlano trava o evento, escreve estado e depois trilha', async () => {
  const veredito = decidirModeracao(pedido());
  const plano = planejarGravacao(entrada({ veredito }));
  const { tx, chamadas } = clienteFalso();
  await aplicarPlano(tx, plano);
  assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao', 'trilha'],
    'sem a trava o TOCTOU com o balcão reabre; a trilha tem de vir depois do estado');
  assert.match(chamadas[0].args.sql, /SELECT "id" FROM "Event" WHERE "id" = \? FOR UPDATE/u);
  assert.deepEqual(chamadas[0].args.values, ['evt-1']);
  semEscritaEmEvent(chamadas, 'suspender um evento publicado');
  assert.equal(chamadas[1].args.data.eventId, 'evt-1');
  assert.equal(chamadas[2].args.data.correlationId, 'corr-1');
  assert.equal(chamadas[2].args.data.eventStatusObserved, 'PUBLISHED');
});

test('falha ao gravar o estado impede a trilha de registrar o que não houve', async () => {
  const veredito = decidirModeracao(pedido());
  const plano = planejarGravacao(entrada({ veredito }));
  const { tx, chamadas } = clienteFalso('moderacao');
  await assert.rejects(() => aplicarPlano(tx, plano), /falha injetada/);
  assert.deepEqual(chamadas.map((c) => c.nome), ['trava'],
    'a trilha foi escrita apesar de a gravação do estado ter falhado');
});

test('a criação da linha carrega evento e organização, e nenhuma coluna de status', async () => {
  const veredito = decidirModeracao(pedido({ statusDoEvento: 'DRAFT' }));
  const plano = planejarGravacao(entrada({ veredito, statusDoEvento: 'DRAFT' }));
  const { tx, chamadas } = clienteFalso();
  await aplicarPlano(tx, plano);
  const criacao = chamadas.find((c) => c.nome === 'moderacao').args;
  assert.equal(criacao.data.eventId, 'evt-1');
  assert.equal(criacao.data.organizationId, 'org-1');
  assert.equal('originalEventStatus' in criacao.data, false,
    'a coluna saiu do esquema: mandá-la seria erro de banco, não preservação');
});

// HISTÓRICO, e o registro fica porque explica por que o caso mudou de forma.
//
// Com `upsert`, PostgreSQL 16 real avaliava as CHECK sobre a tupla do INSERT
// ANTES de arbitrar o conflito. No caminho que PRESERVA a fotografia — remover
// vindo de SUSPENSO, em que o payload de update a omite de propósito — o ramo
// `create` precisava carregá-la mesmo sabendo que o conflito aconteceria, ou a
// remoção não gravava.
//
// A escrita condicional dissolveu o problema em vez de contorná-lo: linha que
// já existe agora é SÓ `updateMany`, não há tupla de INSERT, e a CHECK do
// INSERT não tem o que avaliar. O caso continua aqui afirmando as duas coisas
// que seguem importando: a fotografia não é sobrescrita, e nenhuma criação é
// tentada.
test('linha existente é atualizada, nada é criado, e o where fixa o estado de partida', async () => {
  const veredito = decidirModeracao(pedido({
    acao: 'remover', estadoAtual: 'SUSPENSO',
    statusDoEvento: 'PUBLISHED', segundaAprovacaoPor: 'master-2',
  }));
  const plano = planejarGravacao(entrada({
    acao: 'remover', veredito, statusDoEvento: 'PUBLISHED',
    linhaAtual: { state: 'SUSPENSO' }, segundaAprovacaoPor: 'master-2',
  }));
  const { tx, chamadas } = clienteFalso();
  await aplicarPlano(tx, plano);
  const escrita = chamadas.find((c) => c.nome === 'moderacao').args;

  assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao', 'trilha']);
  assert.equal(escrita.where.eventId, 'evt-1');
  assert.equal(escrita.where.state, 'SUSPENSO',
    'sem o estado no `where`, o plano velho se aplica sobre estado novo');
});

// --- concorrência: o plano só se aplica ao estado de que partiu -------------

test('linha existente só é escrita se ainda estiver no estado de partida', async () => {
  const veredito = decidirModeracao(pedido({ estadoAtual: 'SUSPENSO', acao: 'liberar', statusDoEvento: 'SUSPENDED' }));
  const plano = planejarGravacao(entrada({
    acao: 'liberar', veredito, statusDoEvento: 'SUSPENDED',
    linhaAtual: { state: 'SUSPENSO' },
  }));
  assert.equal(plano.gravar, true);
  assert.equal(plano.linhaExistia, true);

  const { tx, chamadas } = clienteFalso();
  await aplicarPlano(tx, plano);

  assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao', 'trilha']);
  assert.deepEqual(chamadas.find((c) => c.nome === 'moderacao').args.where, { eventId: 'evt-1', state: 'SUSPENSO' },
    'sem o estado no `where`, duas moderações concorrentes gravam uma sobre a outra');
  semEscritaEmEvent(chamadas, 'liberar uma linha existente');
});

test('plano desatualizado é recusado e a trilha não registra o que não houve', async () => {
  // O caso da revisão: `liberar` e `remover` planejados do mesmo SUSPENSO. Se a
  // remoção grava primeiro, a liberação atrasada encontra REMOVIDO, a contagem
  // vem zero, e ela precisa FALHAR — antes, devolvia o evento ao ar e ainda
  // registrava `fromState: SUSPENSO`, que já não era o estado da linha.
  const veredito = decidirModeracao(pedido({ estadoAtual: 'SUSPENSO', acao: 'liberar', statusDoEvento: 'SUSPENDED' }));
  const plano = planejarGravacao(entrada({
    acao: 'liberar', veredito, statusDoEvento: 'SUSPENDED',
    linhaAtual: { state: 'SUSPENSO' },
  }));

  const { tx, chamadas } = clienteFalso('', { moderacao: 0 });
  await assert.rejects(() => aplicarPlano(tx, plano), ModeracaoDesatualizadaError);

  assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao'],
    'houve escrita depois da recusa: o estado do evento ou a trilha registraria um fato que não ocorreu');
});

test('a recusa por desatualização nomeia o evento e o estado esperado', async () => {
  const veredito = decidirModeracao(pedido({ estadoAtual: 'SUSPENSO', acao: 'liberar', statusDoEvento: 'PUBLISHED' }));
  const plano = planejarGravacao(entrada({
    acao: 'liberar', veredito, statusDoEvento: 'PUBLISHED',
    linhaAtual: { state: 'SUSPENSO' },
  }));
  const { tx } = clienteFalso('', { moderacao: 0 });
  await assert.rejects(() => aplicarPlano(tx, plano), (erro) => {
    assert.equal(erro.name, 'ModeracaoDesatualizadaError');
    assert.equal(erro.eventId, 'evt-1');
    assert.equal(erro.estadoEsperado, 'SUSPENSO');
    assert.equal('alvo' in erro, false, 'o alvo existia para distinguir moderação de Event; não há mais Event');
    return true;
  });
});
