/**
 * Autorização verificável para comunicação em lote com autores científicos
 * (G6.8, #754).
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * `event-communication-audience.service.ts` monta a prévia dos públicos
 * `CORRESPONDING_AUTHORS` e `ALL_SCIENTIFIC_AUTHORS`, mas recusa o DESPACHO:
 *
 *     if (consentOnly) throw new BadRequestException('Autores exigem base
 *       legal e consentimento de comunicação específicos antes do envio em lote.')
 *
 * A recusa está certa e não deve sair sem substituto. O que falta é o
 * substituto: um registro de autorização que se possa CONFERIR, com titular,
 * escopo, finalidade, instante e revogação. Enquanto ele não existe, a recusa
 * é a única resposta honesta — e é por isso que este módulo nasce antes de
 * qualquer mudança no serviço.
 *
 * O QUE É REUTILIZADO, E NÃO REINVENTADO
 * -------------------------------------
 * Para inscritos, o consentimento já existe e é explícito por evento:
 * `hasCommunicationOptIn` exige `event_communications_consent === true` nos
 * dados da inscrição. Este módulo segue a MESMA ideia — opt-in explícito,
 * específico do evento — para uma entidade que não tem formulário de inscrição.
 * O escopo multi-tenant também já existe e já é triplo na consulta de autorias
 * (autoria, submissão e pessoa, cada uma com `eventId` e `organizationId`):
 * aqui ele é conferido DE NOVO, sobre o registro, como defesa em profundidade.
 *
 * A REGRA CENTRAL
 * ---------------
 * Nega por omissão. Autoria não é consentimento. Ter e-mail não é
 * consentimento. Participar do evento não é consentimento. Só um registro que
 * case titular, organização, evento e finalidade, com instante de concessão no
 * passado e sem revogação, autoriza — e qualquer dúvida nega.
 *
 * Sem efeito colateral, sem import de runtime, sem Prisma: recebe registros
 * simples e devolve decisão. Assim a decisão é testável sem banco, e o teste
 * pode mutá-la para provar que ela de fato nega.
 */

/** Finalidades admitidas. Finalidade desconhecida nunca autoriza. */
export const COMMUNICATION_CONSENT_PURPOSES = ['EVENT_BULK_AUTHORS'] as const;
export type CommunicationConsentPurpose = typeof COMMUNICATION_CONSENT_PURPOSES[number];

/** Motivos de recusa. São o que a auditoria e a tela mostram. */
export const CONSENT_DENIAL_REASONS = [
  'sem_registro',
  'outro_titular',
  'outra_organizacao',
  'outro_evento',
  'outra_finalidade',
  'sem_instante_de_concessao',
  'concessao_no_futuro',
  'revogado',
  'expirado',
  'email_ausente_ou_invalido',
  'autoria_fora_do_escopo',
  // Dois registros para o MESMO titular e a MESMA finalidade violam a
  // unicidade que o banco deve garantir. Nesse estado nao se envia: a
  // autorizacao passaria a depender de qual linha o SELECT trouxe primeiro.
  'registros_conflitantes',
  // Titular que autorizou, mas cujo endereco e compartilhado com outro que
  // NAO autorizou. O endereco inteiro cai.
  'endereco_compartilhado_bloqueado',
] as const;
export type ConsentDenialReason = typeof CONSENT_DENIAL_REASONS[number];

export interface CommunicationConsentScope {
  readonly organizationId: string;
  readonly eventId: string;
  readonly personId: string;
}

export interface CommunicationConsentRecord {
  readonly organizationId: string;
  readonly eventId: string;
  readonly personId: string;
  readonly purpose: string;
  readonly grantedAt: Date | string | null;
  readonly revokedAt?: Date | string | null;
  readonly expiresAt?: Date | string | null;
}

export interface ConsentDecision {
  readonly permitido: boolean;
  readonly motivo: ConsentDenialReason | null;
}

const PERMITIDO: ConsentDecision = { permitido: true, motivo: null };
const nega = (motivo: ConsentDenialReason): ConsentDecision => ({ permitido: false, motivo });

/**
 * Instante válido, ou `null`.
 *
 * `new Date('texto qualquer')` devolve Invalid Date, cuja comparação é sempre
 * falsa — e comparação sempre falsa viraria "não revogado", ou seja, data
 * podre autorizaria. Por isso converter e validar vem antes de comparar.
 */
function instante(valor: Date | string | null | undefined): Date | null {
  if (valor === null || valor === undefined) return null;
  const data = valor instanceof Date ? valor : new Date(valor);
  return Number.isFinite(data.getTime()) ? data : null;
}

/** Instante inválido NÃO é ausência: é dado corrompido, e nega. */
function instanteOuCorrompido(valor: Date | string | null | undefined): Date | null | 'corrompido' {
  if (valor === null || valor === undefined) return null;
  const data = instante(valor);
  return data === null ? 'corrompido' : data;
}

export function isCommunicationConsentPurpose(valor: unknown): valor is CommunicationConsentPurpose {
  return typeof valor === 'string' && COMMUNICATION_CONSENT_PURPOSES.some(p => p === valor);
}

/**
 * Decide um consentimento contra um escopo e uma finalidade, num instante.
 *
 * `agora` é parâmetro, não `new Date()` interno: revalidação no despacho e
 * conferência na prévia têm de poder usar o MESMO instante, e teste de borda
 * precisa escolher o seu.
 */
export function decideCommunicationConsent(
  registro: CommunicationConsentRecord | null | undefined,
  escopo: CommunicationConsentScope,
  finalidade: string,
  agora: Date,
): ConsentDecision {
  // Ausência é recusa. Esta linha é a regra inteira em uma frase: autoria,
  // e-mail e participação não autorizam nada.
  if (!registro) return nega('sem_registro');
  if (!isCommunicationConsentPurpose(finalidade)) return nega('outra_finalidade');
  if (registro.purpose !== finalidade) return nega('outra_finalidade');
  // Escopo conferido sobre o REGISTRO, e não só na consulta: consentimento de
  // outra organização ou de outro evento nunca vale aqui, mesmo que o SELECT
  // que o trouxe estivesse errado.
  if (registro.organizationId !== escopo.organizationId) return nega('outra_organizacao');
  if (registro.eventId !== escopo.eventId) return nega('outro_evento');
  if (registro.personId !== escopo.personId) return nega('outro_titular');

  const concedido = instanteOuCorrompido(registro.grantedAt);
  if (concedido === null || concedido === 'corrompido') return nega('sem_instante_de_concessao');
  // Consentimento datado no futuro não é consentimento: é agenda.
  if (concedido.getTime() > agora.getTime()) return nega('concessao_no_futuro');

  const revogado = instanteOuCorrompido(registro.revokedAt);
  if (revogado === 'corrompido') return nega('revogado');
  // Revogação com data futura também já conta como revogação declarada: na
  // dúvida entre enviar e não enviar, não enviar.
  if (revogado !== null) return nega('revogado');

  const expira = instanteOuCorrompido(registro.expiresAt);
  if (expira === 'corrompido') return nega('expirado');
  if (expira !== null && expira.getTime() <= agora.getTime()) return nega('expirado');

  return PERMITIDO;
}

export interface AuthorshipRow {
  readonly organizationId: string;
  readonly eventId: string;
  readonly personId: string;
  readonly nome: string;
  readonly email: string | null;
}

export interface AuthorizedRecipient {
  readonly name: string;
  readonly email: string;
  readonly personIds: readonly string[];
}

export interface RecipientSelection {
  readonly recipients: readonly AuthorizedRecipient[];
  readonly excludedByReason: Readonly<Record<ConsentDenialReason, number>>;
  readonly duplicates: number;
}

const zeros = (): Record<ConsentDenialReason, number> => {
  const contagem = {} as Record<ConsentDenialReason, number>;
  for (const motivo of CONSENT_DENIAL_REASONS) contagem[motivo] = 0;
  return contagem;
};

/** Mesma higiene de endereço da política de inscritos, e pela mesma razão. */
function enderecoCanonico(email: string | null): string | null {
  if (typeof email !== 'string') return null;
  const limpo = email.trim().toLowerCase();
  if (!limpo || /[<>\u0000-\u001f\u007f]/u.test(limpo)) return null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(limpo)) return null;
  return limpo;
}

function nomeSeguro(nome: string): string {
  const limpo = typeof nome === 'string' ? nome.replace(/[<>\u0000-\u001f\u007f]/gu, '').trim().slice(0, 180) : '';
  return limpo || 'Nome não informado';
}

interface ConsentIndex {
  readonly porTitularEFinalidade: Map<string, CommunicationConsentRecord[]>;
  readonly titularesComAlgumRegistro: Set<string>;
}

const chave = (personId: string, purpose: string) => `${personId}\u0000${purpose}`;

/**
 * Índice por titular E FINALIDADE, restrito ao escopo pedido.
 *
 * A chave inclui a finalidade por achado de revisão da #764: um índice só por
 * titular deixava a autorização depender da ORDEM dos registros — um registro
 * de outra finalidade podia sobrescrever o aplicável, e, pior, um registro
 * revogado podia ser encoberto por outro mais antigo e válido. Autorização que
 * depende da ordem do array não é autorização.
 *
 * Guarda LISTA e não último valor, de propósito: dois registros para a mesma
 * chave são estado anômalo, e quem decide tem de poder recusar por isso em vez
 * de escolher um deles.
 *
 * Função única usada pela seleção E pela revalidação. As duas divergirem foi
 * exatamente a causa do outro achado da mesma revisão.
 */
function indexarConsentimentos(
  consentimentos: readonly CommunicationConsentRecord[],
  escopo: { readonly organizationId: string; readonly eventId: string },
): ConsentIndex {
  const porTitularEFinalidade = new Map<string, CommunicationConsentRecord[]>();
  const titularesComAlgumRegistro = new Set<string>();
  for (const registro of consentimentos) {
    if (registro.organizationId !== escopo.organizationId) continue;
    if (registro.eventId !== escopo.eventId) continue;
    titularesComAlgumRegistro.add(registro.personId);
    const k = chave(registro.personId, registro.purpose);
    const lista = porTitularEFinalidade.get(k);
    if (lista) lista.push(registro);
    else porTitularEFinalidade.set(k, [registro]);
  }
  return { porTitularEFinalidade, titularesComAlgumRegistro };
}

/** Decisão de um titular contra o índice. Independe da ordem dos registros. */
function decidirTitular(
  indice: ConsentIndex,
  escopo: { readonly organizationId: string; readonly eventId: string },
  personId: string,
  finalidade: string,
  agora: Date,
): ConsentDecision {
  if (!isCommunicationConsentPurpose(finalidade)) return nega('outra_finalidade');
  const registros = indice.porTitularEFinalidade.get(chave(personId, finalidade)) ?? [];
  if (registros.length === 0) {
    // Distinguir "nunca autorizou nada" de "autorizou OUTRA coisa" não muda a
    // recusa, mas muda o que o operador lê e consegue corrigir.
    return nega(indice.titularesComAlgumRegistro.has(personId) ? 'outra_finalidade' : 'sem_registro');
  }
  if (registros.length > 1) return nega('registros_conflitantes');
  return decideCommunicationConsent(registros[0], { ...escopo, personId }, finalidade, agora);
}

/**
 * Seleciona os destinatários autorizados de uma lista de autorias.
 *
 * DUAS PASSAGENS, por achado de revisão da #764. Na primeira versão, titular
 * que não autorizava era descartado com `continue` e por isso NÃO entrava na
 * composição do destinatário — então, com dois titulares no mesmo endereço e um
 * deles já revogado ANTES da seleção, o destinatário nascia com apenas o
 * titular que consentia, e a revalidação posterior o aprovava. A revogação de
 * quem compartilha o endereço ficava sem efeito, e a mensagem chegava a quem
 * havia revogado.
 *
 * A regra conservadora que eu já aplicava na revalidação passa a valer também
 * aqui, e pela mesma função: o endereço canônico só é emitido se TODAS as
 * autorias daquele endereço, no escopo, autorizarem.
 *
 * A deduplicação é pelo endereço canônico em minúsculas — a MESMA
 * representação que o outbox indexa —, porque a mesma pessoa aparece em várias
 * autorias e enviar duas vezes é falha visível para quem recebe. E `personIds`
 * leva todos os titulares do grupo emitido, para a revalidação reconferir
 * exatamente os mesmos; como um grupo só é emitido quando ninguém nele recusou,
 * todos eles consentiram por construção.
 */
export function selectAuthorizedAuthorRecipients(
  autorias: readonly AuthorshipRow[],
  consentimentos: readonly CommunicationConsentRecord[],
  escopo: { readonly organizationId: string; readonly eventId: string },
  finalidade: string,
  agora: Date,
): RecipientSelection {
  const excludedByReason = zeros();
  const indice = indexarConsentimentos(consentimentos, escopo);

  // Primeira passagem: agrupa por endereço canônico, guardando a decisão de
  // cada autoria. Nada é emitido aqui.
  const grupos = new Map<string, { nome: string; personId: string; decisao: ConsentDecision }[]>();
  for (const autoria of autorias) {
    if (autoria.organizationId !== escopo.organizationId || autoria.eventId !== escopo.eventId) {
      excludedByReason.autoria_fora_do_escopo++;
      continue;
    }
    const email = enderecoCanonico(autoria.email);
    if (email === null) {
      // Sem endereço válido não há destinatário possível, e também não há
      // endereço para bloquear.
      excludedByReason.email_ausente_ou_invalido++;
      continue;
    }
    const decisao = decidirTitular(indice, escopo, autoria.personId, finalidade, agora);
    const grupo = grupos.get(email);
    if (grupo) grupo.push({ nome: autoria.nome, personId: autoria.personId, decisao });
    else grupos.set(email, [{ nome: autoria.nome, personId: autoria.personId, decisao }]);
  }

  // Segunda passagem: um endereço só sai se NINGUÉM nele recusou.
  const recipients: AuthorizedRecipient[] = [];
  let duplicates = 0;
  for (const [email, grupo] of grupos) {
    const negadas = grupo.filter(item => !item.decisao.permitido);
    if (negadas.length > 0) {
      for (const negada of negadas) excludedByReason[negada.decisao.motivo as ConsentDenialReason]++;
      // Quem autorizou mas divide o endereço com quem não autorizou também cai,
      // e é contado por isso — não por falta de consentimento, que ele deu.
      excludedByReason.endereco_compartilhado_bloqueado += grupo.length - negadas.length;
      continue;
    }
    const personIds: string[] = [];
    for (const item of grupo) if (!personIds.includes(item.personId)) personIds.push(item.personId);
    duplicates += grupo.length - 1;
    recipients.push({ name: nomeSeguro(grupo[0].nome), email, personIds });
  }
  return { recipients, excludedByReason, duplicates };
}

export interface RevalidationOutcome {
  readonly manter: readonly AuthorizedRecipient[];
  readonly descartar: readonly { readonly email: string; readonly motivo: ConsentDenialReason }[];
}

/**
 * Revalida, no instante do despacho, o que a prévia autorizou.
 *
 * Existe porque entre montar a lista e despachar passa tempo, e nesse tempo a
 * pessoa pode revogar. Sem esta conferência a revogação só valeria para o
 * próximo lote — o que faria da revogação uma promessa, não um controle.
 *
 * Um destinatário cai se QUALQUER um dos titulares que o justificavam deixou
 * de autorizar: endereço compartilhado por duas autorias só continua enquanto
 * as duas autorizarem. É o lado conservador, e é o lado certo.
 */
export function revalidateBeforeDispatch(
  destinatarios: readonly AuthorizedRecipient[],
  consentimentos: readonly CommunicationConsentRecord[],
  escopo: { readonly organizationId: string; readonly eventId: string },
  finalidade: string,
  agora: Date,
): RevalidationOutcome {
  const indice = indexarConsentimentos(consentimentos, escopo);
  const manter: AuthorizedRecipient[] = [];
  const descartar: { email: string; motivo: ConsentDenialReason }[] = [];
  for (const destinatario of destinatarios) {
    // Destinatário sem titular registrado não é "sem revogação": é
    // destinatário que ninguém autorizou, e cai.
    if (destinatario.personIds.length === 0) {
      descartar.push({ email: destinatario.email, motivo: 'sem_registro' });
      continue;
    }
    let recusa: ConsentDenialReason | null = null;
    for (const personId of destinatario.personIds) {
      const decisao = decidirTitular(indice, escopo, personId, finalidade, agora);
      if (!decisao.permitido) { recusa = decisao.motivo as ConsentDenialReason; break; }
    }
    if (recusa === null) manter.push(destinatario);
    else descartar.push({ email: destinatario.email, motivo: recusa });
  }
  return { manter, descartar };
}
