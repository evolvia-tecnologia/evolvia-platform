/**
 * Regras de apresentação do consentimento de comunicação com autores (G6.8).
 *
 * Puro de propósito: sem React, sem `fetch`, sem relógio implícito. A tela fica
 * fina e o que tem jeito de errar — rótulo de recusa, combinação de listas,
 * conversão de instante do formulário — é testável sem navegador.
 *
 * NADA AQUI DECIDE AUTORIZAÇÃO. A decisão é do servidor, em
 * `event-communication-consent.policy.ts`, e esta tela apenas EXIBE o que ele
 * respondeu. Reimplementar a regra no cliente criaria uma segunda verdade, e a
 * do cliente é a que não vale.
 */

/** Motivos que a API devolve, em português de tela. */
export const MOTIVOS_DE_RECUSA: Record<string, string> = {
  sem_registro: 'Nunca registrou consentimento',
  outro_titular: 'Registro pertence a outro titular',
  outra_organizacao: 'Registro de outra organização',
  outro_evento: 'Registro de outro evento',
  outra_finalidade: 'Consentiu para outra finalidade',
  sem_instante_de_concessao: 'Registro sem instante de concessão',
  concessao_no_futuro: 'Concessão datada no futuro',
  revogado: 'Consentimento revogado',
  expirado: 'Consentimento expirado',
  email_ausente_ou_invalido: 'Sem endereço de e-mail válido',
  autoria_fora_do_escopo: 'Autoria fora deste evento',
  registros_conflitantes: 'Registros conflitantes: envio bloqueado',
  endereco_compartilhado_bloqueado: 'Endereço compartilhado com quem não autorizou',
  procedencia_desconhecida: 'Procedência do consentimento não declarada',
};

export function rotuloDoMotivo(motivo: string | null | undefined): string {
  if (!motivo) return 'Autorizado';
  return MOTIVOS_DE_RECUSA[motivo] ?? 'Recusado (' + motivo + ')';
}

/** Procedências, em português de tela. */
export const PROCEDENCIAS: Record<string, string> = {
  AUTHOR_PORTAL: 'Portal do autor',
  OPERATOR: 'Registrado por operador',
  IMPORT: 'Importação',
};

export function rotuloDaProcedencia(source: string | null | undefined): string {
  if (!source) return 'Não declarada';
  return PROCEDENCIAS[source] ?? source;
}

export interface ConsentimentoDaApi {
  readonly personId: string;
  readonly name?: string | null;
  readonly source: string | null;
  readonly grantedAt: string | null;
  readonly revokedAt: string | null;
  readonly expiresAt: string | null;
  readonly permitido: boolean;
  readonly motivo: string | null;
}

export interface AutorDaApi {
  readonly personId: string;
  readonly name: string;
}

export interface LinhaDaTela {
  readonly personId: string;
  readonly nome: string;
  readonly permitido: boolean;
  readonly motivo: string | null;
  readonly rotulo: string;
  readonly procedencia: string;
  readonly grantedAt: string | null;
  readonly revokedAt: string | null;
  readonly expiresAt: string | null;
  /** Titular que tem registro, qualquer que seja a decisão. */
  readonly temRegistro: boolean;
}

/**
 * Junta os autores do evento com os registros de consentimento.
 *
 * Autor sem registro aparece como `sem_registro` em vez de desaparecer: a tela
 * existe para mostrar QUEM não autorizou, e uma lista que só mostra quem
 * autorizou esconde exatamente a informação que o operador precisa. Registro de
 * titular que não está mais entre os autores também aparece, porque ele existe
 * e pode ser revogado.
 *
 * A ordenação é por nome e depois por identificador, para a tela não mudar de
 * ordem entre dois carregamentos iguais.
 */
export function combinarAutores(
  autores: readonly AutorDaApi[],
  consentimentos: readonly ConsentimentoDaApi[],
): LinhaDaTela[] {
  const porTitular = new Map<string, ConsentimentoDaApi>();
  for (const registro of consentimentos) porTitular.set(registro.personId, registro);
  const nomes = new Map<string, string>();
  for (const autor of autores) nomes.set(autor.personId, autor.name);
  for (const registro of consentimentos) {
    const nome = typeof registro.name === 'string' ? registro.name.trim() : '';
    if (nome && !nomes.has(registro.personId)) nomes.set(registro.personId, nome);
  }
  const linhas: LinhaDaTela[] = [];
  for (const [personId, nome] of nomes) {
    const registro = porTitular.get(personId);
    linhas.push({
      personId,
      nome: nome.trim() || 'Sem nome registrado',
      permitido: registro ? registro.permitido : false,
      motivo: registro ? registro.motivo : 'sem_registro',
      rotulo: rotuloDoMotivo(registro ? registro.motivo : 'sem_registro'),
      procedencia: rotuloDaProcedencia(registro ? registro.source : null),
      grantedAt: registro ? registro.grantedAt : null,
      revokedAt: registro ? registro.revokedAt : null,
      expiresAt: registro ? registro.expiresAt : null,
      temRegistro: registro !== undefined,
    });
  }
  return linhas.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.personId.localeCompare(b.personId));
}

/**
 * Converte o valor de um `<input type="datetime-local">` em ISO.
 *
 * `datetime-local` não tem fuso: `new Date('2026-12-04T10:00')` é interpretado
 * no fuso de quem está na tela, que é justamente o que o operador quis dizer.
 * Valor vazio ou inválido devolve `null`, e quem chama recusa — em vez de
 * mandar `Invalid Date` para a API e receber erro genérico.
 */
export function instanteDoFormulario(valor: string | null | undefined): string | null {
  if (typeof valor !== 'string' || !valor.trim()) return null;
  const data = new Date(valor);
  return Number.isFinite(data.getTime()) ? data.toISOString() : null;
}

export interface PedidoDeConcessao {
  readonly personId: string;
  readonly purpose: string;
  readonly manifestedAt: string;
  readonly expiresAt?: string;
  readonly reason?: string;
}

/**
 * Corpo da concessão.
 *
 * NÃO carrega `source`: a procedência é decidida pelo fluxo autenticado no
 * servidor, e mandá-la daqui é recusado pela API — por achado de revisão, para
 * que a rota de operador não possa registrar uma ação como se tivesse partido
 * do titular. Também não carrega `grantedAt`: quem concede informa QUANDO O
 * TITULAR MANIFESTOU, e o resto é do servidor.
 */
export function corpoDaConcessao(entrada: {
  personId: string;
  purpose: string;
  manifestedAt: string | null | undefined;
  expiresAt?: string | null;
  reason?: string | null;
}): PedidoDeConcessao {
  const personId = entrada.personId.trim();
  if (!personId) throw new Error('Escolha o titular.');
  const manifestedAt = instanteDoFormulario(entrada.manifestedAt);
  if (!manifestedAt) throw new Error('Informe quando o titular manifestou o consentimento.');
  const corpo: PedidoDeConcessao = { personId, purpose: entrada.purpose, manifestedAt };
  const expiresAt = instanteDoFormulario(entrada.expiresAt);
  const reason = typeof entrada.reason === 'string' ? entrada.reason.trim() : '';
  return {
    ...corpo,
    ...(expiresAt ? { expiresAt } : {}),
    ...(reason ? { reason } : {}),
  };
}

export function corpoDaRevogacao(entrada: {
  personId: string;
  purpose: string;
  reason?: string | null;
}): { personId: string; purpose: string; reason?: string } {
  const personId = entrada.personId.trim();
  if (!personId) throw new Error('Escolha o titular.');
  const reason = typeof entrada.reason === 'string' ? entrada.reason.trim() : '';
  return { personId, purpose: entrada.purpose, ...(reason ? { reason } : {}) };
}

/** Data legível, ou travessão. Nunca "Invalid Date" na tela. */
export function dataLegivel(valor: string | null | undefined): string {
  if (typeof valor !== 'string' || !valor) return '—';
  const data = new Date(valor);
  if (!Number.isFinite(data.getTime())) return '—';
  return data.toLocaleString('pt-BR');
}
