/**
 * Registro e revogação do consentimento de comunicação com autores científicos
 * (G6.8, #764).
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * A decisão já existia e estava provada (`event-communication-consent.policy.ts`),
 * e as duas tabelas já existiam. Faltava o que escreve nelas: sem este fluxo,
 * nenhuma linha jamais é criada, e um controle que nunca tem dado é um controle
 * inerte — recusa sempre, por falta de registro, e não por decisão.
 *
 * O QUE ELE NÃO FAZ, DE PROPÓSITO
 * -------------------------------
 * Não toca `event-communication-audience.service.ts`. A recusa do despacho para
 * públicos de autores continua intacta, byte a byte. Registrar consentimento e
 * passar a confiar nele são dois passos, e o segundo só é honesto depois de
 * haver o primeiro, as interfaces e a prova em banco do fluxo completo.
 *
 * AUTORIZAÇÃO: O MESMO ESCOPO DOS VIZINHOS, E NÃO UM NOVO
 * -------------------------------------------------------
 * `scope()` é o mesmo de `EventCommunicationAudienceService`: resolve o evento,
 * exige papel de `EVENT_EDITOR_ROLES` na organização dele e devolve
 * `{ eventId, organizationId }`, que acompanha TODA consulta. Evento
 * inexistente e falta de papel respondem igual — `Evento não encontrado.` —
 * para não transformar o erro em oráculo de existência.
 *
 * O titular é conferido DENTRO do escopo antes de qualquer escrita: autor de
 * outro evento ou de outra organização não recebe consentimento neste.
 *
 * UM INSTANTE SÓ, PARA A RAZÃO E A PROJEÇÃO NÃO DIVERGIREM
 * --------------------------------------------------------
 * `agora` é calculado uma vez e usado na validação do pedido, no `grantedAt`
 * da projeção e no `occurredAt` da razão. Se divergissem, a reconstrução pela
 * razão produziria um registro diferente do gravado — e é exatamente essa
 * divergência que `history()` existe para denunciar.
 *
 * AS DUAS ESCRITAS SÃO UMA TRANSAÇÃO
 * ----------------------------------
 * Projeção e razão num `$transaction` só, como `operator-capability.repository.ts`
 * faz com `EventOperatorGrant` e `EventOperatorGrantEvent`. Meia escrita é o
 * pior resultado possível: projeção sem razão perde o histórico, e razão sem
 * projeção faz a consulta quente discordar da verdade.
 *
 * REVOGAÇÃO PRESERVA O PRIMEIRO INSTANTE
 * --------------------------------------
 * Revogar duas vezes grava DUAS entradas na razão — o titular pediu duas vezes,
 * e isso é fato — mas a projeção mantém o instante da PRIMEIRA revogação, que é
 * o que vale juridicamente. O `updateMany` com `revokedAt: null` no `where` faz
 * isso de forma atômica: a segunda chamada não encontra linha para atualizar.
 *
 * Revogar sem consentimento registrado responde 404. Recusa preventiva de quem
 * nunca consentiu é outro conceito — lista de oposição —, e não entra aqui: pela
 * regra de negar por omissão, quem não consentiu já não recebe nada.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthorizationService } from './authorization.service';
import { EVENT_EDITOR_ROLES } from './membership-policy';
import { PrismaService } from './prisma.service';
import {
  COMMUNICATION_CONSENT_PURPOSES,
  consentGrantRequest,
  consentRevokeRequest,
  decideCommunicationConsent,
  decideConsentFromLedger,
  isCommunicationConsentPurpose,
  projectConsentFromLedger,
} from './event-communication-consent.policy';

const LIMITE_LISTAGEM = 5000;
const LIMITE_HISTORICO = 1000;

/**
 * Procedencia DESTE fluxo, fixada no servidor.
 *
 * Achado `r4795332944`: aceitar `source` no corpo deixava a rota de operador
 * gravar `AUTHOR_PORTAL`, isto e, registrar uma acao como se tivesse partido do
 * proprio titular. A procedencia e o que torna o consentimento auditavel, e
 * procedencia que o cliente escolhe nao audita nada.
 *
 * `AUTHOR_PORTAL` fica reservada a jornada autenticada do titular e `IMPORT` a
 * um fluxo de importacao; nenhuma das duas existe ainda, entao hoje a unica
 * procedencia alcancavel pela API e esta.
 */
const PROCEDENCIA_DO_OPERADOR = 'OPERATOR';

@Injectable()
export class EventAuthorCommunicationConsentService {
  constructor(private readonly prisma: PrismaService, private readonly authorization: AuthorizationService) {}

  private async scope(userId: string, eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, organizationId: true } });
    if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
    try {
      await this.authorization.requireRole(userId, event.organizationId, EVENT_EDITOR_ROLES);
    } catch (erro) {
      // EVENTO INEXISTENTE E FALTA DE PAPEL RESPONDEM IGUAL, de propósito.
      //
      // `requireRole` recusa com "Organização não encontrada.", e eu afirmava
      // no cabeçalho que as duas respostas eram indistinguíveis — não eram.
      // Dois textos diferentes transformam o erro em oráculo: quem recebe
      // "Organização não encontrada." aprende que o evento EXISTE e que o
      // problema é permissão, o que é exatamente o que um identificador
      // sondado não deve revelar. Encontrado ao escrever a prova de escopo em
      // PostgreSQL, que esperava a resposta unificada que o comentário
      // prometia.
      //
      // Só a recusa de autorização é reescrita: erro de banco continua subindo
      // como erro de banco, para não virar 404 silencioso.
      if (erro instanceof NotFoundException) throw new NotFoundException('Evento não encontrado.');
      throw erro;
    }
    return { eventId: event.id, organizationId: event.organizationId };
  }

  private finalidade(bruta: string | undefined) {
    const pedida = bruta === undefined || bruta === '' ? COMMUNICATION_CONSENT_PURPOSES[0] : bruta;
    if (!isCommunicationConsentPurpose(pedida)) throw new BadRequestException('Finalidade de consentimento não admitida.');
    return pedida;
  }

  private async titular(escopo: { organizationId: string; eventId: string }, personId: string) {
    const pessoa = await this.prisma.scientificPerson.findFirst({
      where: { ...escopo, id: personId }, select: { id: true },
    });
    if (!pessoa) throw new NotFoundException('Autor não encontrado neste evento.');
    return pessoa.id;
  }

  /**
   * Trava serializadora por titular e finalidade.
   *
   * Achado `r4795333034`: `grant` e `revoke` concorrentes podiam intercalar, e
   * uma concessao confirmada DEPOIS de uma revogacao de instante posterior
   * deixava a projecao autorizando o que a razao nega. Sem a trava, conferir o
   * instante mais recente nao resolve: em READ COMMITTED os dois leriam o
   * mesmo maximo e os dois passariam, e a ordem passaria a ser decidida pela
   * ordem de commit, nao pelo instante.
   *
   * `pg_advisory_xact_lock` e liberada no fim da transacao, sempre, inclusive
   * em rollback. Colisao de `hashtext` apenas faz duas chaves diferentes
   * compartilharem a trava: custa contencao, nunca correcao.
   */
  private async travar(tx: Prisma.TransactionClient, chave: { organizationId: string; eventId: string; personId: string; purpose: string }) {
    // A CHAVE NAO PODE CONTER NUL, e era isso que derrubava o job.
    //
    // Esta linha juntava as quatro partes com `\u0000`. PostgreSQL NAO aceita o
    // byte 0x00 dentro de um valor `text`: o parametro e recusado com
    // `22021 invalid byte sequence for encoding "UTF8": 0x00`, apontando
    // `unnamed portal parameter $1`. Como `travar()` e o PRIMEIRO comando da
    // transacao de `grant` e de `revoke`, a transacao fica abortada
    // (`25P02`), o COMMIT vira ROLLBACK e NENHUMA linha e escrita — ou seja,
    // o fluxo inteiro era inalcancavel em banco real. Medido em PostgreSQL
    // 16.15 real, com o parametro enviado byte a byte pelo protocolo: a chave
    // com NUL aborta a transacao e a mesma chamada com esta chave grava e
    // libera no commit.
    //
    // Prefixo de comprimento em vez de separador: `9:organizac|...` e injetivo
    // sem depender de nenhum caractere estar ausente das partes, o que um
    // separador escolhido sempre pressupoe.
    //
    // `$executeRaw` e nao `$queryRaw`: `pg_advisory_xact_lock` devolve `void`,
    // e `$queryRaw` tenta DESSERIALIZAR as colunas do resultado — tipo `void`
    // nao tem desserializador no cliente, entao a chamada falha em tempo de
    // execucao mesmo com o SQL correto. `$executeRaw` descarta as linhas e so
    // executa, que e exatamente o que uma trava precisa.
    const texto = [chave.organizationId, chave.eventId, chave.personId, chave.purpose]
      .map(parte => parte.length + ':' + parte).join('|');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${texto}))`;
  }

  private async ultimaAcao(tx: Prisma.TransactionClient, chave: { organizationId: string; eventId: string; personId: string; purpose: string }) {
    return tx.eventAuthorCommunicationConsentEvent.findFirst({
      where: chave, orderBy: [{ occurredAt: 'desc' }], select: { occurredAt: true, kind: true },
    });
  }

  /**
   * Concede ou RECONCEDE. Reconcessão é uma entrada nova na razão, não um
   * apagamento.
   *
   * A regra que sustenta tudo: **uma concessão só pode ser o ato
   * cronologicamente mais recente**. Se a razão já tem ação igual ou posterior
   * ao instante da manifestação, o pedido é recusado (409) em vez de
   * sobrescrever. É isso que impede, de uma vez:
   *
   * - **repetição de pedido** (`r4795332996`) — o POST repetido carrega o
   *   instante ORIGINAL da manifestação, anterior à revogação que houve no
   *   meio, e portanto não ressuscita consentimento nenhum;
   * - **corrida com revogação** (`r4795333034`) — sob a trava, a revogação já
   *   gravada é vista, e a concessão atrasada não confirma.
   *
   * Repetição EXATA e sem nada depois é idempotente de verdade: devolve o
   * estado atual com `jaAplicado`, sem escrever. A chave natural é a própria
   * razão — titular, finalidade, tipo, instante, procedência e validade —, e
   * por isso não precisa de chave de idempotência guardada à parte.
   */
  async grant(userId: string, eventId: string, raw: unknown) {
    const escopo = await this.scope(userId, eventId);
    const agora = new Date();
    let pedido;
    try { pedido = consentGrantRequest(raw, agora, PROCEDENCIA_DO_OPERADOR); } catch (error) { throw new BadRequestException((error as Error).message); }
    await this.titular(escopo, pedido.personId);
    const chave = { ...escopo, personId: pedido.personId, purpose: pedido.purpose };
    const manifestado = pedido.manifestedAt;
    const saida = await this.prisma.$transaction(async (tx) => {
      await this.travar(tx, chave);
      const equivalente = await tx.eventAuthorCommunicationConsentEvent.findFirst({
        where: { ...chave, kind: 'GRANTED', occurredAt: manifestado, source: pedido.source, expiresAt: pedido.expiresAt },
        select: { id: true },
      });
      const ultima = await this.ultimaAcao(tx, chave);
      if (ultima !== null && ultima.occurredAt.getTime() > manifestado.getTime()) {
        throw new ConflictException('Há ação mais recente registrada para este titular. Nada foi alterado.');
      }
      if (ultima !== null && ultima.occurredAt.getTime() === manifestado.getTime()) {
        const atual = await tx.eventAuthorCommunicationConsent.findUnique({
          where: { organizationId_eventId_personId_purpose: chave },
          select: { grantedAt: true, revokedAt: true, expiresAt: true, source: true },
        });
        // Repetição exata do mesmo comando: devolve o que já vale, sem escrever.
        if (equivalente !== null && atual !== null) return { projecao: atual, jaAplicado: true };
        throw new ConflictException('Há ação registrada neste mesmo instante para este titular. Nada foi alterado.');
      }
      const projecao = await tx.eventAuthorCommunicationConsent.upsert({
        where: { organizationId_eventId_personId_purpose: chave },
        create: {
          ...chave, grantedAt: manifestado, revokedAt: null, expiresAt: pedido.expiresAt,
          source: pedido.source, grantedByUserId: userId,
        },
        // `revokedByUserId: null` junto de `revokedAt: null`: deixar o revogador
        // anterior numa linha que voltou a valer seria registro mentiroso.
        update: {
          grantedAt: manifestado, revokedAt: null, revokedByUserId: null, expiresAt: pedido.expiresAt,
          source: pedido.source, grantedByUserId: userId,
        },
        select: { grantedAt: true, revokedAt: true, expiresAt: true, source: true },
      });
      await tx.eventAuthorCommunicationConsentEvent.create({
        data: {
          ...chave, kind: 'GRANTED', source: pedido.source, occurredAt: manifestado,
          expiresAt: pedido.expiresAt, actorUserId: userId, reason: pedido.reason,
        },
      });
      return { projecao, jaAplicado: false };
    });
    return {
      eventId: escopo.eventId, personId: pedido.personId, purpose: pedido.purpose,
      grantedAt: saida.projecao.grantedAt, revokedAt: saida.projecao.revokedAt,
      expiresAt: saida.projecao.expiresAt, source: saida.projecao.source,
      jaAplicado: saida.jaAplicado,
    };
  }

  async revoke(userId: string, eventId: string, raw: unknown) {
    const escopo = await this.scope(userId, eventId);
    let pedido;
    try { pedido = consentRevokeRequest(raw, PROCEDENCIA_DO_OPERADOR); } catch (error) { throw new BadRequestException((error as Error).message); }
    const chave = { ...escopo, personId: pedido.personId, purpose: pedido.purpose };
    return this.prisma.$transaction(async (tx) => {
      await this.travar(tx, chave);
      const atual = await tx.eventAuthorCommunicationConsent.findUnique({
        where: { organizationId_eventId_personId_purpose: chave },
        select: { revokedAt: true },
      });
      if (!atual) throw new NotFoundException('Não há consentimento registrado para revogar.');
      // REVOGAÇÃO NUNCA É RECUSADA POR ATRASO, e por isso ela não usa a regra
      // de "só o ato mais recente" que vale para a concessão: bloquear uma
      // revogação seria o erro grave nesta direção. Em troca, o instante é
      // forçado a ser monotônico sob a trava, um milissegundo à frente da
      // última ação se o relógio vier atrasado. Assim a razão sempre termina na
      // revogação e a projeção nunca discorda dela.
      const ultima = await this.ultimaAcao(tx, chave);
      const relogio = Date.now();
      const minimo = ultima === null ? relogio : Math.max(relogio, ultima.occurredAt.getTime() + 1);
      const agora = new Date(minimo);
      const efetivadas = await tx.eventAuthorCommunicationConsent.updateMany({
        where: { ...chave, revokedAt: null },
        data: { revokedAt: agora, revokedByUserId: userId },
      });
      await tx.eventAuthorCommunicationConsentEvent.create({
        data: {
          ...chave, kind: 'REVOKED', source: pedido.source, occurredAt: agora,
          actorUserId: userId, reason: pedido.reason,
        },
      });
      return {
        eventId: escopo.eventId, personId: pedido.personId, purpose: pedido.purpose,
        revokedAt: atual.revokedAt ?? agora, jaEstavaRevogado: efetivadas.count === 0,
      };
    });
  }

  /** Estado vigente de cada titular, com a decisão que a política daria agora. */
  async list(userId: string, eventId: string, purposeBruta?: string) {
    const escopo = await this.scope(userId, eventId);
    const purpose = this.finalidade(purposeBruta);
    const agora = new Date();
    const linhas = await this.prisma.eventAuthorCommunicationConsent.findMany({
      where: { ...escopo, purpose },
      select: {
        organizationId: true, eventId: true, personId: true, purpose: true,
        grantedAt: true, revokedAt: true, expiresAt: true, source: true,
        grantedByUserId: true, revokedByUserId: true, updatedAt: true,
      },
      orderBy: [{ personId: 'asc' }],
      take: LIMITE_LISTAGEM + 1,
    });
    if (linhas.length > LIMITE_LISTAGEM) {
      throw new ConflictException('Esta listagem suporta até ' + LIMITE_LISTAGEM + ' consentimentos. Nenhuma lista parcial foi gerada.');
    }
    // NOME, e nunca e-mail. O operador precisa identificar o titular para
    // decidir; a lista de contatos é outra coisa, e a prévia de público já
    // existe com proteção própria. Expor endereço aqui seria ampliar
    // exposição sem necessidade.
    const nomes = new Map<string, string>();
    if (linhas.length > 0) {
      const pessoas = await this.prisma.scientificPerson.findMany({
        where: { ...escopo, id: { in: linhas.map(linha => linha.personId) } },
        select: { id: true, name: true },
      });
      for (const pessoa of pessoas) nomes.set(pessoa.id, pessoa.name);
    }
    // Candidatos: quem TEM autoria neste evento. É de onde a seleção de
    // destinatários parte, então é a mesma população que a tela precisa
    // mostrar — inclusive para expor quem NÃO autorizou, que é a informação
    // que uma lista só de autorizados esconde.
    const autores = await this.prisma.scientificPerson.findMany({
      where: { ...escopo, submissionAuthors: { some: {} } },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: LIMITE_LISTAGEM + 1,
    });
    if (autores.length > LIMITE_LISTAGEM) {
      throw new ConflictException('Este evento tem mais de ' + LIMITE_LISTAGEM + ' autores. Nenhuma lista parcial foi gerada.');
    }
    const consentimentos = linhas.map(linha => {
      const decisao = decideCommunicationConsent(linha, { ...escopo, personId: linha.personId }, purpose, agora);
      return {
        personId: linha.personId, name: nomes.get(linha.personId) ?? null, source: linha.source,
        grantedAt: linha.grantedAt, revokedAt: linha.revokedAt, expiresAt: linha.expiresAt,
        grantedByUserId: linha.grantedByUserId, revokedByUserId: linha.revokedByUserId,
        atualizadoEm: linha.updatedAt,
        permitido: decisao.permitido, motivo: decisao.motivo,
      };
    });
    return {
      eventId: escopo.eventId, purpose, conferidoEm: agora,
      total: consentimentos.length,
      autorizados: consentimentos.filter(c => c.permitido).length,
      consentimentos,
      autores: autores.map(autor => ({ personId: autor.id, name: autor.name })),
    };
  }

  /**
   * Trilha de um titular, e a conferência que ela torna possível.
   *
   * `divergente` compara a decisão reconstruída pela razão com a decisão sobre
   * a linha gravada. Divergir é defeito de quem escreve a projeção — e é por
   * isso que a comparação é oferecida, em vez de confiada.
   */
  async history(userId: string, eventId: string, personId: string, purposeBruta?: string) {
    const escopo = await this.scope(userId, eventId);
    const purpose = this.finalidade(purposeBruta);
    const alvo = { ...escopo, personId };
    // AS DUAS LEITURAS NO MESMO SNAPSHOT, por achado `r4795333079`: em
    // consultas independentes, uma concessao ou revogacao que confirmasse entre
    // elas faria `history()` comparar o historico de antes com o estado de
    // depois e acusar `divergente` com a escrita perfeitamente atomica. Alarme
    // falso de auditoria gasta a confianca que a auditoria existe para dar.
    // `RepeatableRead` e explicito: o isolamento padrao do PostgreSQL e
    // READ COMMITTED, em que cada comando ve um snapshot novo — envolver as
    // duas consultas numa transacao, so, nao resolveria nada.
    const { entradas, gravado } = await this.prisma.$transaction(async (tx) => {
      const lidas = await tx.eventAuthorCommunicationConsentEvent.findMany({
        where: { ...alvo, purpose },
        select: {
          organizationId: true, eventId: true, personId: true, purpose: true,
          kind: true, source: true, occurredAt: true, expiresAt: true,
          actorUserId: true, reason: true, recordedAt: true,
        },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        take: LIMITE_HISTORICO + 1,
      });
      if (lidas.length > LIMITE_HISTORICO) {
        throw new ConflictException('Esta trilha suporta até ' + LIMITE_HISTORICO + ' entradas. Nenhuma lista parcial foi gerada.');
      }
      const projecao = await tx.eventAuthorCommunicationConsent.findUnique({
        where: { organizationId_eventId_personId_purpose: { ...alvo, purpose } },
        select: {
          organizationId: true, eventId: true, personId: true, purpose: true,
          grantedAt: true, revokedAt: true, expiresAt: true, source: true,
        },
      });
      return { entradas: lidas, gravado: projecao };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const agora = new Date();
    const projecao = projectConsentFromLedger(entradas, alvo, purpose);
    const pelaRazao = decideConsentFromLedger(entradas, alvo, purpose, agora);
    const pelaProjecao = decideCommunicationConsent(gravado, alvo, purpose, agora);
    return {
      eventId: escopo.eventId, personId, purpose, conferidoEm: agora,
      entradas: entradas.map(entrada => ({
        kind: entrada.kind, source: entrada.source, occurredAt: entrada.occurredAt,
        expiresAt: entrada.expiresAt, actorUserId: entrada.actorUserId,
        reason: entrada.reason, registradoEm: entrada.recordedAt,
      })),
      reconstruido: {
        grantedAt: projecao.registro?.grantedAt ?? null,
        revokedAt: projecao.registro?.revokedAt ?? null,
        expiresAt: projecao.registro?.expiresAt ?? null,
        source: projecao.registro?.source ?? null,
        ambiguidade: projecao.ambiguidade,
        consideradas: projecao.consideradas,
      },
      gravado: gravado === null ? null : {
        grantedAt: gravado.grantedAt, revokedAt: gravado.revokedAt,
        expiresAt: gravado.expiresAt, source: gravado.source,
      },
      decisao: { pelaRazao, pelaProjecao },
      divergente: pelaRazao.permitido !== pelaProjecao.permitido || pelaRazao.motivo !== pelaProjecao.motivo,
    };
  }
}
