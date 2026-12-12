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
    onde: 'event-publication/event-publication-public.service.ts',
    efeitoEsperado: 'a página pública responde a indisponibilidade em vez do conteúdo',
    ligado: true,
    arquivos: ['event-publication/event-publication-public.service.ts'],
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
    onde: 'registration-reservations.service.ts',
    efeitoEsperado: 'reserva nova recusada; reservas existentes preservadas',
    ligado: true,
    arquivos: ['registration-reservations.service.ts'],
  },
  {
    operacao: 'novo_pagamento',
    onde: 'registration-order-checkout.service.ts',
    efeitoEsperado: 'checkout novo recusado; cobrança em andamento conservada para conciliação, '
      + 'inclusive leitura de status e reembolso — que a suspensão existe para permitir, não para impedir',
    ligado: true,
    arquivos: ['registration-order-checkout.service.ts'],
  },
  {
    operacao: 'acesso_operacional',
    onde: 'event-desk.service.ts (via guard, ao lado de OperatorCapabilityGuard)',
    efeitoEsperado: 'balcão recusa operação; leitura do painel continua',
    ligado: true,
    arquivos: ['event-desk.service.ts'],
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
