/**
 * Gravação transacional da moderação de eventos (#665).
 *
 * Problema
 * --------
 * `decidirModeracao` resolve SE a ação vale e O QUE deve passar a valer. Ele
 * não resolve o problema seguinte: **a decisão vira duas escritas em lugares
 * diferentes** — o estado de moderação e a trilha append-only — e qualquer uma
 * delas sozinha é um estado mentiroso:
 *
 *  - estado mudado e trilha ausente: a prova que a plataforma vai precisar
 *    numa disputa simplesmente não existe;
 *  - trilha escrita e estado intacto: a plataforma afirma ter barrado o que
 *    continua liberado.
 *
 * Por isso este módulo não grava campo a campo: ele monta UM plano completo e
 * o aplica dentro de uma transação só. Ou as duas escritas acontecem, ou
 * nenhuma acontece.
 *
 * `Event.status` NÃO é escrito por moderação
 * ------------------------------------------
 * Decisão arquitetural de 12/12/2026 (fundador). `Event.status` representa só
 * o ciclo de vida operacional conduzido pelo organizador. A moderação é camada
 * transversal com estado próprio, e a restrição vem de `podeOperar`.
 *
 * O desenho anterior gravava `Event.status = 'SUSPENDED'` e guardava uma
 * fotografia do valor antigo para devolvê-la na liberação. Três coisas
 * desapareceram com a decisão, e vale dizer que desapareceram em vez de
 * ficarem como código morto: a escrita em `Event`, a fotografia
 * `originalEventStatus` e a regra do status terminal.
 *
 * A regra terminal existia para que suspender um evento `FINISHED` não o
 * descrevesse como suspenso durante a investigação. Ela deixou de ser
 * necessária porque **nenhum status é escrito em nenhum caso** — o que antes
 * era exceção nomeada agora é a regra geral. É supressão por construção, não
 * por condicional, e por isso mais difícil de furar.
 *
 * A fotografia existia para desfazer uma escrita que já não acontece. Com ela
 * saíram as duas `CHECK` que a amarravam ao estado, e a trilha deixou de ter
 * `eventStatusAfter`: não há depois diferente do antes. O que sobra é
 * `eventStatusObserved`, que é o que a trilha sempre deveria ter sido — o ponto
 * do ciclo de vida em que o evento estava quando foi moderado.
 *
 * O preço, dito para não ser descoberto depois: a restrição passou a depender
 * INTEIRAMENTE dos pontos de consumo. Antes, um ponto sem guard ainda era
 * barrado de raspão pelo `status`. Agora não há rede: ponto sem guard é ponto
 * liberado.
 *
 * `planejarGravacao` é puro: sem Prisma, sem Nest, sem I/O. `aplicarPlano`
 * recebe o cliente transacional por parâmetro, de modo que a ordem e a
 * atomicidade sejam testáveis sem banco.
 */

import type {
  AcaoDeModeracao,
  Classificacao,
  EstadoDeModeracao,
  Veredito,
} from './platform-moderation-policy.ts';
import { travarEventoParaModeracao, type QueryRawFn } from './platform-moderation-enforcement.ts';

export const LIMITE_DA_CORRELACAO = 64;
export const LIMITE_DO_STATUS = 32;
export const LIMITE_DO_IDENTIFICADOR = 64;

/** Ação em minúsculas na política, maiúscula no enum do banco. */
const ACAO_NO_BANCO: Record<AcaoDeModeracao, string> = {
  suspender: 'SUSPENDER',
  liberar: 'LIBERAR',
  remover: 'REMOVER',
  restaurar: 'RESTAURAR',
};

/** Nomeia a ação do banco sem permitir que uma ação nova passe em silêncio. */
export function acaoNoBanco(acao: unknown): string | null {
  if (typeof acao !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(ACAO_NO_BANCO, acao)
    ? ACAO_NO_BANCO[acao as AcaoDeModeracao]
    : null;
}

export type MotivoDeRecusaDaGravacao =
  | 'veredito_nao_permitido'
  | 'nada_a_fazer'
  | 'acao_sem_equivalente_no_banco'
  | 'evento_obrigatorio'
  | 'organizacao_obrigatoria'
  | 'correlacao_obrigatoria'
  | 'correlacao_muito_longa'
  | 'status_do_evento_obrigatorio'
  | 'status_muito_longo'
  | 'identificador_muito_longo';

export interface LinhaDeModeracao {
  readonly state: EstadoDeModeracao;
  readonly previousState?: EstadoDeModeracao | null;
}

export interface EntradaDaGravacao {
  readonly eventId: unknown;
  readonly organizationId: unknown;
  readonly acao: unknown;
  readonly veredito: Veredito;
  readonly classificacao: Classificacao;
  /** Linha existente, ou `null` quando o evento nunca foi moderado. */
  readonly linhaAtual: LinhaDeModeracao | null;
  /**
   * `Event.status` AGORA, lido na mesma transação.
   *
   * Entra como OBSERVAÇÃO para a trilha, e não como alvo de escrita.
   */
  readonly statusDoEvento: unknown;
  readonly atorUserId: unknown;
  readonly segundaAprovacaoPor?: unknown;
  readonly correlationId: unknown;
}

export interface EscritaDaModeracao {
  readonly state: EstadoDeModeracao;
  readonly previousState: EstadoDeModeracao | null;
  readonly lastAction: string;
  readonly lastClassification: Classificacao;
  readonly lastReason: string;
  readonly lastCaseRef: string;
  readonly lastActorUserId: string;
  readonly lastApproverUserId: string;
}

export interface EscritaDaTrilha {
  readonly eventId: string;
  readonly organizationId: string;
  readonly action: string;
  readonly fromState: EstadoDeModeracao;
  readonly toState: EstadoDeModeracao;
  /** Ponto do ciclo de vida em que o evento estava quando foi moderado. */
  readonly eventStatusObserved: string;
  readonly classification: Classificacao;
  readonly reason: string;
  readonly caseRef: string;
  readonly actorUserId: string;
  readonly approverUserId: string;
  readonly correlationId: string;
}

export interface Plano {
  readonly gravar: boolean;
  readonly motivo: MotivoDeRecusaDaGravacao | null;
  readonly eventId: string;
  readonly moderacao: EscritaDaModeracao | null;
  readonly trilha: EscritaDaTrilha | null;
  /** Linha que a moderação terá depois da escrita, para conferência. */
  readonly linhaResultante: LinhaDeModeracao | null;
  /**
   * Havia linha de moderação quando o plano foi montado.
   *
   * A escrita precisa saber disso para ser condicional: linha existente é
   * atualizada SÓ se ainda estiver no estado de partida, e primeira moderação
   * é `create`, cuja unicidade de `eventId` recusa a segunda escrita
   * concorrente. `upsert` não distingue os dois casos e, por isso, aplicava
   * plano velho sobre estado novo.
   */
  readonly linhaExistia: boolean;
}

const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const naoGravar = (motivo: MotivoDeRecusaDaGravacao, eventId = ''): Plano => ({
  gravar: false,
  motivo,
  eventId,
  moderacao: null,
  trilha: null,
  linhaResultante: null,
  linhaExistia: false,
});

/**
 * Monta o plano completo de uma ação já aprovada pela política.
 *
 * Nada aqui reabre a decisão: um veredito recusado não vira escrita, e um
 * veredito idempotente não vira escrita nenhuma — inclusive nenhuma linha de
 * trilha, porque a trilha registra MUDANÇA de estado, e não tentativa. Recusa
 * e tentativa pertencem ao log de auditoria da plataforma, que é outro lugar.
 */
export function planejarGravacao(entrada: EntradaDaGravacao): Plano {
  const { veredito } = entrada;
  if (!veredito.permitido) {
    return naoGravar(veredito.idempotente ? 'nada_a_fazer' : 'veredito_nao_permitido');
  }

  const eventId = texto(entrada.eventId);
  if (eventId === '') return naoGravar('evento_obrigatorio');
  const organizationId = texto(entrada.organizationId);
  if (organizationId === '') return naoGravar('organizacao_obrigatoria', eventId);
  if (organizationId.length > LIMITE_DO_IDENTIFICADOR) return naoGravar('identificador_muito_longo', eventId);

  const correlationId = texto(entrada.correlationId);
  if (correlationId === '') return naoGravar('correlacao_obrigatoria', eventId);
  if (correlationId.length > LIMITE_DA_CORRELACAO) return naoGravar('correlacao_muito_longa', eventId);

  const action = acaoNoBanco(entrada.acao);
  if (action === null) return naoGravar('acao_sem_equivalente_no_banco', eventId);

  const ator = texto(entrada.atorUserId);
  const aprovador = texto(entrada.segundaAprovacaoPor);
  if (ator.length > LIMITE_DO_IDENTIFICADOR || aprovador.length > LIMITE_DO_IDENTIFICADOR) {
    return naoGravar('identificador_muito_longo', eventId);
  }

  // Evento nunca moderado é ATIVO: mesma decisão da porta de consumo, e o
  // único lugar em que ausência significa permitir.
  const estadoAtual: EstadoDeModeracao = entrada.linhaAtual?.state ?? 'ATIVO';

  const statusObservado = texto(entrada.statusDoEvento);
  if (statusObservado === '') return naoGravar('status_do_evento_obrigatorio', eventId);
  if (statusObservado.length > LIMITE_DO_STATUS) return naoGravar('status_muito_longo', eventId);

  const estadoNovo = veredito.estadoNovo ?? estadoAtual;

  // Guardado só ao ENTRAR em REMOVIDO: é o que a restauração lê para saber se
  // devolve o evento ao ar ou o deixa suspenso. Sair de REMOVIDO o limpa, para
  // que uma remoção futura não herde o anterior de outra.
  const previousState: EstadoDeModeracao | null = estadoNovo === 'REMOVIDO'
    ? estadoAtual
    : null;

  const moderacao: EscritaDaModeracao = {
    state: estadoNovo,
    previousState,
    lastAction: action,
    lastClassification: entrada.classificacao,
    lastReason: veredito.motivoTexto,
    lastCaseRef: veredito.referencia,
    lastActorUserId: ator,
    lastApproverUserId: aprovador,
  };

  const trilha: EscritaDaTrilha = {
    eventId,
    organizationId,
    action,
    fromState: estadoAtual,
    toState: estadoNovo,
    eventStatusObserved: statusObservado,
    classification: entrada.classificacao,
    reason: veredito.motivoTexto,
    caseRef: veredito.referencia,
    actorUserId: ator,
    approverUserId: aprovador,
    correlationId,
  };

  return {
    gravar: true,
    motivo: null,
    eventId,
    moderacao,
    trilha,
    linhaResultante: { state: estadoNovo, previousState },
    linhaExistia: entrada.linhaAtual !== null && entrada.linhaAtual !== undefined,
  };
}

/**
 * Mínimo que a transação precisa expor. Mantém o módulo testável sem banco.
 *
 * `updateMany` e não `update` porque a condição de concorrência não é só a
 * chave: é a chave MAIS o estado de partida. `update` exige filtro único e
 * lançaria "registro não encontrado" sem distinguir evento inexistente de
 * estado mudado; `updateMany` devolve a contagem, e contagem zero é a resposta
 * exata que a escrita condicional precisa.
 */
export interface ClienteTransacional {
  /**
   * Trava a linha de `Event` (SELECT … FOR UPDATE) compartilhada com
   * `revalidarModeracao`. Não é escrita de `Event.status`.
   */
  $queryRaw: QueryRawFn;
  platformEventModeration: {
    create(args: unknown): Promise<unknown>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  platformEventModerationEvent: {
    create(args: unknown): Promise<unknown>;
  };
  // Sem `event`: a moderação não escreve em `Event`, e um cliente que não
  // expõe a tabela não pode escrever nela por descuido.
}

export class ModeracaoNaoGravavelError extends Error {
  // Campo declarado em vez de parameter property: o repositório roda os testes
  // com type stripping do Node, que recusa `constructor(readonly x)`.
  readonly motivo: MotivoDeRecusaDaGravacao;

  constructor(motivo: MotivoDeRecusaDaGravacao) {
    super(`Gravação de moderação recusada: ${motivo}`);
    this.name = 'ModeracaoNaoGravavelError';
    this.motivo = motivo;
  }
}

/**
 * O estado mudou entre a leitura que embasou o plano e a escrita.
 *
 * Não é falha de infraestrutura nem erro do operador: é duas moderações
 * disputando o mesmo evento. Quem chama deve reler e decidir de novo — nunca
 * repetir a escrita, porque o plano antigo descreve um mundo que já não existe.
 */
export class ModeracaoDesatualizadaError extends Error {
  readonly eventId: string;
  readonly estadoEsperado: string;

  constructor(eventId: string, estadoEsperado: string) {
    super(`Moderação desatualizada em ${eventId}: esperava estado ${estadoEsperado}`);
    this.name = 'ModeracaoDesatualizadaError';
    this.eventId = eventId;
    this.estadoEsperado = estadoEsperado;
  }
}

/**
 * Aplica o plano. Deve ser chamado DENTRO de `prisma.$transaction`.
 *
 * A ordem importa e é deliberada: trava do evento, estado, depois trilha. A
 * trava vem primeiro e é a MESMA de `revalidarModeracao({ travarEvento: true })`
 * no balcão/check-in — fecha o TOCTOU sob Read Committed, inclusive na primeira
 * moderação (quando ainda não há linha em `PlatformEventModeration`). A trilha
 * por último porque ela descreve o que a escrita de estado fez; se a escrita
 * falhar, a transação desfaz tudo e a trilha não registra um fato que não
 * aconteceu.
 *
 * `Event.status` NÃO é escrito aqui, e isso é a decisão de 12/12/2026: a trava
 * é só `SELECT … FOR UPDATE`, nunca update de status.
 */
export async function aplicarPlano(tx: ClienteTransacional, plano: Plano): Promise<void> {
  if (!plano.gravar || plano.moderacao === null || plano.trilha === null) {
    throw new ModeracaoNaoGravavelError(plano.motivo ?? 'veredito_nao_permitido');
  }

  await travarEventoParaModeracao(tx, plano.eventId);

  if (plano.linhaExistia) {
    // Escrita condicional: o plano só se aplica ao estado de que partiu. Sem
    // esta condição, duas moderações concorrentes planejadas do mesmo estado
    // gravavam uma sobre a outra — a segunda devolvia ao ar um evento já
    // removido e a trilha registrava um `fromState` que não era o da linha.
    const { count } = await tx.platformEventModeration.updateMany({
      where: { eventId: plano.eventId, state: plano.trilha.fromState },
      data: { ...plano.moderacao },
    });
    if (count !== 1) {
      throw new ModeracaoDesatualizadaError(plano.eventId, plano.trilha.fromState);
    }
  } else {
    // Primeira moderação. `create` e não `upsert` de propósito: `eventId` é
    // único, então a segunda criação concorrente é recusada pelo banco e a
    // transação desfaz tudo. Fechar aqui é mais seguro que resolver conflito.
    await tx.platformEventModeration.create({
      data: {
        eventId: plano.eventId,
        organizationId: plano.trilha.organizationId,
        ...plano.moderacao,
      },
    });
  }

  await tx.platformEventModerationEvent.create({ data: { ...plano.trilha } });
}
