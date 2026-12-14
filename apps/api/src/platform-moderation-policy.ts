/**
 * Moderação de eventos pela plataforma (#665, decisão do fundador de 14/11).
 *
 * Problema
 * --------
 * O proprietário precisa suspender, liberar e remover eventos que infrinjam
 * regras. Três coisas tornam isso perigoso, e são elas que este módulo resolve:
 *
 *  1. **Suspensão da plataforma não é cancelamento do organizador.** São
 *     fatos diferentes, com responsáveis diferentes, e vivem em lugares
 *     diferentes: tabela aditiva separada, e **nunca um valor novo no
 *     `status` do evento**.
 *  2. **A segunda suspensão não pode apagar a memória da primeira.** Por isso
 *     suspender já suspenso é recusado, e não idempotente.
 *  3. **Barrar não pode custar direito de quem pagou.** Reembolso, comprovante
 *     e área do participante seguem funcionando sob suspensão.
 *
 * Decisão arquitetural de 12/12/2026 (fundador), que este módulo implementa
 * ----------------------------------------------------------------------------
 * `Event.status` representa **exclusivamente** o ciclo de vida operacional do
 * evento, conduzido pelo organizador. A moderação administrativa é camada
 * transversal, com estado próprio, políticas próprias e trilha própria, e
 * **não escreve `Event.status`** — nem para barrar, nem para restaurar.
 *
 * O desenho anterior gravava `Event.status = 'SUSPENDED'` na suspensão. Era
 * atalho caro: `Event.status` é comparado com `PUBLISHED` em 48 pontos de
 * `apps/api/src`, e a suspensão disparava todos de uma vez. Entre eles,
 * `registration-refund.service.ts` — **suspender por suspeita de fraude
 * recusava o reembolso de quem já tinha pagado**, que é exatamente a operação
 * que a suspensão deveria habilitar. Também derrubava a área do participante,
 * o painel dele e o termo que ele aceitou.
 *
 * Com a moderação em estado próprio, a restrição vem SÓ de `podeOperar`, nos
 * pontos nomeados em `PONTOS_DE_CONSUMO`. É mais preciso e tem um preço que
 * precisa estar dito: **não há mais rede de segurança**. Antes, um ponto sem
 * guard ainda era barrado de raspão pelo `status`; agora, ponto sem guard é
 * ponto liberado. Operação nova que precise ser barrada tem de ganhar guard no
 * mesmo commit — há teste que reprova se um barrado ficar sem ponto ligado.
 *
 * Consequência direta: a **fotografia** do `status` deixou de existir. Não há
 * o que devolver na liberação, porque nada foi tirado. Liberar não republica
 * nada; apenas deixa de barrar.
 *
 * Módulo puro: sem Prisma, sem Nest, sem I/O. Decide e descreve; quem grava é
 * a transação, que aplica estado e trilha juntos.
 *
 * `deny-by-default`: entrada inesperada nega.
 */

/** Estado de moderação, separado do `status` do evento de propósito. */
export const ESTADOS = ['ATIVO', 'SUSPENSO', 'REMOVIDO'] as const;
export type EstadoDeModeracao = (typeof ESTADOS)[number];

export const ACOES = ['suspender', 'liberar', 'remover', 'restaurar'] as const;
export type AcaoDeModeracao = (typeof ACOES)[number];

/**
 * Classificação do motivo. Existe para que o relatório possa agrupar sem ler
 * texto livre, e para que "suspeita de fraude" seja distinguível de "pedido do
 * próprio organizador" — que têm consequências legais diferentes.
 */
export const CLASSIFICACOES = [
  'FRAUDE_SUSPEITA',
  'VIOLACAO_DE_REGRA',
  'CONDUTA',
  'ORDEM_JUDICIAL',
  'PEDIDO_DO_ORGANIZADOR',
  'OUTRO',
] as const;
export type Classificacao = (typeof CLASSIFICACOES)[number];

export const LIMITE_DO_MOTIVO = 200;
export const LIMITE_DA_REFERENCIA = 64;

export type MotivoDeRecusa =
  | 'acao_desconhecida'
  | 'estado_desconhecido'
  | 'ator_nao_e_master'
  | 'classificacao_invalida'
  | 'motivo_obrigatorio'
  | 'motivo_muito_longo'
  | 'referencia_obrigatoria'
  | 'referencia_muito_longa'
  | 'ja_suspenso'
  | 'nao_esta_suspenso'
  | 'ja_removido'
  | 'nao_esta_removido'
  | 'remocao_exige_suspensao_previa'
  | 'remocao_exige_segunda_aprovacao'
  | 'segunda_aprovacao_do_mesmo_ator'
  | 'status_do_evento_ausente';

export interface Pedido {
  readonly acao: unknown;
  readonly estadoAtual: unknown;
  /**
   * `status` do evento AGORA, como está no banco.
   *
   * Entra apenas como OBSERVAÇÃO para a trilha: a moderação registra em que
   * ponto do ciclo de vida o evento estava quando foi moderado. Nada é escrito
   * de volta, e nenhuma decisão depende deste valor.
   */
  readonly statusDoEvento: unknown;
  /** Estado de moderação antes da remoção, para a restauração. */
  readonly estadoAnterior?: EstadoDeModeracao | null;
  readonly ehMaster: unknown;
  readonly atorUserId: unknown;
  readonly classificacao: unknown;
  readonly motivo: unknown;
  readonly referenciaDoCaso: unknown;
  /** Remoção sem suspensão antes: permitida só se pedida explicitamente. */
  readonly permitirSemSuspensaoPrevia?: boolean;
  /** Segunda aprovação, exigida para remover. */
  readonly segundaAprovacaoPor?: unknown;
}

export interface Veredito {
  readonly permitido: boolean;
  readonly motivo: MotivoDeRecusa | null;
  /** `true` = nada a fazer, e não é erro. */
  readonly idempotente: boolean;
  readonly estadoNovo: EstadoDeModeracao | null;
  readonly motivoTexto: string;
  readonly referencia: string;
}

const ehEstado = (v: unknown): v is EstadoDeModeracao =>
  typeof v === 'string' && (ESTADOS as readonly string[]).includes(v);
const ehAcao = (v: unknown): v is AcaoDeModeracao =>
  typeof v === 'string' && (ACOES as readonly string[]).includes(v);
const ehClassificacao = (v: unknown): v is Classificacao =>
  typeof v === 'string' && (CLASSIFICACOES as readonly string[]).includes(v);

const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const recusa = (motivo: MotivoDeRecusa): Veredito => ({
  permitido: false,
  motivo,
  idempotente: false,
  estadoNovo: null,
  motivoTexto: '',
  referencia: '',
});

const nadaAFazer = (motivo: MotivoDeRecusa): Veredito => ({ ...recusa(motivo), idempotente: true });

/**
 * Decide uma ação de moderação.
 *
 * A ordem das recusas é deliberada: autorização antes de forma, forma antes de
 * transição. Assim quem não é Master nunca descobre, pela mensagem, em que
 * estado o evento está.
 */
export function decidirModeracao(pedido: Pedido): Veredito {
  if (!ehAcao(pedido.acao)) return recusa('acao_desconhecida');
  if (!ehEstado(pedido.estadoAtual)) return recusa('estado_desconhecido');
  if (pedido.ehMaster !== true) return recusa('ator_nao_e_master');

  const ator = texto(pedido.atorUserId);
  if (ator === '') return recusa('ator_nao_e_master');

  if (!ehClassificacao(pedido.classificacao)) return recusa('classificacao_invalida');

  const motivoTexto = texto(pedido.motivo);
  if (motivoTexto === '') return recusa('motivo_obrigatorio');
  if (motivoTexto.length > LIMITE_DO_MOTIVO) return recusa('motivo_muito_longo');

  const referencia = texto(pedido.referenciaDoCaso);
  if (referencia === '') return recusa('referencia_obrigatoria');
  if (referencia.length > LIMITE_DA_REFERENCIA) return recusa('referencia_muito_longa');

  // Exigido uma vez, para todas as ações: a trilha afirma o `status` observado,
  // e linha de auditoria sem esse dado afirmaria menos do que o nome promete.
  // Já NÃO é uma decisão — nenhuma transição depende deste valor.
  if (texto(pedido.statusDoEvento) === '') return recusa('status_do_evento_ausente');

  const concluir = (parcial: Partial<Veredito>): Veredito => ({
    permitido: true,
    motivo: null,
    idempotente: false,
    estadoNovo: null,
    motivoTexto,
    referencia,
    ...parcial,
  });

  if (pedido.acao === 'suspender') {
    // Recusa, e não idempotência: o evento JÁ está barrado, então o pedido
    // parte de um modelo mental errado de quem opera, e "nada a fazer"
    // esconderia isso. Tratar como idempotente também gravaria na trilha uma
    // transição que não houve.
    if (pedido.estadoAtual === 'SUSPENSO') return recusa('ja_suspenso');
    // `ja_removido`, e não `nao_esta_removido`: o evento ESTÁ removido, e um
    // motivo que afirma o contrário do estado real engana quem opera. Recusa, e
    // não idempotência: remoção é mais restritiva que suspensão, então o pedido
    // vem de um modelo mental errado, e "nada a fazer" esconderia isso.
    if (pedido.estadoAtual === 'REMOVIDO') return recusa('ja_removido');
    return concluir({ estadoNovo: 'SUSPENSO' });
  }

  if (pedido.acao === 'liberar') {
    if (pedido.estadoAtual === 'ATIVO') return nadaAFazer('nao_esta_suspenso');
    if (pedido.estadoAtual === 'REMOVIDO') return recusa('nao_esta_suspenso');
    // Liberar não republica nada: só deixa de barrar. O `status` do evento
    // nunca foi alterado, então não há estado a devolver nem risco de publicar
    // um rascunho que estava suspenso.
    return concluir({ estadoNovo: 'ATIVO' });
  }

  if (pedido.acao === 'remover') {
    if (pedido.estadoAtual === 'REMOVIDO') return nadaAFazer('ja_removido');
    if (pedido.estadoAtual === 'ATIVO' && pedido.permitirSemSuspensaoPrevia !== true) {
      return recusa('remocao_exige_suspensao_previa');
    }
    const segunda = texto(pedido.segundaAprovacaoPor);
    if (segunda === '') return recusa('remocao_exige_segunda_aprovacao');
    if (segunda === ator) return recusa('segunda_aprovacao_do_mesmo_ator');
    return concluir({ estadoNovo: 'REMOVIDO' });
  }

  // restaurar
  if (pedido.estadoAtual !== 'REMOVIDO') return recusa('nao_esta_removido');
  const anterior = pedido.estadoAnterior;
  // Restauração exige estado anterior EXPLÍCITO. Ausente, nulo ou `REMOVIDO`
  // recusa: sem saber de onde o evento veio, restaurar é adivinhar se ele
  // voltava barrado ou liberado.
  if (anterior !== 'ATIVO' && anterior !== 'SUSPENSO') return recusa('estado_desconhecido');
  // Voltar para SUSPENSO mantém o evento barrado; voltar para ATIVO deixa de
  // barrar. Em nenhum dos dois o `status` do evento é tocado.
  return concluir({ estadoNovo: anterior });
}

/** Operações que a moderação pode barrar. */
export const OPERACOES = [
  'divulgacao_publica',
  'nova_inscricao',
  'novo_pagamento',
  'acesso_operacional',
  'nova_matricula_em_atividade',
  'listagem_publica',
  'leitura_administrativa',
  'historico_e_auditoria',
] as const;
export type Operacao = (typeof OPERACOES)[number];

/**
 * O que cada estado barra.
 *
 * Preservar é tão importante quanto barrar: suspensão em caso de fraude não
 * pode apagar prova, inscrição paga nem trilha. Por isso leitura
 * administrativa e histórico nunca entram na lista de barrados — e há teste
 * que reprova se entrarem.
 *
 * `nova_matricula_em_atividade` entrou por decisão do fundador de 13/12/2026,
 * que fechou a lacuna registrada na revisão: SUSPENSO e REMOVIDO barram
 * matrícula nova e entrada nova em fila de atividade. O que segue preservado
 * nos dois estados, e isso é a metade que importa: histórico de atividades,
 * matrículas existentes, comprovantes, direitos adquiridos, cancelamento e
 * desistência legítimos, reembolso e informação financeira. Nada é apagado.
 *
 * A outra metade da decisão — REMOVIDO barrar também "novas operações de
 * participação" — já está coberta por `acesso_operacional`, que é barrada nos
 * dois estados e fecha balcão, catraca, check-in por credencial, presença,
 * entrega de material e acesso a atividade. Por isso não há operação nova
 * para isso: operação declarada sem ponto de consumo é promessa, e o teste de
 * fiação reprova.
 */
export function barradasPor(estado: unknown): Operacao[] {
  if (estado === 'SUSPENSO') {
    return [
      'divulgacao_publica', 'nova_inscricao', 'novo_pagamento', 'acesso_operacional',
      'nova_matricula_em_atividade',
    ];
  }
  if (estado === 'REMOVIDO') {
    return [
      'divulgacao_publica', 'nova_inscricao', 'novo_pagamento', 'acesso_operacional',
      'nova_matricula_em_atividade', 'listagem_publica',
    ];
  }
  // Estado desconhecido não barra nada aqui de propósito: este módulo descreve
  // efeito, não autoriza. Quem autoriza é `permite()`, que falha fechada.
  return [];
}

/**
 * Autorização de uma operação sob moderação. Falha FECHADA: estado ou operação
 * desconhecidos negam, em vez de liberar.
 */
export function permite(estado: unknown, operacao: unknown): boolean {
  if (!ehEstado(estado)) return false;
  if (typeof operacao !== 'string' || !(OPERACOES as readonly string[]).includes(operacao)) return false;
  return !barradasPor(estado).includes(operacao as Operacao);
}

/**
 * O que o público vê. Nunca a classificação, nunca o motivo interno, nunca a
 * referência do caso: antes de apuração, acusação pública de fraude é risco
 * jurídico, e depois dela continua não sendo assunto do visitante.
 */
export function apresentacaoPublica(estado: unknown): { visivel: boolean; mensagem: string | null } {
  if (estado === 'SUSPENSO') {
    return { visivel: true, mensagem: 'Este evento está temporariamente indisponível.' };
  }
  if (estado === 'REMOVIDO') return { visivel: false, mensagem: null };
  if (estado === 'ATIVO') return { visivel: true, mensagem: null };
  return { visivel: false, mensagem: null };
}
