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

/**
 * Procedencias admitidas: COMO o consentimento foi colhido.
 *
 * Espelha, byte a byte, o CHECK `source IN ('AUTHOR_PORTAL', 'OPERATOR',
 * 'IMPORT')` da migration `20261203220000_event_author_communication_consent`,
 * onde a coluna e NOT NULL. Lista fechada nas duas pontas, pela mesma razao
 * que a finalidade: "veio de algum lugar" nao e base legal, e procedencia
 * desconhecida nao e auditavel.
 */
export const COMMUNICATION_CONSENT_SOURCES = ['AUTHOR_PORTAL', 'OPERATOR', 'IMPORT'] as const;
export type CommunicationConsentSource = typeof COMMUNICATION_CONSENT_SOURCES[number];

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
  // Registro sem procedencia declarada, ou com procedencia fora da lista
  // fechada. Consentimento que ninguem consegue demonstrar como foi colhido
  // nao autoriza envio: a LGPD exige poder DEMONSTRAR o consentimento, e
  // procedencia e parte dessa demonstracao.
  'procedencia_desconhecida',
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
  /**
   * Procedencia, OBRIGATORIA no tipo de proposito: quem construir um registro
   * em TypeScript e obrigado pelo compilador a dizer de onde ele veio. Aceita
   * `null` porque registro vindo de importacao antiga ou de cache pode nao ter
   * a coluna, e nesse caso a decisao NEGA em vez de supor.
   */
  readonly source: string | null;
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

export function isCommunicationConsentSource(valor: unknown): valor is CommunicationConsentSource {
  return typeof valor === 'string' && COMMUNICATION_CONSENT_SOURCES.some(f => f === valor);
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
  // Procedencia antes dos instantes, de proposito: registro que ninguem sabe
  // como foi colhido nao e consentimento demonstravel, e a data de concessao
  // nao conserta isso. O banco tambem recusa, por CHECK e NOT NULL — duas
  // camadas, e a de cima nao sai porque a de baixo existe.
  if (!isCommunicationConsentSource(registro.source)) return nega('procedencia_desconhecida');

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

// ===========================================================================
// RAZAO APPEND-ONLY: historico, e nao estado atual
// ===========================================================================
//
// POR QUE EXISTE, NAS PALAVRAS DO PROBLEMA
// ----------------------------------------
// `EventAuthorCommunicationConsent` guarda a decisao VIGENTE de cada titular
// por finalidade — uma linha por (organizacao, evento, titular, finalidade).
// Reconceder depois de revogar sobrescreve `grantedAt` e limpa `revokedAt`, e
// o instante da revogacao anterior SE PERDE. Para consentimento isso nao e
// detalhe: a prova de que alguem revogou em determinado dia e justamente o que
// se precisa mostrar depois.
//
// Entao sao duas coisas distintas, e misturar as duas e o erro a evitar:
//
//   razao (append-only)  -> o que aconteceu, em ordem, com procedencia e autor
//   projecao (vigente)   -> o que vale agora, para a consulta quente
//
// Mesma divisao de `EventOperatorGrantEvent` (razao) e `EventOperatorGrant`
// (projecao) em `operator-capability.prisma`, e pela mesma razao declarada la:
// a projecao existe para a consulta ser um indice, e PODE SER RECONSTRUIDA a
// qualquer momento a partir da razao. `projectConsentFromLedger` abaixo e esse
// reconstrutor, e e puro — da para conferir a projecao contra a razao sem
// banco, e e isso que torna a trilha auditavel em vez de apenas armazenada.
//
// ESCOPO MINIMO, DE PROPOSITO
// ---------------------------
// A ordem pedia avaliar "a necessidade de uma trilha historica minima para
// concessao, revogacao e reconcessao, sem ampliar desnecessariamente o
// escopo". Sao exatamente dois tipos de entrada, GRANTED e REVOKED, porque
// reconcessao e um GRANTED posterior a um REVOKED — nao precisa de tipo
// proprio. Nada de diff de campos, nada de versionamento de texto.
//
// ORDEM AMBIGUA NAO DECIDE
// ------------------------
// A projecao recusa quando a razao nao determina um resultado: instante
// corrompido ou ausente, tipo desconhecido, e — o caso que importa — GRANTED e
// REVOKED no MESMO instante. Nesse empate, qual deles "venceu" dependeria da
// ordem em que o SELECT devolveu as linhas, e autorizacao que depende da ordem
// do array nao e autorizacao. Foi o achado `r4790941580` desta propria PR, e a
// licao vale igual aqui.

/** Tipos de entrada da razao. Reconcessao e um GRANTED posterior. */
export const CONSENT_LEDGER_KINDS = ['GRANTED', 'REVOKED'] as const;
export type ConsentLedgerKind = typeof CONSENT_LEDGER_KINDS[number];

export function isConsentLedgerKind(valor: unknown): valor is ConsentLedgerKind {
  return typeof valor === 'string' && CONSENT_LEDGER_KINDS.some(k => k === valor);
}

/**
 * Os campos de uma entrada que MUDAM a decisao, reduzidos a uma string
 * comparavel. Validade entra pelo valor do instante, e nao pelo objeto, para
 * que `Date` e a mesma data em texto contem como iguais; validade corrompida
 * entra pelo texto original, para que duas corrupcoes diferentes nao se
 * confundam.
 */
function assinaturaDecisoria(entrada: CommunicationConsentLedgerEntry): string {
  const expira = instanteOuCorrompido(entrada.expiresAt);
  const validade = expira === null ? 'sem-validade'
    : expira === 'corrompido' ? 'corrompida:' + String(entrada.expiresAt)
      : String(expira.getTime());
  return [entrada.kind, String(entrada.source), validade].join('\u0000');
}

/**
 * Uma entrada da razao. Nunca sofre UPDATE nem DELETE: revogar e inserir uma
 * linha nova, e e por isso que o historico nao se perde.
 */
export interface CommunicationConsentLedgerEntry {
  readonly organizationId: string;
  readonly eventId: string;
  readonly personId: string;
  readonly purpose: string;
  readonly kind: string;
  /** Procedencia da ACAO, exigida tambem na revogacao. */
  readonly source: string | null;
  readonly occurredAt: Date | string | null;
  /** So faz sentido em GRANTED; o banco recusa em REVOKED por CHECK. */
  readonly expiresAt?: Date | string | null;
  readonly actorUserId?: string | null;
  readonly reason?: string | null;
}

/** Por que a razao nao determinou um resultado. `null` e razao legivel. */
export type ConsentLedgerAmbiguity = 'instante_invalido' | 'tipo_desconhecido' | 'empate_no_instante';

export interface ConsentLedgerProjection {
  /**
   * O registro vigente reconstruido, ou `null` quando a razao nao tem nenhuma
   * entrada no escopo e finalidade pedidos, ou nao e legivel.
   */
  readonly registro: CommunicationConsentRecord | null;
  /** Entradas que pertencem ao escopo e a finalidade pedidos. */
  readonly consideradas: number;
  /** Entradas de outro escopo, outro titular ou outra finalidade. */
  readonly ignoradas: number;
  readonly ambiguidade: ConsentLedgerAmbiguity | null;
}

/**
 * Reconstroi o estado vigente de UM titular a partir da razao.
 *
 * Nao recebe `agora` e nao olha o relogio: expiracao, concessao no futuro e
 * revogacao sao julgadas por `decideCommunicationConsent`, que ja faz isso e
 * ja tem mutante provando cada borda. Aqui so se responde "qual e o registro
 * vigente segundo o historico", e essa resposta nao depende do instante em que
 * se pergunta.
 */
export function projectConsentFromLedger(
  entradas: readonly CommunicationConsentLedgerEntry[],
  escopo: CommunicationConsentScope,
  finalidade: string,
): ConsentLedgerProjection {
  let ignoradas = 0;
  const consideradas: { entrada: CommunicationConsentLedgerEntry; instante: Date }[] = [];
  let instanteInvalido = false;
  let tipoDesconhecido = false;

  for (const entrada of entradas) {
    if (entrada.organizationId !== escopo.organizationId
      || entrada.eventId !== escopo.eventId
      || entrada.personId !== escopo.personId
      || entrada.purpose !== finalidade) { ignoradas++; continue; }
    // Entrada no escopo com instante ilegivel NAO pode ser descartada como
    // ruido: ela pode ser exatamente a revogacao, e descartar revogacao e o
    // pior erro possivel aqui. Marca e nega.
    const quando = instanteOuCorrompido(entrada.occurredAt);
    if (quando === null || quando === 'corrompido') { instanteInvalido = true; consideradas.push({ entrada, instante: new Date(0) }); continue; }
    if (!isConsentLedgerKind(entrada.kind)) { tipoDesconhecido = true; }
    consideradas.push({ entrada, instante: quando });
  }

  if (consideradas.length === 0) return { registro: null, consideradas: 0, ignoradas, ambiguidade: null };
  if (instanteInvalido) return { registro: null, consideradas: consideradas.length, ignoradas, ambiguidade: 'instante_invalido' };
  if (tipoDesconhecido) return { registro: null, consideradas: consideradas.length, ignoradas, ambiguidade: 'tipo_desconhecido' };

  let ultimo = consideradas[0].instante.getTime();
  for (const item of consideradas) if (item.instante.getTime() > ultimo) ultimo = item.instante.getTime();
  const noUltimoInstante = consideradas.filter(item => item.instante.getTime() === ultimo);
  // Empate se olha TODOS os campos que decidem, e nao so o tipo.
  //
  // Achado `r4794904940` desta PR: comparar apenas `kind` deixava passar dois
  // GRANTED no mesmo instante com `expiresAt` diferentes — um vigente e outro
  // expirado —, e ai `noUltimoInstante[0]` escolhia qual valia, de novo pela
  // ordem do array. `source` tem o mesmo efeito, porque procedencia invalida
  // nega. Entao a assinatura cobre os tres, e duplicata EQUIVALENTE continua
  // passando, que e o caso legitimo.
  //
  // `actorUserId` e `reason` ficam DE FORA de proposito: identificam quem agiu
  // e por que, nao mudam a decisao, e incluir qualquer um deles faria duas
  // linhas inofensivas negarem.
  const assinaturas = new Set(noUltimoInstante.map(item => assinaturaDecisoria(item.entrada)));
  if (assinaturas.size > 1) return { registro: null, consideradas: consideradas.length, ignoradas, ambiguidade: 'empate_no_instante' };

  const vigente = noUltimoInstante[0].entrada;
  if (vigente.kind === 'REVOKED') {
    // RECONSTRUIR TEM DE DEVOLVER A LINHA GRAVADA, e nao apenas a mesma
    // decisao. Achado `r4795333124` desta PR. A versao anterior trocava
    // `source` e `expiresAt` da CONCESSAO pela
    // procedencia da revogacao e por `null`, e devolvia o instante da ULTIMA
    // revogacao enquanto o servico preserva o da PRIMEIRA. A decisao batia nos
    // dois casos — `revogado` — e exatamente por isso o defeito passava: o
    // `divergente` de `history()` comparava decisoes, nao dados. Reconstrutor
    // que muda os dados ao reconstruir nao serve para conferir projecao.
    //
    // Agora: a procedencia e a validade sao as da concessao vigente, porque
    // sao atributos do CONSENTIMENTO e nao do ato de revogar; e `revokedAt` e
    // a PRIMEIRA revogacao posterior a essa concessao, igual ao que o
    // `updateMany ... revokedAt: null` do servico preserva.
    let concessao: { instante: Date; entrada: CommunicationConsentLedgerEntry } | null = null;
    for (const item of consideradas) {
      if (item.entrada.kind !== 'GRANTED') continue;
      if (item.instante.getTime() > ultimo) continue;
      if (concessao === null || item.instante.getTime() > concessao.instante.getTime()) {
        concessao = { instante: item.instante, entrada: item.entrada };
      }
    }
    // Ha pelo menos uma revogacao em `ultimo`, que e o instante mais recente;
    // entao este laco sempre encontra alguma.
    let primeira = ultimo;
    for (const item of consideradas) {
      if (item.entrada.kind !== 'REVOKED') continue;
      if (concessao !== null && item.instante.getTime() < concessao.instante.getTime()) continue;
      if (item.instante.getTime() < primeira) primeira = item.instante.getTime();
    }
    const validade = concessao === null ? null : instanteOuCorrompido(concessao.entrada.expiresAt);
    return {
      registro: {
        organizationId: escopo.organizationId, eventId: escopo.eventId, personId: escopo.personId,
        purpose: vigente.purpose,
        // Sem concessao anterior na razao, a procedencia da revogacao e o
        // unico dado existente — e a decisao nega de todo modo.
        source: concessao === null ? vigente.source : concessao.entrada.source,
        grantedAt: concessao === null ? new Date(ultimo) : concessao.instante,
        revokedAt: new Date(primeira),
        expiresAt: validade === 'corrompido' ? (concessao?.entrada.expiresAt ?? null) : validade,
      },
      consideradas: consideradas.length, ignoradas, ambiguidade: null,
    };
  }

  const expira = instanteOuCorrompido(vigente.expiresAt);
  return {
    registro: {
      organizationId: escopo.organizationId, eventId: escopo.eventId, personId: escopo.personId,
      purpose: vigente.purpose, source: vigente.source,
      grantedAt: new Date(ultimo), revokedAt: null,
      // Validade corrompida NAO vira "sem validade", que autorizaria para
      // sempre: vira a string original, e `decideCommunicationConsent` nega
      // por `expirado`.
      expiresAt: expira === 'corrompido' ? (vigente.expiresAt ?? null) : expira,
    },
    consideradas: consideradas.length, ignoradas, ambiguidade: null,
  };
}

/**
 * Decide direto da razao, sem passar pela projecao gravada.
 *
 * E o caminho da auditoria: comparar esta decisao com a que a projecao produz
 * mostra divergencia entre historico e estado. Divergir e defeito de quem
 * escreve a projecao, e esta funcao e como se descobre.
 */
export function decideConsentFromLedger(
  entradas: readonly CommunicationConsentLedgerEntry[],
  escopo: CommunicationConsentScope,
  finalidade: string,
  agora: Date,
): ConsentDecision {
  if (!isCommunicationConsentPurpose(finalidade)) return nega('outra_finalidade');
  const projecao = projectConsentFromLedger(entradas, escopo, finalidade);
  if (projecao.ambiguidade === 'instante_invalido') return nega('sem_instante_de_concessao');
  // Tipo desconhecido e empate no mesmo instante sao o mesmo defeito do
  // registros_conflitantes: estado em que a autorizacao dependeria da ordem.
  if (projecao.ambiguidade !== null) return nega('registros_conflitantes');
  return decideCommunicationConsent(projecao.registro, escopo, finalidade, agora);
}

// ===========================================================================
// PEDIDOS: o que entra pela borda antes de virar linha no banco
// ===========================================================================
//
// Puro de proposito, como o resto deste arquivo. O servico so traduz o erro
// para `BadRequestException`, exatamente como `snapshot()` faz com
// `communicationAudienceInput`. Assim a validacao da borda e testavel sem
// Nest e sem banco, e o teste pode muta-la para provar que ela de fato recusa.
//
// `agora` e parametro, nao `new Date()` interno, pelo mesmo motivo das
// decisoes: o servico precisa usar O MESMO instante na validacao, no
// `grantedAt` da projecao e no `occurredAt` da razao. Se divergirem, a razao
// reconstroi um registro diferente do gravado — e e justamente essa
// divergencia que a auditoria procura.

const LIMITE_MOTIVO = 200; // igual ao VARCHAR(200) das duas tabelas

function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor.replace(/[\u0000-\u001f\u007f]/gu, '').trim() : '';
}

function identificador(valor: unknown, campo: string): string {
  const limpo = texto(valor);
  if (!limpo || limpo.length > 200) throw new Error(campo + ' é obrigatório.');
  return limpo;
}

function corpo(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Corpo da requisição inválido.');
  return raw as Record<string, unknown>;
}

function finalidadePedida(valor: unknown): CommunicationConsentPurpose {
  if (!isCommunicationConsentPurpose(valor)) throw new Error('Finalidade de consentimento não admitida.');
  return valor;
}

function procedenciaPedida(valor: unknown): CommunicationConsentSource {
  if (!isCommunicationConsentSource(valor)) throw new Error('Procedência do consentimento não admitida.');
  return valor;
}

/**
 * Procedencia: decidida pelo FLUXO AUTENTICADO, nunca pelo corpo.
 *
 * Achado `r4795332944` desta PR, e procede: aceitando `source` no corpo, a rota
 * de operador podia registrar `AUTHOR_PORTAL` — isto e, gravar uma acao como se
 * tivesse partido do proprio titular. Procedencia falsificavel nao e
 * procedencia; e justamente o contrario do que ela existe para dar.
 *
 * Recusar o campo em vez de ignorar em silencio e deliberado: cliente que
 * manda `source` acredita que ele vale, e descobrir isso por erro e melhor que
 * descobrir por auditoria.
 */
function procedenciaDoFluxo(dados: Record<string, unknown>, procedencia: unknown): CommunicationConsentSource {
  if ('source' in dados) throw new Error('Procedência não é informada pelo cliente.');
  return procedenciaPedida(procedencia);
}

function motivoPedido(valor: unknown): string | null {
  const limpo = texto(valor);
  if (!limpo) return null;
  if (limpo.length > LIMITE_MOTIVO) throw new Error('Motivo excede ' + LIMITE_MOTIVO + ' caracteres.');
  return limpo;
}

export interface ConsentGrantRequest {
  readonly personId: string;
  readonly purpose: CommunicationConsentPurpose;
  readonly source: CommunicationConsentSource;
  /**
   * Quando o TITULAR manifestou o consentimento — nao quando o operador
   * digitou. Obrigatorio, e e o que vira `grantedAt` e `occurredAt`.
   *
   * Achados `r4795332996` e `r4795333034`: com o instante vindo do relogio do
   * servidor, (a) repetir o mesmo POST depois de uma revogacao virava
   * RECONCESSAO silenciosa, sem nova manifestacao do titular, e (b) uma
   * concessao que capturasse o instante antes de uma revogacao podia confirmar
   * depois dela, deixando a projecao autorizando o que a razao nega.
   *
   * Exigir o instante da manifestacao resolve os dois: o pedido repetido
   * carrega o instante ORIGINAL, que e anterior a revogacao, e o servico recusa
   * porque uma concessao so pode ser o ato cronologicamente mais recente. E
   * `recordedAt` da razao continua guardando quando a linha foi gravada, de
   * modo que consentimento retroativo aparece na auditoria como `occurredAt`
   * muito anterior a `recordedAt`, em vez de passar por despercebido.
   */
  readonly manifestedAt: Date;
  readonly expiresAt: Date | null;
  readonly reason: string | null;
}

export interface ConsentRevokeRequest {
  readonly personId: string;
  readonly purpose: CommunicationConsentPurpose;
  readonly source: CommunicationConsentSource;
  readonly reason: string | null;
}

/**
 * Pedido de concessao. Recusa o que o banco tambem recusaria, e antes dele,
 * para que a mensagem chegue ao operador em vez de um erro de constraint.
 */
export function consentGrantRequest(raw: unknown, agora: Date, procedencia: unknown): ConsentGrantRequest {
  const dados = corpo(raw);
  const source = procedenciaDoFluxo(dados, procedencia);
  // Só texto ou `Date`. Número viraria milissegundos desde 1970 em silêncio, e
  // `0` entraria como manifestação em 1970 — reinterpretação muda, e não
  // recusa, o que o cliente disse.
  const manifestadoBruto = dados.manifestedAt;
  const manifestado = typeof manifestadoBruto === 'string' || manifestadoBruto instanceof Date
    ? instante(manifestadoBruto) : null;
  if (manifestado === null) throw new Error('Instante da manifestação do titular é obrigatório.');
  // Consentimento datado no futuro e agenda, nao consentimento — a decisao ja
  // nega por `concessao_no_futuro`, e a borda diz isso em portugues antes.
  if (manifestado.getTime() > agora.getTime()) throw new Error('Instante da manifestação não pode estar no futuro.');
  const expiraBruto = dados.expiresAt;
  let expiresAt: Date | null = null;
  if (expiraBruto !== null && expiraBruto !== undefined && expiraBruto !== '') {
    const data = instante(expiraBruto as Date | string);
    if (data === null) throw new Error('Validade do consentimento inválida.');
    // O CHECK do banco exige `expiresAt > grantedAt`, e `grantedAt` sera o
    // instante da MANIFESTACAO. Conferir contra ele, e nao contra `agora`, e o
    // que mantem a borda e o banco dizendo a mesma coisa. Alem disso a validade
    // tem de ser futura tambem em relacao a `agora`: validade ja vencida nao e
    // consentimento curto, e sim registro sem efeito.
    if (data.getTime() <= manifestado.getTime()) throw new Error('Validade do consentimento deve ser posterior à manifestação.');
    if (data.getTime() <= agora.getTime()) throw new Error('Validade do consentimento deve ser futura.');
    expiresAt = data;
  }
  return {
    personId: identificador(dados.personId, 'Titular'),
    purpose: finalidadePedida(dados.purpose),
    source,
    manifestedAt: manifestado,
    expiresAt,
    reason: motivoPedido(dados.reason),
  };
}

/**
 * Pedido de revogacao. Exige procedencia tambem aqui: revogacao tem origem, e
 * "alguem pediu de algum jeito" nao e registro auditavel.
 */
export function consentRevokeRequest(raw: unknown, procedencia: unknown): ConsentRevokeRequest {
  const dados = corpo(raw);
  return {
    personId: identificador(dados.personId, 'Titular'),
    purpose: finalidadePedida(dados.purpose),
    source: procedenciaDoFluxo(dados, procedencia),
    reason: motivoPedido(dados.reason),
  };
}
