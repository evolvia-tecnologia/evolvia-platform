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

@Injectable()
export class EventAuthorCommunicationConsentService {
  constructor(private readonly prisma: PrismaService, private readonly authorization: AuthorizationService) {}

  private async scope(userId: string, eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, organizationId: true } });
    if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
    await this.authorization.requireRole(userId, event.organizationId, EVENT_EDITOR_ROLES);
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

  /** Concede ou RECONCEDE. Reconcessão é uma entrada nova na razão, não um apagamento. */
  async grant(userId: string, eventId: string, raw: unknown) {
    const escopo = await this.scope(userId, eventId);
    const agora = new Date();
    let pedido;
    try { pedido = consentGrantRequest(raw, agora); } catch (error) { throw new BadRequestException((error as Error).message); }
    await this.titular(escopo, pedido.personId);
    const chave = { ...escopo, personId: pedido.personId, purpose: pedido.purpose };
    const gravado = await this.prisma.$transaction(async (tx) => {
      const projecao = await tx.eventAuthorCommunicationConsent.upsert({
        where: { organizationId_eventId_personId_purpose: chave },
        create: {
          ...chave, grantedAt: agora, revokedAt: null, expiresAt: pedido.expiresAt,
          source: pedido.source, grantedByUserId: userId,
        },
        // `revokedByUserId: null` junto de `revokedAt: null`: deixar o revogador
        // anterior numa linha que voltou a valer seria registro mentiroso.
        update: {
          grantedAt: agora, revokedAt: null, revokedByUserId: null, expiresAt: pedido.expiresAt,
          source: pedido.source, grantedByUserId: userId,
        },
        select: { grantedAt: true, revokedAt: true, expiresAt: true, source: true },
      });
      await tx.eventAuthorCommunicationConsentEvent.create({
        data: {
          ...chave, kind: 'GRANTED', source: pedido.source, occurredAt: agora,
          expiresAt: pedido.expiresAt, actorUserId: userId, reason: pedido.reason,
        },
      });
      return projecao;
    });
    return {
      eventId: escopo.eventId, personId: pedido.personId, purpose: pedido.purpose,
      grantedAt: gravado.grantedAt, revokedAt: gravado.revokedAt,
      expiresAt: gravado.expiresAt, source: gravado.source,
    };
  }

  async revoke(userId: string, eventId: string, raw: unknown) {
    const escopo = await this.scope(userId, eventId);
    let pedido;
    try { pedido = consentRevokeRequest(raw); } catch (error) { throw new BadRequestException((error as Error).message); }
    const chave = { ...escopo, personId: pedido.personId, purpose: pedido.purpose };
    const agora = new Date();
    return this.prisma.$transaction(async (tx) => {
      const atual = await tx.eventAuthorCommunicationConsent.findUnique({
        where: { organizationId_eventId_personId_purpose: chave },
        select: { revokedAt: true },
      });
      if (!atual) throw new NotFoundException('Não há consentimento registrado para revogar.');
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
    const consentimentos = linhas.map(linha => {
      const decisao = decideCommunicationConsent(linha, { ...escopo, personId: linha.personId }, purpose, agora);
      return {
        personId: linha.personId, source: linha.source,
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
    const entradas = await this.prisma.eventAuthorCommunicationConsentEvent.findMany({
      where: { ...alvo, purpose },
      select: {
        organizationId: true, eventId: true, personId: true, purpose: true,
        kind: true, source: true, occurredAt: true, expiresAt: true,
        actorUserId: true, reason: true, recordedAt: true,
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      take: LIMITE_HISTORICO + 1,
    });
    if (entradas.length > LIMITE_HISTORICO) {
      throw new ConflictException('Esta trilha suporta até ' + LIMITE_HISTORICO + ' entradas. Nenhuma lista parcial foi gerada.');
    }
    const gravado = await this.prisma.eventAuthorCommunicationConsent.findUnique({
      where: { organizationId_eventId_personId_purpose: { ...alvo, purpose } },
      select: {
        organizationId: true, eventId: true, personId: true, purpose: true,
        grantedAt: true, revokedAt: true, expiresAt: true, source: true,
      },
    });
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
