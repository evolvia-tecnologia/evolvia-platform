import assert from 'node:assert/strict';
import test from 'node:test';
import { ACOES, decidirModeracao } from '../src/platform-moderation-policy.ts';
import * as transacao from '../src/platform-moderation-transaction.ts';
import { aplicarPlano, planejarGravacao } from '../src/platform-moderation-transaction.ts';

/**
 * HISTÓRICO, e o arquivo continua existindo por causa dele.
 *
 * Este arquivo nasceu para uma regra de exceção: se o `Event.status` já era
 * terminal — `FINISHED` ou `CANCELLED` —, a moderação não o escrevia. Sem a
 * exceção, suspender um evento finalizado trocava `FINISHED` por `SUSPENDED` e
 * só o devolvia na liberação; durante toda a investigação o evento deixava de
 * constar como encerrado, que é justamente quando o histórico precisa ser fiel.
 *
 * A decisão arquitetural de 12/12/2026 (fundador) tornou a exceção
 * desnecessária ao generalizá-la: a moderação NÃO escreve `Event.status` em
 * nenhum caso. O que era ramo condicional passou a ser propriedade da
 * construção, e propriedade de construção não tem como ser esquecida num
 * caminho novo.
 *
 * Os casos abaixo afirmam a generalização, e não a exceção. Dois deles existem
 * para impedir o retorno do caminho antigo: um recusa a volta da exceção
 * nomeada, outro mostra que status terminal e status comum passaram a ser
 * tratados do mesmo modo. Um arquivo que só repetisse o caso exaustivo da
 * suíte de transação seria decoração; estes olham para o mesmo fato pelo lado
 * da auditoria, que é onde ele foi descoberto.
 */

const TERMINAIS = ['FINISHED', 'CANCELLED'];

const pedido = (extra = {}) => ({
  acao: 'suspender',
  estadoAtual: 'ATIVO',
  statusDoEvento: 'PUBLISHED',
  ehMaster: true,
  atorUserId: 'master-1',
  classificacao: 'FRAUDE_SUSPEITA',
  motivo: 'Fraude confirmada em apuração.',
  referenciaDoCaso: 'CASO-2026-009',
  ...extra,
});

const entrada = (extra = {}) => ({
  eventId: 'evt-1',
  organizationId: 'org-1',
  acao: 'suspender',
  classificacao: 'FRAUDE_SUSPEITA',
  linhaAtual: null,
  statusDoEvento: 'PUBLISHED',
  atorUserId: 'master-1',
  correlationId: 'corr-1',
  ...extra,
});

function clienteFalso() {
  const chamadas = [];
  const registrar = (nome, retorno = {}) => async (args) => {
    chamadas.push({ nome, args });
    return retorno;
  };
  return {
    chamadas,
    tx: {
      async $queryRaw(strings, ...values) {
        chamadas.push({ nome: 'trava', args: { sql: strings.join('?'), values } });
        return [{ id: values[0] }];
      },
      platformEventModeration: {
        create: registrar('moderacao'),
        updateMany: registrar('moderacao', { count: 1 }),
      },
      platformEventModerationEvent: { create: registrar('trilha') },
      // Armadilha: inalcançável enquanto a decisão valer. Ver a suíte de
      // transação, que usa o mesmo recurso.
      event: {
        update: registrar('ESCREVEU_EM_EVENT'),
        updateMany: registrar('ESCREVEU_EM_EVENT', { count: 1 }),
        upsert: registrar('ESCREVEU_EM_EVENT'),
      },
    },
  };
}

test('a exceção do status terminal NÃO voltou como caso especial', () => {
  for (const sumido of ['STATUS_TERMINAIS', 'statusTerminal']) {
    assert.equal(sumido in transacao, false,
      `${sumido} voltou: tratar terminal como exceção é mais frágil que não escrever status nenhum`);
  }
});

test('moderar evento terminal registra o encerramento na trilha e não escreve em Event', async () => {
  for (const statusDoEvento of TERMINAIS) {
    const veredito = decidirModeracao(pedido({ statusDoEvento }));
    assert.equal(veredito.permitido, true, `suspender falhou em ${statusDoEvento}`);

    const plano = planejarGravacao(entrada({ veredito, statusDoEvento }));
    assert.equal(plano.gravar, true, `${statusDoEvento}: ${plano.motivo}`);
    assert.equal(plano.trilha.eventStatusObserved, statusDoEvento,
      'a trilha tem de dizer que o evento já estava encerrado quando foi moderado');

    const { tx, chamadas } = clienteFalso();
    await aplicarPlano(tx, plano);
    assert.deepEqual(chamadas.map((c) => c.nome), ['trava', 'moderacao', 'trilha'],
      `${statusDoEvento}: o número ou a ordem das escritas mudou`);
    assert.equal(chamadas.some((c) => c.nome === 'ESCREVEU_EM_EVENT'), false,
      `${statusDoEvento}: um evento encerrado foi reescrito por moderação`);
  }
});

test('as quatro ações tratam terminal e não terminal do MESMO modo', async () => {
  // O ponto da generalização: se terminal ainda fosse exceção, haveria
  // diferença observável entre as duas colunas desta varredura.
  for (const acao of ACOES) {
    const registros = {};
    for (const statusDoEvento of ['PUBLISHED', ...TERMINAIS]) {
      const veredito = decidirModeracao(pedido({
        acao,
        estadoAtual: acao === 'suspender' ? 'ATIVO' : acao === 'liberar' ? 'SUSPENSO' : 'SUSPENSO',
        estadoAnterior: 'SUSPENSO',
        statusDoEvento,
        segundaAprovacaoPor: 'master-2',
        permitirSemSuspensaoPrevia: true,
      }));
      if (!veredito.permitido) continue;
      const plano = planejarGravacao(entrada({
        acao, veredito, statusDoEvento,
        linhaAtual: acao === 'suspender' ? null : { state: 'SUSPENSO' },
        segundaAprovacaoPor: 'master-2',
      }));
      const { tx, chamadas } = clienteFalso();
      await aplicarPlano(tx, plano);
      registros[statusDoEvento] = {
        escritas: chamadas.map((c) => c.nome),
        estado: plano.moderacao.state,
        observado: plano.trilha.eventStatusObserved,
      };
    }
    const vistos = Object.keys(registros);
    if (vistos.length === 0) continue;
    const base = registros[vistos[0]];
    for (const status of vistos) {
      assert.deepEqual(registros[status].escritas, base.escritas,
        `${acao}: ${status} produziu escritas diferentes de ${vistos[0]}`);
      assert.equal(registros[status].estado, base.estado,
        `${acao}: ${status} levou a estado de moderação diferente`);
      assert.equal(registros[status].observado, status,
        `${acao}: a trilha de ${status} registrou outro status`);
    }
  }
});

test('liberar evento terminal não reabre nada, porque não havia nada fechado por moderação', async () => {
  for (const statusDoEvento of TERMINAIS) {
    const veredito = decidirModeracao(pedido({
      acao: 'liberar', estadoAtual: 'SUSPENSO', statusDoEvento,
    }));
    assert.equal(veredito.permitido, true);
    const plano = planejarGravacao(entrada({
      acao: 'liberar', veredito, statusDoEvento, linhaAtual: { state: 'SUSPENSO' },
    }));
    assert.equal(plano.moderacao.state, 'ATIVO');
    assert.equal('originalEventStatus' in plano.moderacao, false);

    const { tx, chamadas } = clienteFalso();
    await aplicarPlano(tx, plano);
    assert.equal(chamadas.some((c) => c.nome === 'ESCREVEU_EM_EVENT'), false,
      `liberar devolveu ao ar um evento ${statusDoEvento}`);
  }
});
