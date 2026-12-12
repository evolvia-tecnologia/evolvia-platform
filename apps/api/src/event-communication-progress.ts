/**
 * Contadores e paginação do histórico de lotes (G6.8).
 *
 * DOIS DEFEITOS, UMA CAUSA COMUM
 * ------------------------------
 * Fio r4713752585 — `EventCommunicationBatchService.summary()` devolvia
 * `receivedCount: 0` FIXO, e omitia os outros seis contadores que `list()`
 * acrescenta por fora. Então o mesmo lote tinha DUAS formas de resposta: o
 * `GET` trazia os sete contadores reais, e um `prepare()` replayado — ou um
 * `cancel()` — trazia um único `receivedCount: 0`. Depois de `reconcile()`
 * marcar RECEIVED, o replay afirmava zero recebidos enquanto o GET mostrava a
 * contagem certa. Zero apresentado como resultado confirmado é pior que
 * ausência: quem lê não tem como saber que não foi medido.
 *
 * Fio r4713752619 — `list()` fazia `take: 100` sem cursor e sem rota
 * individual. Do 101º lote em diante, PREPARED à espera de cancelamento e
 * UNKNOWN à espera de conciliação saíam do alcance da interface. Limite de
 * leitura não pode tornar registro operável inacessível.
 *
 * A causa comum é a mesma: a FORMA da resposta estava decidida em dois lugares.
 * Este módulo passa a ser o único, e é puro para poder ser provado sem banco.
 *
 * NÃO IMPORTA NADA, de propósito: roda sob `node --experimental-strip-types`
 * sem `node_modules`. Há teste de arquitetura que reprova se ganhar um import.
 */

/** Estados de `EventCommunicationRecipient`, como o CHECK da migration permite. */
export const ESTADOS_DO_DESTINATARIO = [
  'PENDING', 'CLAIMED', 'ACCEPTED', 'RECEIVED', 'UNKNOWN', 'FAILED', 'CANCELLED',
] as const;
export type EstadoDoDestinatario = (typeof ESTADOS_DO_DESTINATARIO)[number];

/** Um campo por estado, SEMPRE os sete. A forma não varia por caminho. */
export type ContagemPorEstado = Record<`${Lowercase<EstadoDoDestinatario>}Count`, number>;

export interface LinhaAgrupada {
  readonly batchId: string;
  readonly status: string;
  readonly _count: { readonly _all: number };
}

export interface ContagemDoLote {
  readonly contagem: ContagemPorEstado;
  /** Soma dos sete. Confrontar com `recipientCount` detecta linha perdida. */
  readonly total: number;
  /**
   * Estados devolvidos pelo banco que NÃO estão em `ESTADOS_DO_DESTINATARIO`.
   * Vazio é o normal. Não vazio significa que a migration ganhou um estado e
   * este módulo não acompanhou — e os registros desse estado estariam
   * invisíveis na soma se fossem simplesmente descartados.
   */
  readonly desconhecidos: readonly string[];
}

export function contagemVazia(): ContagemPorEstado {
  const vazia = {} as Record<string, number>;
  for (const estado of ESTADOS_DO_DESTINATARIO) vazia[`${estado.toLowerCase()}Count`] = 0;
  return vazia as ContagemPorEstado;
}

function ehEstadoConhecido(valor: string): valor is EstadoDoDestinatario {
  return (ESTADOS_DO_DESTINATARIO as readonly string[]).includes(valor);
}

/**
 * Agrupa as linhas de `groupBy(['batchId','status'])` por lote.
 *
 * Lote sem nenhuma linha NÃO aparece no mapa: cabe ao chamador usar
 * `contagemVazia()` para ele. A distinção importa — ausência de linha e
 * contagem zero são a mesma coisa aqui, mas ausência do LOTE no mapa não
 * autoriza inventar contagem para um lote que o chamador não pediu.
 */
export function agruparContagens(linhas: readonly LinhaAgrupada[]): Map<string, ContagemDoLote> {
  const porLote = new Map<string, { contagem: Record<string, number>; total: number; desconhecidos: string[] }>();
  for (const linha of linhas) {
    if (!linha || typeof linha.batchId !== 'string' || linha.batchId === '') continue;
    const quantos = Number(linha._count?._all ?? 0);
    if (!Number.isFinite(quantos) || quantos < 0) continue;
    const atual = porLote.get(linha.batchId)
      ?? { contagem: contagemVazia() as unknown as Record<string, number>, total: 0, desconhecidos: [] };
    if (ehEstadoConhecido(linha.status)) {
      atual.contagem[`${linha.status.toLowerCase()}Count`] += quantos;
    } else if (!atual.desconhecidos.includes(linha.status)) {
      atual.desconhecidos.push(linha.status);
    }
    // O total soma TUDO, inclusive estado desconhecido: a soma existe para ser
    // confrontada com `recipientCount`, e esconder linha desconhecida dela
    // transformaria uma divergencia detectavel em silencio.
    atual.total += quantos;
    porLote.set(linha.batchId, atual);
  }
  const resultado = new Map<string, ContagemDoLote>();
  for (const [batchId, valor] of porLote) {
    resultado.set(batchId, {
      contagem: valor.contagem as unknown as ContagemPorEstado,
      total: valor.total,
      desconhecidos: [...valor.desconhecidos].sort(),
    });
  }
  return resultado;
}

export interface LoteParaResumo {
  readonly id: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly recipientCount: number;
  readonly status: string;
  readonly createdAt: Date;
}

export interface ResumoDoLote extends ContagemPorEstado {
  readonly id: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly recipientCount: number;
  readonly status: string;
  readonly createdAt: Date;
  readonly sendingAvailable: boolean;
  /** false = a soma dos contadores não fecha com `recipientCount`. */
  readonly contagemConfere: boolean;
}

/**
 * Monta o resumo de UM lote. A contagem é PARÂMETRO OBRIGATÓRIO, e é esse o
 * conserto do fio r4713752585: não há como devolver resumo sem ter medido.
 * Quem não tem linhas passa `contagemVazia()` explicitamente, e isso aparece no
 * código de quem chama em vez de virar um zero escondido aqui dentro.
 */
export function resumoDoLote(
  lote: LoteParaResumo,
  medicao: ContagemDoLote,
  sendingAvailable: boolean,
): ResumoDoLote {
  return {
    id: lote.id,
    draftId: lote.draftId,
    draftRevision: lote.draftRevision,
    recipientCount: lote.recipientCount,
    status: lote.status,
    createdAt: lote.createdAt,
    sendingAvailable,
    contagemConfere: medicao.total === lote.recipientCount && medicao.desconhecidos.length === 0,
    ...medicao.contagem,
  };
}

/* ------------------------------------------------------------------ *
 * Paginação do histórico (fio r4713752619)
 * ------------------------------------------------------------------ */

export const TAMANHO_DA_PAGINA = 50;
export const TAMANHO_MAXIMO_DA_PAGINA = 100;

export interface Cursor {
  readonly createdAt: Date;
  readonly id: string;
}

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|([0-9a-fA-F-]{36})$/u;

/**
 * Cursor de KEYSET, `(createdAt, id)`, e não deslocamento.
 *
 * Offset erra quando um lote novo é preparado entre duas páginas: a página 2
 * repetiria um registro e pularia outro. Com keyset, a segunda página pede
 * "anterior a este instante e, no empate, a este id" — e `id` desempata porque
 * `createdAt` não é único: dois lotes do mesmo segundo são possíveis.
 */
export function codificarCursor(cursor: Cursor): string {
  return `${cursor.createdAt.toISOString()}|${cursor.id}`;
}

export function decodificarCursor(bruto: unknown): Cursor | null {
  if (typeof bruto !== 'string') return null;
  const achado = CURSOR.exec(bruto.trim());
  if (!achado) return null;
  const createdAt = new Date(achado[1]);
  if (Number.isNaN(createdAt.getTime())) return null;
  return { createdAt, id: achado[2].toLowerCase() };
}

/**
 * Limite pedido, saneado. Fora da faixa cai no padrão, nunca em "tudo".
 *
 * ESTRITO de propósito, sem `parseInt` solto: `parseInt('1.5')` devolve 1, e o
 * cliente que pediu 1.5 receberia uma página de UM item sem saber por que.
 * `registration-operations.service.ts` já trata parâmetro numérico assim nesta
 * API — casa um padrão de dígitos e recusa o resto, em vez de coagir. Aqui a
 * recusa cai no padrão em vez de lançar, porque limite malformado não deve
 * impedir de ler o histórico; o que não pode é virar outro número em silêncio.
 */
export function tamanhoDaPagina(bruto: unknown): number {
  if (bruto === undefined || bruto === null || bruto === '') return TAMANHO_DA_PAGINA;
  const pedido = typeof bruto === 'number'
    ? bruto
    : typeof bruto === 'string' && /^[0-9]+$/u.test(bruto.trim()) ? Number(bruto.trim()) : Number.NaN;
  if (!Number.isInteger(pedido) || pedido < 1) return TAMANHO_DA_PAGINA;
  return Math.min(pedido, TAMANHO_MAXIMO_DA_PAGINA);
}

export interface PaginaDeLotes<T extends { id: string; createdAt: Date }> {
  readonly itens: readonly T[];
  /** null = última página. Não omitir o campo: ausência seria ambígua. */
  readonly proximoCursor: string | null;
}

/**
 * Recebe `tamanho + 1` linhas e devolve a página com o cursor seguinte.
 *
 * Pedir uma linha a mais é o que permite dizer se HÁ próxima página sem um
 * `count` separado — e sem mentir "última página" quando ainda há registro.
 */
export function montarPagina<T extends { id: string; createdAt: Date }>(
  lidas: readonly T[],
  tamanho: number,
): PaginaDeLotes<T> {
  const limite = Math.max(1, tamanho);
  if (lidas.length <= limite) return { itens: [...lidas], proximoCursor: null };
  const itens = lidas.slice(0, limite);
  const ultimo = itens[itens.length - 1];
  return { itens, proximoCursor: codificarCursor({ createdAt: ultimo.createdAt, id: ultimo.id }) };
}
