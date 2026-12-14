/**
 * Consumo da moderação pelo resto da aplicação (#665).
 *
 * `platform-moderation-policy.ts` decide transições e descreve efeitos. Este
 * módulo é a porta pela qual os serviços existentes perguntam "posso?" sem
 * precisar conhecer o modelo de moderação.
 *
 * A decisão central, e ela é deliberada
 * -------------------------------------
 * **Evento sem linha de moderação é `ATIVO`.** A tabela é aditiva: se ausência
 * negasse, aplicar a migration bloquearia todos os eventos existentes de uma
 * vez. Esta é a única passagem do módulo em que ausência significa permitir, e
 * está aqui, isolada e com teste, em vez de espalhada por cada chamador.
 *
 * Fora dela, tudo falha fechado: estado desconhecido, operação desconhecida e
 * linha malformada negam.
 *
 * Módulo puro: sem Prisma, sem Nest, sem I/O.
 */

import { ESTADOS, permite } from './platform-moderation-policy.ts';
import type { EstadoDeModeracao, Operacao } from './platform-moderation-policy.ts';

/** A linha da moderação como o banco a devolve, ou `null` quando não existe. */
export interface LinhaDeModeracao {
  readonly state?: unknown;
}

/**
 * Estado efetivo. Ausência de linha é `ATIVO`; linha com estado irreconhecível
 * NÃO é — valor estranho num campo de moderação é sinal de problema, e a porta
 * fecha.
 */
export function estadoDe(linha: LinhaDeModeracao | null | undefined): EstadoDeModeracao | 'INDETERMINADO' {
  if (linha === null || linha === undefined) return 'ATIVO';
  const estado = linha.state;
  if (typeof estado === 'string' && (ESTADOS as readonly string[]).includes(estado)) {
    return estado as EstadoDeModeracao;
  }
  return 'INDETERMINADO';
}

export interface Decisao {
  readonly permitido: boolean;
  readonly estado: EstadoDeModeracao | 'INDETERMINADO';
  readonly operacao: string;
}

/**
 * Pergunta se uma operação pode acontecer neste evento.
 *
 * `INDETERMINADO` nega porque `permite()` só reconhece os três estados. Isso é
 * por construção: não há ramo que transforme estado irreconhecível em liberado.
 */
export function podeOperar(linha: LinhaDeModeracao | null | undefined, operacao: Operacao | string): Decisao {
  const estado = estadoDe(linha);
  return { permitido: permite(estado, operacao), estado, operacao: String(operacao) };
}

/**
 * Os estados que PERMITEM a operação.
 *
 * Existe para quem filtra uma LISTA em vez de perguntar por um evento. As
 * tabelas de moderação não declaram relação com `Event` — decisão do corte,
 * porque `schema.prisma` é compartilhado — então uma listagem não pode fazer
 * join e precisa dos estados para montar o recorte.
 *
 * Devolve os PERMITIDOS, e não os bloqueados, de propósito: quem filtra escreve
 * "tudo que não está entre estes", que falha FECHADO. A lista de bloqueados
 * levaria à formulação oposta, e um estado novo na política passaria a aparecer
 * em listagem pública até alguém lembrar de atualizar a lista.
 *
 * O chamador não decide quais são: eles saem de `permite()`, que é a mesma
 * função usada por `podeOperar`. Duas definições do mesmo efeito é como elas
 * divergem.
 */
export function estadosQuePermitem(operacao: Operacao | string): EstadoDeModeracao[] {
  return ESTADOS.filter((estado) => permite(estado, operacao));
}

/**
 * Tagged template mínimo do `$queryRaw` do Prisma. Aceita o cliente real e o
 * fake das suítes puras sem importar `@prisma/client` neste módulo.
 */
export type QueryRawFn = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<unknown>;

/**
 * O mínimo que a revalidação precisa do cliente transacional.
 *
 * `tx`, e nunca um cliente global: ler fora da transação reabriria exatamente a
 * janela que esta função existe para fechar. `$queryRaw` só é exigido quando o
 * chamador pede `travarEvento` — a trava compartilhada com `aplicarPlano`.
 */
export interface LeitorTransacionalDeModeracao {
  $queryRaw?: QueryRawFn;
  platformEventModeration: {
    findUnique(args: unknown): Promise<{ state?: unknown } | null>;
  };
}

/**
 * Opções da revalidação dentro da tx operacional.
 *
 * `travarEvento` é o fechamento do TOCTOU sob Read Committed (balcão, check-in,
 * confirmação de impressão): o mesmo `SELECT … FOR UPDATE` em `Event` que
 * `aplicarPlano` adquire. Sem essa trava comum, a releitura sozinha não
 * serializa com a escrita de moderação.
 *
 * Quem já serializa por outro meio — tipicamente
 * `TransactionIsolationLevel.Serializable` na fila de atividades e na agenda —
 * NÃO deve pedir a trava: `FOR UPDATE` em `Event` serializa toda a concorrência
 * legítima do evento e provoca timeout sob disputa de vaga.
 */
export interface OpcoesDeRevalidacao {
  readonly travarEvento?: boolean;
}

/** A moderação barrou a operação DENTRO da transação. */
export class ModeracaoBloqueouError extends Error {
  readonly operacao: string;
  readonly estado: string;

  constructor(operacao: string, estado: string) {
    super(`Moderação barrou ${operacao}: evento em ${estado}`);
    this.name = 'ModeracaoBloqueouError';
    this.operacao = operacao;
    this.estado = estado;
  }
}

/**
 * Trava a linha de `Event` antes de ler ou escrever moderação.
 *
 * Por que `Event` e não `PlatformEventModeration`: a ausência de linha de
 * moderação significa `ATIVO`, e não há tupla para `FOR UPDATE`. `Event`
 * sempre existe no caminho autorizado, e é o mesmo alvo que o sorteio do
 * balcão já trava. O escritor (`aplicarPlano`) e o consumidor operacional sob
 * Read Committed (`revalidarModeracao` com `travarEvento: true`) usam ESTE SQL
 * — trava comum, inclusive na primeira moderação.
 *
 * Não escreve `Event.status`. A trava é só serialização.
 */
export async function travarEventoParaModeracao(
  tx: { $queryRaw: QueryRawFn },
  eventId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
  `;
}

/**
 * Revalida a moderação DENTRO da transação operacional.
 *
 * O problema que ela resolve, apontado na revisão da #691: os comandos leem a
 * moderação no início do pedido, decidem, e escrevem depois. Entre a leitura e
 * a escrita cabe uma suspensão confirmada — e o comando já aprovado grava de
 * todo modo.
 *
 * A releitura pelo próprio `tx` é obrigatória em todo chamador. A trava
 * `FOR UPDATE` em `Event` é OPCIONAL e só fecha o TOCTOU sob Read Committed
 * (balcão/check-in/impressão), compartilhada com `aplicarPlano`. Caminhos
 * Serializable (fila de atividades, agenda) revalidam SEM a trava: o isolamento
 * já serializa com a escrita de moderação, e o lock global em `Event` derruba
 * a concorrência legítima da disputa de vaga.
 *
 * Falha FECHADA por construção: quem decide é `podeOperar`, que nega estado
 * desconhecido e operação desconhecida.
 */
export async function revalidarModeracao(
  tx: LeitorTransacionalDeModeracao,
  eventId: string,
  operacao: Operacao | string,
  opcoes: OpcoesDeRevalidacao = {},
): Promise<void> {
  if (opcoes.travarEvento) {
    if (typeof tx.$queryRaw !== 'function') {
      throw new Error('revalidarModeracao com travarEvento exige tx.$queryRaw');
    }
    // Passar o tx inteiro (não `{ $queryRaw: tx.$queryRaw }`): o tagged
    // template do Prisma exige o `this` do TransactionClient. Extrair o
    // método e reembrulhar em objeto literal quebra o bind e vira TypeError
    // no check-in/balcão sob Migration (smoke POST /check-in → 500).
    await travarEventoParaModeracao({ $queryRaw: tx.$queryRaw.bind(tx) }, eventId);
  }
  const linha = await tx.platformEventModeration.findUnique({
    where: { eventId },
    select: { state: true },
  });
  const decisao = podeOperar(linha, operacao);
  if (!decisao.permitido) {
    throw new ModeracaoBloqueouError(String(operacao), decisao.estado);
  }
}

/**
 * Pontos de consumo, nomeados para que a fiação seja mecânica e conferível.
 *
 * Esta lista é documentação executável, e desde 12/12/2026 ela carrega peso de
 * verdade. Com a moderação em estado próprio, `Event.status` deixou de ser
 * escrito, e com isso **desapareceu a rede de segurança**: antes, um ponto sem
 * guard ainda era barrado de raspão porque o evento saía de `PUBLISHED`; agora,
 * ponto sem guard é ponto liberado.
 *
 * Daí `ligado` e `arquivos` serem campos e não prosa: há teste que exige, para
 * toda operação que algum estado barra, que ela esteja ligada, que os arquivos
 * existam e que pelo menos um deles realmente a consulte. Operação nova que
 * precise ser barrada tem de ganhar guard no mesmo commit, ou a suíte reprova.
 *
 * `leitura_administrativa` e `historico_e_auditoria` não são barradas por
 * nenhum estado — são por onde o problema é investigado e a prova é lida —, e
 * por isso não exigem ponto ligado.
 *
 * A varredura que produziu esta lista (12/12/2026) comparou os 23 arquivos da
 * `develop` que dependiam de `EventStatus.PUBLISHED` com as cinco operações
 * barradas. Sete caminhos ficavam liberados sem a rede de segurança:
 * check-in por credencial, autoatendimento de totem, catraca, confirmação de
 * impressão de credencial, criação de cobrança no Asaas, entrada e promoção na
 * fila de espera, e a exposição pública da programação e da estação
 * científica. A presença foi fechada no ponto ÚNICO de escrita,
 * `check-in-record.ts`, em vez de em cada um dos três chamadores: guarda por
 * chamador é guarda que o próximo chamador esquece.
 */
export const PONTOS_DE_CONSUMO: ReadonlyArray<{
  readonly operacao: Operacao;
  readonly onde: string;
  readonly efeitoEsperado: string;
  /** A guarda está efetivamente chamada no código, e não apenas prevista. */
  readonly ligado: boolean;
  /** Arquivos, relativos a `apps/api/src`, que consultam esta operação. */
  readonly arquivos: readonly string[];
}> = [
  {
    operacao: 'divulgacao_publica',
    onde: 'event-publication/event-publication-public.service.ts, scientific-program-public.service.ts '
      + 'e scientific-station.service.ts',
    efeitoEsperado: 'a página pública, a programação e a estação científica respondem a indisponibilidade '
      + 'em vez do conteúdo',
    ligado: true,
    arquivos: [
      'event-publication/event-publication-public.service.ts',
      'scientific-program-public.service.ts',
      'scientific-station.service.ts',
    ],
  },
  {
    operacao: 'nova_matricula_em_atividade',
    onde: 'participant-agenda.service.ts (matrícula e confirmação de pedido) e '
      + 'activity-waitlist.service.ts (entrar na fila e promover)',
    efeitoEsperado: 'matrícula nova e entrada nova em fila recusadas; matrículas existentes, '
      + 'cancelamento, desistência e histórico preservados',
    ligado: true,
    arquivos: ['participant-agenda.service.ts', 'activity-waitlist.service.ts'],
  },
  {
    operacao: 'listagem_publica',
    onde: 'event-publication/event-publication-public.service.ts (catálogo e sitemap)',
    efeitoEsperado: 'o evento removido não aparece em listagem, busca nem sitemap',
    ligado: true,
    arquivos: ['event-publication/event-publication-public.service.ts'],
  },
  {
    operacao: 'nova_inscricao',
    onde: 'registration-reservations.service.ts e registration-waitlist.service.ts (entrar na fila e promover)',
    efeitoEsperado: 'reserva nova recusada, fila fechada e promoção recusada; reservas existentes preservadas, '
      + 'e sair da fila continua possível',
    ligado: true,
    arquivos: ['registration-reservations.service.ts', 'registration-waitlist.service.ts'],
  },
  {
    operacao: 'novo_pagamento',
    onde: 'registration-order-checkout.service.ts',
    efeitoEsperado: 'checkout novo recusado; cobrança em andamento conservada para conciliação, '
      + 'inclusive leitura de status e reembolso — que a suspensão existe para permitir, não para impedir',
    ligado: true,
    arquivos: ['registration-order-checkout.service.ts', 'asaas-checkout.service.ts'],
  },
  {
    operacao: 'acesso_operacional',
    onde: 'check-in-record.ts (ponto único de escrita de presença), event-desk.service.ts (guard e '
      + 'revalidação), turnstile.service.ts, credential-print-confirmation.service.ts',
    efeitoEsperado: 'balcão, catraca, check-in por credencial e confirmação de impressão recusam; leitura '
      + 'do painel continua',
    ligado: true,
    arquivos: [
      'check-in-record.ts',
      'event-desk.service.ts',
      'turnstile.service.ts',
      'credential-print-confirmation.service.ts',
    ],
  },
  {
    operacao: 'leitura_administrativa',
    onde: 'events.service.ts e platform-master.service.ts',
    efeitoEsperado: 'nunca barrado: é por onde o problema é investigado',
    ligado: false,
    arquivos: [],
  },
  {
    operacao: 'historico_e_auditoria',
    onde: 'platform-master.service.ts (relatório de auditoria)',
    efeitoEsperado: 'nunca barrado: prova não se apaga por moderação',
    ligado: false,
    arquivos: [],
  },
];
