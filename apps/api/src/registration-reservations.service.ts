import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CapabilityStatus, EventStatus, Prisma, RegistrationBenefitKind, RegistrationMode, RegistrationReservationStatus, RegistrationTermsDocumentState, RegistrationWaitlistStatus } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { IntegrationFoundationService } from './integration-foundation.service';
import type { ConfirmedRegistrationNotice } from './integration-foundation.policy';
import { PrismaService } from './prisma.service';
import { podeOperar } from './platform-moderation-enforcement';
import { RegistrationRefundService } from './registration-refund.service';
import { RegistrationTermsDocumentStorage } from './registration-terms-document.storage';
import { RegistrationCategoryValidationError, publicRegistrationFields, validateCategoryAnswers } from './registration-category-fields';
import { AsaasCheckoutGateway } from './asaas-checkout.gateway';
import { PaidEventCommissionError, negotiatedCommissionPercent, normalizeFeeBearer } from './paid-event-commission.policy';
import { deskCanConfirmFreeRegistration } from './event-desk-policy';
import {
  PublicRegistrationInput,
  RegistrationReservationPolicyError,
  calculateRegistrationPrice,
  isPublicTicketOffer,
  normalizeIdempotencyKey,
  normalizePublicRegistration,
  publicOfferCategories,
} from './registration-reservations-policy';
import { combinedFreeSeats, freeSeats, waitlistAcceptsEntries } from './registration-waitlist-policy';
import { DEFAULT_HOLD_MINUTES, REGISTRATION_HOLD_CAPABILITY, readHoldMinutes } from './registration-hold.policy';
import {
  LOT_DISPLAY_CAPABILITY,
  earliestLotClose,
  lotDisplayName,
  readLotDisplayMode,
  selectDisplayedLots,
} from './registration-lot-display.policy';
import { PublicRegistrationOrderInput, normalizeRegistrationOrder, prepareRegistrationOrderReservation, previewRegistrationOrder } from './registration-order-policy';

/**
 * Os dois campos são metadados de consentimento financeiro do pedido pago,
 * não campos configuráveis da ficha de inscrição. A validação do formulário
 * recebe somente as respostas de cadastro; o snapshot completo é persistido
 * na reserva para a transação de aceite do G2.11.
 */
export function validateGroupedRefundConsent(
  answers: Record<string, unknown>,
  paid: boolean,
): Record<string, unknown> {
  const { refund_policy_acceptance: accepted, refund_policy_version: version, ...formAnswers } = answers;
  if (paid && (accepted !== true || typeof version !== 'number'
    || !Number.isSafeInteger(version) || version < 1)) {
    throw new BadRequestException('Cada participante deve aceitar a versão publicada da política de reembolso.');
  }
  if (!paid && (accepted !== undefined || version !== undefined)) {
    throw new BadRequestException('A política de reembolso não se aplica a inscrições gratuitas.');
  }
  return formAnswers;
}

const ACTIVE_STATUSES = [
  RegistrationReservationStatus.PENDING_PAYMENT,
  RegistrationReservationStatus.CONFIRMED,
];

export function activeWaitlistOfferWhere(eventId: string, now: Date) {
  return {
    eventId,
    status: RegistrationWaitlistStatus.OFFERED,
    offerExpiresAt: { gt: now },
  } satisfies Prisma.EventRegistrationWaitlistEntryWhereInput;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function canonicalPayload(input: PublicRegistrationInput): string {
  return JSON.stringify({
    categoryId: input.categoryId,
    lotId: input.lotId,
    benefitCode: input.benefitCode ?? null,
    answers: Object.fromEntries(Object.entries(input.answers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    billing: input.billing ? {
      payer: { kind: input.billing.payer.kind, name: input.billing.payer.name, document: input.billing.payer.document, email: input.billing.payer.email },
      recipient: { kind: input.billing.recipient.kind, name: input.billing.recipient.name, document: input.billing.recipient.document, email: input.billing.recipient.email },
    } : null,
  });
}

@Injectable()
export class RegistrationReservationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly asaas: AsaasCheckoutGateway,
    private readonly webhooks: IntegrationFoundationService,
    private readonly refunds: RegistrationRefundService,
    private readonly termsStorage: RegistrationTermsDocumentStorage,
  ) {}

  /**
   * A moderação da plataforma barra uma operação NOVA neste evento?
   *
   * Lido DENTRO da transação, logo após a conferência de status e antes de
   * qualquer leitura de catálogo ou escrita. Fora da transação haveria janela
   * entre perguntar e reservar, e uma suspensão aplicada nesse intervalo
   * deixaria passar exatamente a inscrição que ela existe para impedir.
   *
   * A recusa reusa a MESMA frase de evento indisponível, de propósito: a
   * apresentação pública nunca conta que há moderação em curso, nem a
   * classificação, o motivo ou a referência do caso. Antes da apuração,
   * acusação pública é risco jurídico; depois dela, continua não sendo assunto
   * de quem está se inscrevendo.
   *
   * Só a inscrição NOVA é barrada. Reserva existente, leitura, histórico e
   * reembolso seguem seus próprios caminhos e não passam por aqui — suspender
   * um evento não pode apagar a compra de quem já pagou.
   *
   * Ausência de linha é ATIVO, e essa decisão vive num lugar só, em
   * `platform-moderation-enforcement`. Repeti-la aqui criaria a segunda
   * definição que um dia diverge da primeira.
   */
  private async exigirSemBloqueioDeModeracao(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
    const moderacao = await tx.platformEventModeration.findUnique({
      where: { eventId },
      select: { state: true },
    });
    if (!podeOperar(moderacao, 'nova_inscricao').permitido) {
      throw new NotFoundException('Inscrições indisponíveis para este evento.');
    }
  }

  private async resolveFormSchema(
    client: Prisma.TransactionClient | PrismaService,
    event: {
      id: string;
      organizationId: string | null;
      registrationForm: { id: string; fields: Prisma.JsonValue; publishedVersion: number } | null;
    },
  ): Promise<{ schema: Prisma.JsonValue | undefined; formVersion: number | null }> {
    if (!event.organizationId) throw new NotFoundException('Inscrições indisponíveis para este evento.');
    const form = event.registrationForm;
    let schema: Prisma.JsonValue | undefined = form?.fields;
    let formVersion: number | null = null;
    if (form?.publishedVersion) {
      const version = await client.eventRegistrationFormVersion.findFirst({
        where: { formId: form.id, version: form.publishedVersion, eventId: event.id, organizationId: event.organizationId },
        select: { schema: true, version: true },
      });
      if (!version) throw new ConflictException('A ficha publicada está indisponível.');
      schema = version.schema;
      formVersion = version.version;
    } else if (Array.isArray(schema)) {
      schema = schema.filter((field) => {
        if (!field || typeof field !== 'object' || Array.isArray(field)) return true;
        const scopes = (field as Record<string, unknown>).appliesToCategoryIds;
        return !Array.isArray(scopes) || scopes.length === 0;
      });
    }
    return { schema, formVersion };
  }

  private async publicTerms(organizationId: string, eventId: string, slug: string) {
    const document = await this.prisma.eventRegistrationTermsDocument.findFirst({
      where: { organizationId, eventId, state: RegistrationTermsDocumentState.ACTIVE },
      select: { fileName: true, version: true, storageKey: true },
    });
    if (!document || !(await this.termsStorage.exists(document.storageKey))) return null;
    return {
      fileName: document.fileName,
      version: document.version,
      url: `/api/public/events/${encodeURIComponent(slug)}/registration/terms`,
    };
  }

  private async requireReadableTerms<T extends { storageKey: string }>(
    terms: T | null,
    missingMessage: string,
  ): Promise<T> {
    if (!terms) throw new BadRequestException(missingMessage);
    if (!(await this.termsStorage.exists(terms.storageKey))) {
      throw new BadRequestException('O PDF dos termos de inscrição não está disponível para consulta. A organização precisa restaurar o arquivo antes de aceitar inscrições.');
    }
    return terms;
  }

  private async platformCommission(eventId: string) {
    const responsibility = await this.prisma.eventFinancialResponsibility.findUnique({
      where: { eventId },
      select: { feeBearer: true },
    });
    let percent: number | null = null;
    try {
      percent = negotiatedCommissionPercent();
    } catch (error) {
      if (!(error instanceof PaidEventCommissionError)) throw error;
    }
    return {
      percent,
      bearer: normalizeFeeBearer(responsibility?.feeBearer),
      certificateCents: 0 as const,
      submissionCents: 0 as const,
    };
  }

  async getOptions(slug: string) {
    const now = new Date();
    const event = await this.prisma.event.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      select: {
        id: true,
        organizationId: true,
        name: true,
        slug: true,
        status: true,
        profileCode: true,
        eventType: true,
        registrationMode: true,
        timeZone: true,
        registrationForm: { select: { id: true, fields: true, publishedVersion: true } },
        registrationCatalog: {
          select: {
            categories: {
              where: { active: true },
              orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
              select: {
                id: true,
                name: true,
                description: true,
                capacity: true,
                proofRequirement: true,
                lots: {
                  where: { active: true, endsAt: { gt: now } },
                  orderBy: [{ sortOrder: 'asc' }, { startsAt: 'asc' }, { id: 'asc' }],
                  select: {
                    id: true, name: true, priceCents: true, quantity: true, startsAt: true, endsAt: true,
                    waitlistEnabled: true, waitlistClosesAt: true, waitlistOfferMinutes: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!event?.organizationId || event.status !== EventStatus.PUBLISHED) {
      throw new NotFoundException('Inscrições indisponíveis para este evento.');
    }

    // Defesa de leitura: evento convertido de pago para gratuito conserva, no banco,
    // lotes com o preço anterior. A oferta pública não pode anunciar valor que o
    // evento não cobra — era por isso que a página do evento dizia "Gratuita" e a de
    // inscrição dizia R$ 450,00 para o mesmo lote.
    if (event.registrationMode === RegistrationMode.FREE) {
      for (const category of event.registrationCatalog?.categories ?? []) {
        for (const lot of category.lots) lot.priceCents = 0;
      }
    }

    const activeReservation = {
      eventId: event.id,
      status: { in: ACTIVE_STATUSES },
      OR: [{ status: RegistrationReservationStatus.CONFIRMED }, { expiresAt: { gt: now } }],
    } satisfies Prisma.EventRegistrationReservationWhereInput;
    const activeOffer = activeWaitlistOfferWhere(event.id, now);
    const [reservations, categoryReservations, offers, categoryOffers, waiting] = await Promise.all([
      this.prisma.eventRegistrationReservation.groupBy({ by: ['lotId'], where: activeReservation, _count: { _all: true } }),
      this.prisma.eventRegistrationReservation.groupBy({ by: ['categoryId'], where: activeReservation, _count: { _all: true } }),
      this.prisma.eventRegistrationWaitlistEntry.groupBy({ by: ['lotId'], where: activeOffer, _count: { _all: true } }),
      this.prisma.eventRegistrationWaitlistEntry.groupBy({ by: ['categoryId'], where: activeOffer, _count: { _all: true } }),
      this.prisma.eventRegistrationWaitlistEntry.groupBy({
        by: ['lotId'], where: { eventId: event.id, status: RegistrationWaitlistStatus.WAITING }, _count: { _all: true },
      }),
    ]);
    const reservedByLot = new Map(reservations.map((item) => [item.lotId, item._count._all]));
    const reservedByCategory = new Map(categoryReservations.map((item) => [item.categoryId, item._count._all]));
    const offeredByLot = new Map(offers.map((item) => [item.lotId, item._count._all]));
    const offeredByCategory = new Map(categoryOffers.map((item) => [item.categoryId, item._count._all]));
    const waitingByLot = new Map(waiting.map((item) => [item.lotId, item._count._all]));
    const mode = await this.lotDisplayMode(this.prisma, event.id);
    const waitlist: Array<{
      categoryId: string; categoryName: string; lotId: string; lotName: string; priceCents: number;
      endsAt: string; closesAt: string | null; offerMinutes: number | null;
    }> = [];
    const schedule: Array<{
      categoryName: string; lotName: string; priceCents: number; remaining: number | null;
      startsAt: string; endsAt: string; state: 'OPEN' | 'UPCOMING';
    }> = [];
    const shownOpenLots: Array<{ endsAt: Date }> = [];
    const categories = (event.registrationCatalog?.categories ?? []).map((category) => {
      const categoryFree = freeSeats(category.capacity, reservedByCategory.get(category.id) ?? 0, offeredByCategory.get(category.id) ?? 0);
      const display = selectDisplayedLots(mode, category.lots, now);
      const shownOpen = display.open;
      const upcoming = display.upcoming;
      const remainingOf = (lot: { id: string; quantity: number | null }) => freeSeats(
        lot.quantity,
        reservedByLot.get(lot.id) ?? 0,
        offeredByLot.get(lot.id) ?? 0,
      );
      for (const lot of shownOpen) {
        shownOpenLots.push(lot);
        schedule.push({
          categoryName: lotDisplayName(category.name, 'Categoria'),
          lotName: lotDisplayName(lot.name),
          priceCents: lot.priceCents,
          remaining: remainingOf(lot),
          startsAt: lot.startsAt.toISOString(),
          endsAt: lot.endsAt.toISOString(),
          state: 'OPEN',
        });
      }
      for (const lot of upcoming) {
        schedule.push({
          categoryName: lotDisplayName(category.name, 'Categoria'),
          lotName: lotDisplayName(lot.name),
          priceCents: lot.priceCents,
          remaining: remainingOf(lot),
          startsAt: lot.startsAt.toISOString(),
          endsAt: lot.endsAt.toISOString(),
          state: 'UPCOMING',
        });
      }
      const lots = shownOpen.flatMap((lot) => {
        const lotFree = remainingOf(lot);
        const { waitlistEnabled, waitlistClosesAt, waitlistOfferMinutes, startsAt: _startsAt, ...publicLot } = lot;
        if (waitlistEnabled && (combinedFreeSeats(lotFree, categoryFree) === 0 || (waitingByLot.get(lot.id) ?? 0) > 0)) {
          if (waitlistAcceptsEntries(lot, now)) {
            waitlist.push({
              categoryId: category.id, categoryName: category.name, lotId: lot.id, lotName: lot.name,
              priceCents: lot.priceCents, endsAt: lot.endsAt.toISOString(),
              closesAt: waitlistClosesAt?.toISOString() ?? null, offerMinutes: waitlistOfferMinutes,
            });
          }
          return [];
        }
        // A capacidade da categoria é compartilhada por todos os seus lotes.
        // Não anunciar como disponível um lote com vagas próprias, mas categoria esgotada.
        // A oferta de fila acima continua acessível quando habilitada.
        if (categoryFree === 0 || lotFree === 0) return [];
        return [{ ...publicLot, endsAt: lot.endsAt.toISOString(), remaining: combinedFreeSeats(lotFree, categoryFree) }];
      });
      // A categoria pode ter limite próprio além da capacidade de cada lote.
      // Expor apenas o número agregado de vagas, sem participantes ou reservas.
      return { ...category, remaining: categoryFree, lots };
    });
    const available = categories.filter((category) => category.lots.length > 0);
    const publicCategories = publicOfferCategories(available, {
      registrationMode: event.registrationMode,
      profileCode: event.profileCode,
      eventType: event.eventType,
    });
    if (publicCategories.length === 0 && waitlist.length === 0) throw new NotFoundException('Não há lotes disponíveis para inscrição.');

    const { schema, formVersion } = await this.resolveFormSchema(this.prisma, event);

    return {
      event: {
        name: event.name,
        slug: event.slug,
        profileCode: event.profileCode,
        eventType: event.eventType,
        registrationMode: event.registrationMode,
        timeZone: event.timeZone,
      },
      categories: publicCategories,
      waitlist,
      fields: publicRegistrationFields(schema),
      formVersion,
      terms: await this.publicTerms(event.organizationId, event.id, event.slug),
      currency: 'BRL',
      benefitCodeAccepted: true,
      paymentEnabled: this.asaas.isConfigured(),
      reservationMinutes: await this.holdMinutes(this.prisma, event.id),
      platformCommission: await this.platformCommission(event.id),
      mode,
      closesAt: earliestLotClose(shownOpenLots),
      schedule,
    };
  }

  // Leitura pública e sem efeitos externos: não reserva vagas, não gera cobrança
  // e não promete preço final antes de aprovar eventuais comprovações e descontos.
  async previewOrder(slug: string, rawInput: PublicRegistrationOrderInput) {
    let order: ReturnType<typeof normalizeRegistrationOrder>;
    try {
      order = normalizeRegistrationOrder(rawInput);
    } catch (error) {
      if (error instanceof RegistrationReservationPolicyError) throw new BadRequestException(error.message);
      throw error;
    }

    const options = await this.getOptions(slug);
    // A reserva paga exige cobrança antes de qualquer escrita; a prévia deve
    // informar essa exigência igualmente, sem anunciar um checkout impossível.
    if (options.event.registrationMode === RegistrationMode.PAID && !order.billing) {
      throw new BadRequestException('Dados de cobrança são obrigatórios para a compra.');
    }
    if (!options.terms) {
      throw new BadRequestException('Os termos e a Política de Privacidade precisam estar publicados.');
    }
    try {
      for (const entry of order.entries) {
        const categoryFields = options.fields.filter((field) =>
          !field.appliesToCategoryIds?.length || field.appliesToCategoryIds.includes(entry.categoryId));
        // Erros de validação da ficha são 400; falhas internas não devem
        // ser convertidas em mensagens públicas com detalhes do servidor.
        try {
          validateCategoryAnswers(validateGroupedRefundConsent(entry.answers, options.event.registrationMode === RegistrationMode.PAID), categoryFields, entry.categoryId);
        } catch (error) {
          if (error instanceof RegistrationCategoryValidationError) throw new BadRequestException(error.message);
          throw error;
        }
      }
      const preview = previewRegistrationOrder(order, options);
      // Um evento PAID não pode criar uma compra agrupada sem valor cobravel:
      // não há checkout válido para confirmar essas reservas posteriormente.
      if (options.event.registrationMode === RegistrationMode.PAID && preview.subtotalCents <= 0) {
        throw new BadRequestException('A compra paga precisa ter valor maior que zero.');
      }
      return {
        ...preview, currency: 'BRL' as const,
        // Identidade, respostas, CPF, e-mail e dados do pagador nunca retornam.
        expiresAt: null,
        requiresProof: order.entries.some((entry) =>
          options.categories.find((cat) => cat.id === entry.categoryId)?.proofRequirement === 'REQUIRED_BEFORE_PAYMENT'),
      };
    } catch (error) {
      if (error instanceof RegistrationReservationPolicyError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }


  /**
   * Reserva transacional de 2–10 identidades. Ainda não é rota pública:
   * o checkout agrupado e a confirmação idempotente do webhook precisam ser
   * conectados antes de expor esta operação aos participantes.
   */
  async reserveOrder(slug: string, rawInput: PublicRegistrationOrderInput, rawIdempotencyKey?: string) {
    let order: ReturnType<typeof normalizeRegistrationOrder>;
    let plan: ReturnType<typeof prepareRegistrationOrderReservation>;
    try {
      order = normalizeRegistrationOrder(rawInput);
      plan = prepareRegistrationOrderReservation(order, rawIdempotencyKey);
    } catch (error) {
      if (error instanceof RegistrationReservationPolicyError) throw new BadRequestException(error.message);
      throw error;
    }
    if (order.entries.some((entry) => Boolean(entry.benefitCode))) {
      throw new BadRequestException('Descontos exigem validação individual antes da compra múltipla.');
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const event = await tx.event.findUnique({
            where: { slug: slug.trim().toLowerCase() },
            select: {
              id: true, organizationId: true, status: true, registrationMode: true,
              capabilities: {
                where: { code: REGISTRATION_HOLD_CAPABILITY },
                select: { status: true, config: true },
              },
              registrationForm: { select: { id: true, fields: true, publishedVersion: true } },
            },
          });
          if (!event?.organizationId || event.status !== EventStatus.PUBLISHED) {
            throw new NotFoundException('Inscrições indisponíveis para este evento.');
          }
          await this.exigirSemBloqueioDeModeracao(tx, event.id);
          // Checkout agrupado não recebe cobrança no POST posterior: recusar
          // reservas pagas sem pagador/destinatário antes de qualquer escrita.
          if (event.registrationMode === RegistrationMode.PAID && !order.billing) {
            throw new BadRequestException('Dados de cobrança são obrigatórios para a compra.');
          }
          const existing = await tx.eventRegistrationOrder.findUnique({
            where: { eventId_idempotencyKeyHash: { eventId: event.id, idempotencyKeyHash: plan.idempotencyKeyHash } },
            include: { entries: { orderBy: { position: 'asc' }, select: { position: true, categoryId: true, lotId: true, reservation: { select: { protocol: true, status: true } } } } },
          });
          if (existing) {
            if (existing.payloadHash !== plan.payloadHash) {
              throw new ConflictException('A chave de idempotência já foi utilizada para outra compra.');
            }
            return {
              orderId: existing.id, status: existing.status, entryCount: existing.entries.length,
              subtotalCents: existing.subtotalCents, expiresAt: existing.expiresAt?.toISOString() ?? null,
              entries: existing.entries.map((entry) => ({
                position: entry.position, categoryId: entry.categoryId, lotId: entry.lotId,
                protocol: entry.reservation?.protocol ?? null, status: entry.reservation?.status ?? null,
              })),
            };
          }

          if (event.registrationMode === RegistrationMode.INVITATION) {
            throw new BadRequestException('Compras por convite exigem validação individual.');
          }
          const { schema, formVersion } = await this.resolveFormSchema(tx, event);
          const terms = await this.requireReadableTerms(await tx.eventRegistrationTermsDocument.findFirst({
            where: { eventId: event.id, organizationId: event.organizationId, state: RegistrationTermsDocumentState.ACTIVE },
            select: { id: true, version: true, checksumSha256: true, storageKey: true },
          }), 'Os termos e a Política de Privacidade precisam estar publicados.');
          for (const entry of order.entries) {
            try {
              validateCategoryAnswers(validateGroupedRefundConsent(entry.answers, event.registrationMode === RegistrationMode.PAID), publicRegistrationFields(schema, entry.categoryId), entry.categoryId);
            } catch (error) {
              if (error instanceof RegistrationCategoryValidationError) throw new BadRequestException(error.message);
              throw error;
            }
          }

          if (event.registrationMode === RegistrationMode.PAID) {
            // A versão enviada no formulário não é fonte de verdade. A política
            // canônica precisa estar publicada antes de reservar qualquer vaga.
            // O checkout agrupado só será liberado após a integração com G2.11.
            const tables = await tx.$queryRaw<Array<{ ready: boolean }>>`
              SELECT (to_regclass('"EventRefundPolicy"') IS NOT NULL
                AND to_regclass('"EventRefundPolicyVersion"') IS NOT NULL) AS "ready"
            `;
            if (!tables[0]?.ready) {
              throw new ConflictException('Política de reembolso ainda não integrada. Não é possível reservar esta compra paga.');
            }
            const policies = await tx.$queryRaw<Array<{ version: number }>>`
              SELECT p."version"
              FROM "EventRefundPolicy" p
              JOIN "EventRefundPolicyVersion" v
                ON v."eventId" = p."eventId"
               AND v."organizationId" = p."organizationId"
               AND v."version" = p."version"
              WHERE p."eventId" = ${event.id}
                AND p."organizationId" = ${event.organizationId}
              LIMIT 1
            `;
            const publishedVersion = policies[0]?.version;
            if (!Number.isSafeInteger(publishedVersion) || !publishedVersion
              || order.entries.some((entry) => entry.answers.refund_policy_version !== publishedVersion)) {
              throw new ConflictException('A política de reembolso exibida mudou ou não foi publicada. Recarregue a compra.');
            }
          }

          await this.expireStaleReservations(tx, event.id, event.organizationId);
          const now = new Date();
          const activeWhere = {
            eventId: event.id, organizationId: event.organizationId,
            status: { in: ACTIVE_STATUSES },
            OR: [{ status: RegistrationReservationStatus.CONFIRMED }, { expiresAt: { gt: now } }],
          } satisfies Prisma.EventRegistrationReservationWhereInput;
          const offersWhere = {
            ...activeWaitlistOfferWhere(event.id, now), organizationId: event.organizationId,
          } satisfies Prisma.EventRegistrationWaitlistEntryWhereInput;

          // Consultas em lote evitam N+1 dentro da transação Serializable.
          // Todas as leituras mantêm escopo de evento e organização.
          const categoryIds = plan.categoryDemand.map((demand) => demand.categoryId);
          const categories = await tx.eventRegistrationCategory.findMany({
            where: { id: { in: categoryIds }, eventId: event.id, organizationId: event.organizationId, active: true },
            select: { id: true, capacity: true, proofRequirement: true },
          });
          const categoryMap = new Map(categories.map((category) => [category.id, category]));
          const [categoryReservations, categoryOffers] = await Promise.all([
            tx.eventRegistrationReservation.groupBy({
              by: ['categoryId'], where: { ...activeWhere, categoryId: { in: categoryIds } }, _count: { _all: true },
            }),
            tx.eventRegistrationWaitlistEntry.groupBy({
              by: ['categoryId'], where: { ...offersWhere, categoryId: { in: categoryIds } }, _count: { _all: true },
            }),
          ]);
          const reservedByCategory = new Map(categoryReservations.map((item) => [item.categoryId, item._count._all]));
          const offeredByCategory = new Map(categoryOffers.map((item) => [item.categoryId, item._count._all]));
          for (const demand of plan.categoryDemand) {
            const category = categoryMap.get(demand.categoryId);
            if (!category) throw new BadRequestException('Categoria indisponível para a compra.');
            if (category.proofRequirement === 'REQUIRED_BEFORE_PAYMENT') {
              throw new BadRequestException('Esta categoria exige aprovação de comprovante antes do pagamento.');
            }
            if (category.capacity !== null) {
              const occupied = (reservedByCategory.get(demand.categoryId) ?? 0) +
                (offeredByCategory.get(demand.categoryId) ?? 0);
              if (occupied + demand.quantity > category.capacity) {
                throw new ConflictException('Não existem vagas suficientes na categoria para todas as entradas.');
              }
            }
          }

          const lotIds = plan.lotDemand.map((demand) => demand.lotId);
          const lots = await tx.eventRegistrationLot.findMany({
            where: {
              id: { in: lotIds }, eventId: event.id, organizationId: event.organizationId,
              active: true, startsAt: { lte: now }, endsAt: { gt: now },
            },
            select: { id: true, categoryId: true, priceCents: true, quantity: true, waitlistEnabled: true },
          });
          const lotMap = new Map(lots.map((lot) => [lot.id, lot]));
          const [lotReservations, lotOffers, waiting] = await Promise.all([
            tx.eventRegistrationReservation.groupBy({
              by: ['lotId'], where: { ...activeWhere, lotId: { in: lotIds } }, _count: { _all: true },
            }),
            tx.eventRegistrationWaitlistEntry.groupBy({
              by: ['lotId'], where: { ...offersWhere, lotId: { in: lotIds } }, _count: { _all: true },
            }),
            tx.eventRegistrationWaitlistEntry.groupBy({
              by: ['lotId'],
              where: {
                eventId: event.id, organizationId: event.organizationId,
                lotId: { in: lotIds }, status: RegistrationWaitlistStatus.WAITING,
              },
              _count: { _all: true },
            }),
          ]);
          const reservedByLot = new Map(lotReservations.map((item) => [item.lotId, item._count._all]));
          const offeredByLot = new Map(lotOffers.map((item) => [item.lotId, item._count._all]));
          const waitingByLot = new Map(waiting.map((item) => [item.lotId, item._count._all]));
          const lotPrices = new Map<string, number>();
          for (const demand of plan.lotDemand) {
            const lot = lotMap.get(demand.lotId);
            if (!lot || lot.categoryId !== demand.categoryId ||
                !Number.isSafeInteger(lot.priceCents) || lot.priceCents < 0) {
              throw new BadRequestException('Lote indisponível para a compra.');
            }
            if (lot.waitlistEnabled && (waitingByLot.get(demand.lotId) ?? 0) > 0) {
              throw new ConflictException('Este lote possui fila de espera ativa.');
            }
            if (lot.quantity !== null) {
              const occupied = (reservedByLot.get(demand.lotId) ?? 0) +
                (offeredByLot.get(demand.lotId) ?? 0);
              if (occupied + demand.quantity > lot.quantity) {
                throw new ConflictException('Não existem vagas suficientes no lote para todas as entradas.');
              }
            }
            lotPrices.set(demand.lotId, event.registrationMode === RegistrationMode.FREE ? 0 : lot.priceCents);
          }

          const paid = event.registrationMode === RegistrationMode.PAID;
          const hold = event.capabilities?.[0];
          const expiresAt = paid ? new Date(now.getTime() + readHoldMinutes(hold?.status ?? null, hold?.config) * 60_000) : null;
          const subtotalCents = order.entries.reduce((total, entry) => total + (lotPrices.get(entry.lotId) ?? 0), 0);
          if (!Number.isSafeInteger(subtotalCents)) throw new BadRequestException('Total da compra fora do limite permitido.');
          // Antes da primeira escrita: não prender estoque em PENDING_PAYMENT
          // quando nenhum pagamento poderá ser criado para este pedido PAID.
          if (paid && subtotalCents <= 0) {
            throw new BadRequestException('A compra paga precisa ter valor maior que zero.');
          }
          const status = paid ? RegistrationReservationStatus.PENDING_PAYMENT : RegistrationReservationStatus.CONFIRMED;
          const savedOrder = await tx.eventRegistrationOrder.create({
            data: {
              organizationId: event.organizationId, eventId: event.id,
              idempotencyKeyHash: plan.idempotencyKeyHash, payloadHash: plan.payloadHash,
              status, subtotalCents, expiresAt,
              ...(paid && order.billing ? { billingSnapshot: order.billing as Prisma.InputJsonObject } : {}),
            },
          });

          const responseEntries: Array<{
            position: number; categoryId: string; lotId: string; protocol: string; status: RegistrationReservationStatus;
          }> = [];
          for (const [position, entry] of order.entries.entries()) {
            const priceCents = lotPrices.get(entry.lotId)!;
            const reservation = await tx.eventRegistrationReservation.create({
              data: {
                organizationId: event.organizationId, eventId: event.id,
                categoryId: entry.categoryId, lotId: entry.lotId,
                protocol: `EVO-${randomBytes(8).toString('hex').toUpperCase()}`,
                idempotencyKeyHash: sha256(`${plan.idempotencyKeyHash}:${position}`),
                payloadHash: sha256(canonicalPayload({ ...entry, billing: order.billing })),
                identityHash: plan.entries[position].identityHash,
                emailHash: plan.entries[position].emailHash,
                registrationData: entry.answers as Prisma.InputJsonObject,
                registrationFormVersion: formVersion,
                termsDocumentId: terms.id, termsDocumentVersion: terms.version,
                // LGPD: dados do pagador pertencem ao pedido, não a cada participante.
                // O checkout agrupado lê EventRegistrationOrder.billingSnapshot.
                basePriceCents: priceCents, discountPercent: 0, finalPriceCents: priceCents,
                status, expiresAt, confirmedAt: paid ? null : now,
              },
            });
            await tx.eventRegistrationOrderEntry.create({
              data: {
                organizationId: event.organizationId, eventId: event.id, orderId: savedOrder.id,
                position, categoryId: entry.categoryId, lotId: entry.lotId,
                reservationId: reservation.id,
                identityHash: plan.entries[position].identityHash, emailHash: plan.entries[position].emailHash,
                basePriceCents: priceCents, finalPriceCents: priceCents,
              },
            });
            responseEntries.push({
              position, categoryId: entry.categoryId, lotId: entry.lotId,
              protocol: reservation.protocol, status: reservation.status,
            });
          }
          if (paid) {
            await this.refunds.recordOrderAcceptances(tx, {
              orderId: savedOrder.id, eventId: event.id, organizationId: event.organizationId,
            }, now);
          }
          await tx.auditLog.create({
            data: {
              organizationId: event.organizationId, eventId: event.id,
              action: 'registration.order_reserved',
              entityType: 'EventRegistrationOrder', entityId: savedOrder.id,
              metadata: {
                entryCount: order.entries.length, subtotalCents, status,
                termsDocumentVersion: terms.version, termsChecksumSha256: terms.checksumSha256,
              } as Prisma.InputJsonObject,
            },
          });
          return {
            orderId: savedOrder.id, status, entryCount: responseEntries.length,
            subtotalCents, expiresAt: expiresAt?.toISOString() ?? null, entries: responseEntries,
          };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        // Prisma reports Serializable conflicts from raw row locks as P2010 with the PostgreSQL SQLSTATE.
        if (error instanceof Prisma.PrismaClientKnownRequestError &&
            (error.code === 'P2034' || (error.code === 'P2010' && error.meta?.code === '40001'))) continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          // Two identical requests may both pass the initial lookup. The unique
          // constraint selects the winner; replay it instead of reporting a
          // false conflict. Never fall back to an order from another tenant.
          const event = await this.prisma.event.findUnique({
            where: { slug: slug.trim().toLowerCase() },
            select: { id: true, organizationId: true, status: true },
          });
          if (event?.organizationId && event.status === EventStatus.PUBLISHED) {
            const winner = await this.prisma.eventRegistrationOrder.findFirst({
              where: {
                eventId: event.id, organizationId: event.organizationId,
                idempotencyKeyHash: plan.idempotencyKeyHash,
              },
              include: {
                entries: {
                  orderBy: { position: 'asc' },
                  select: {
                    position: true, categoryId: true, lotId: true,
                    reservation: { select: { protocol: true, status: true } },
                  },
                },
              },
            });
            if (winner) {
              if (winner.payloadHash !== plan.payloadHash) {
                throw new ConflictException('A chave de idempotência já foi utilizada para outra compra.');
              }
              return {
                orderId: winner.id, status: winner.status,
                entryCount: winner.entries.length, subtotalCents: winner.subtotalCents,
                expiresAt: winner.expiresAt?.toISOString() ?? null,
                entries: winner.entries.map((entry) => ({
                  position: entry.position, categoryId: entry.categoryId, lotId: entry.lotId,
                  protocol: entry.reservation?.protocol ?? null,
                  status: entry.reservation?.status ?? null,
                })),
              };
            }
          }
          throw new ConflictException('Uma identidade já possui inscrição ou a compra foi repetida.');
        }
        throw error;
      }
    }
    throw new ConflictException('Não foi possível reservar todas as entradas. Tente novamente.');
  }

  async getWaitlistOfferOptions(slug: string, userId: string, lotId: string) {
    const now = new Date();
    const event = await this.prisma.event.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      select: {
        id: true, organizationId: true, name: true, slug: true, status: true, registrationMode: true, timeZone: true,
        registrationForm: { select: { id: true, fields: true, publishedVersion: true } },
      },
    });
    if (!event?.organizationId || event.status !== EventStatus.PUBLISHED) {
      throw new NotFoundException('Inscrições indisponíveis para este evento.');
    }
    const offer = await this.prisma.eventRegistrationWaitlistEntry.findFirst({
      where: { ...activeWaitlistOfferWhere(event.id, now), organizationId: event.organizationId, lotId, userId },
      select: {
        offerExpiresAt: true,
        category: { select: { id: true, name: true, description: true, capacity: true, proofRequirement: true, active: true } },
        lot: { select: { id: true, name: true, priceCents: true, quantity: true, endsAt: true, startsAt: true, active: true } },
      },
    });
    if (!offer || !offer.category.active || !offer.lot.active || offer.lot.startsAt > now || offer.lot.endsAt <= now) {
      throw new NotFoundException('Não há vaga oferecida pela fila para você neste lote.');
    }
    const { schema, formVersion } = await this.resolveFormSchema(this.prisma, event);
    const { active: _categoryActive, ...category } = offer.category;
    const { active: _lotActive, startsAt: _startsAt, ...lot } = offer.lot;
    return {
      event: { name: event.name, slug: event.slug, registrationMode: event.registrationMode, timeZone: event.timeZone },
      categories: [{ ...category, lots: [{ ...lot, endsAt: lot.endsAt.toISOString(), remaining: 1 }] }],
      waitlist: [],
      offerExpiresAt: offer.offerExpiresAt!.toISOString(),
      fields: publicRegistrationFields(schema),
      formVersion,
      terms: await this.publicTerms(event.organizationId, event.id, event.slug),
      currency: 'BRL',
      benefitCodeAccepted: true,
      paymentEnabled: this.asaas.isConfigured(),
      reservationMinutes: await this.holdMinutes(this.prisma, event.id),
      platformCommission: await this.platformCommission(event.id),
    };
  }

  async reserve(
    slug: string,
    rawInput: PublicRegistrationInput,
    rawIdempotencyKey?: string,
    options?: { actorUserId?: string; desk?: boolean; waitlistUserId?: string; participantAccount?: { id: string; email: string } },
  ) {
    let input: PublicRegistrationInput;
    let idempotencyKey: string;
    try {
      input = normalizePublicRegistration(rawInput);
      idempotencyKey = normalizeIdempotencyKey(rawIdempotencyKey);
    } catch (error) {
      if (error instanceof RegistrationReservationPolicyError) throw new BadRequestException(error.message);
      throw error;
    }

    const payloadHash = sha256(canonicalPayload(input));
    const idempotencyKeyHash = sha256(idempotencyKey);
    const identityHash = sha256(String(input.answers.identity_document));
    const emailHash = sha256(String(input.answers.email));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let notice: ConfirmedRegistrationNotice | null = null;
      let committed = false;
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          notice = null;
          const event = await tx.event.findUnique({
            where: { slug: slug.trim().toLowerCase() },
            select: {
              id: true,
              organizationId: true,
              slug: true,
              status: true,
              registrationMode: true,
              profileCode: true,
              eventType: true,
              capabilities: {
                where: { code: REGISTRATION_HOLD_CAPABILITY },
                select: { status: true, config: true },
              },
              registrationForm: { select: { id: true, fields: true, publishedVersion: true } },
            },
          });
          if (!event?.organizationId || event.status !== EventStatus.PUBLISHED) {
            throw new NotFoundException('Inscrições indisponíveis para este evento.');
          }
          await this.exigirSemBloqueioDeModeracao(tx, event.id);

          const existing = await tx.eventRegistrationReservation.findUnique({
            where: { eventId_idempotencyKeyHash: { eventId: event.id, idempotencyKeyHash } },
          });
          if (existing) {
            if (existing.organizationId !== event.organizationId || existing.payloadHash !== payloadHash) {
              throw new ConflictException('A chave de idempotência já foi usada com dados diferentes.');
            }
            return this.toPublicReservation(existing, isPublicTicketOffer(event.profileCode, event.eventType));
          }

          await this.expireStaleReservations(tx, event.id, event.organizationId);

          const { schema, formVersion } = await this.resolveFormSchema(tx, event);
          const terms = await this.requireReadableTerms(await tx.eventRegistrationTermsDocument.findFirst({
            where: { eventId: event.id, organizationId: event.organizationId, state: RegistrationTermsDocumentState.ACTIVE },
            select: { id: true, version: true, checksumSha256: true, storageKey: true },
          }), 'Os termos de inscrição e a Política de Privacidade do evento ainda não foram configurados pela organização.');
          try {
            validateCategoryAnswers(input.answers, publicRegistrationFields(schema, input.categoryId), input.categoryId);
          } catch (error) {
            throw new BadRequestException(error instanceof Error ? error.message : 'Ficha inválida.');
          }

          const category = await tx.eventRegistrationCategory.findFirst({
            where: {
              id: input.categoryId,
              eventId: event.id,
              organizationId: event.organizationId,
              active: true,
            },
          });
          const now = new Date();
          const lot = await tx.eventRegistrationLot.findFirst({
            where: {
              id: input.lotId,
              categoryId: input.categoryId,
              eventId: event.id,
              organizationId: event.organizationId,
              active: true,
              startsAt: { lte: now },
              endsAt: { gt: now },
            },
          });
          if (!category || !lot) throw new BadRequestException('A categoria ou o lote não está mais disponível.');
          if (!options?.waitlistUserId && await this.lotDisplayMode(tx, event.id) === 'CURRENT') {
            const current = await tx.eventRegistrationLot.findMany({
              where: {
                categoryId: lot.categoryId,
                eventId: event.id,
                organizationId: event.organizationId,
                active: true,
                startsAt: { lte: now },
                endsAt: { gt: now },
              },
              orderBy: [{ sortOrder: 'asc' }, { startsAt: 'asc' }, { id: 'asc' }],
              select: { id: true },
              take: 1,
            });
            if (current[0]?.id !== lot.id) throw new BadRequestException('A organização está mostrando só o lote atual.');
          }

          const offer = options?.waitlistUserId
            ? await tx.eventRegistrationWaitlistEntry.findUnique({
              where: { lotId_userId: { lotId: lot.id, userId: options.waitlistUserId } },
            })
            : null;
          if (options?.waitlistUserId) {
            if (!offer || offer.eventId !== event.id || offer.status !== RegistrationWaitlistStatus.OFFERED
              || !offer.offerExpiresAt || offer.offerExpiresAt <= now) {
              throw new ConflictException('A vaga oferecida pela fila expirou ou não está mais ativa.');
            }
            if (offer.identityHash !== identityHash || offer.emailHash !== emailHash) {
              throw new BadRequestException('Use na ficha o mesmo documento informado na fila e o e-mail da sua conta.');
            }
          } else if (lot.waitlistEnabled) {
            const waiting = await tx.eventRegistrationWaitlistEntry.count({
              where: { eventId: event.id, lotId: lot.id, status: RegistrationWaitlistStatus.WAITING },
            });
            if (waiting > 0) throw new ConflictException('Este lote tem fila de espera. Entre na fila para concorrer à próxima vaga.');
          }

          const activeWhere = {
            eventId: event.id,
            status: { in: ACTIVE_STATUSES },
            OR: [{ status: RegistrationReservationStatus.CONFIRMED }, { expiresAt: { gt: now } }],
          } satisfies Prisma.EventRegistrationReservationWhereInput;
          const otherOffers = {
            ...activeWaitlistOfferWhere(event.id, now),
            ...(offer ? { NOT: { id: offer.id } } : {}),
          } satisfies Prisma.EventRegistrationWaitlistEntryWhereInput;
          if (lot.quantity !== null) {
            const occupied = await tx.eventRegistrationReservation.count({ where: { ...activeWhere, lotId: lot.id } })
              + await tx.eventRegistrationWaitlistEntry.count({ where: { ...otherOffers, lotId: lot.id } });
            if (occupied >= lot.quantity) throw new ConflictException('Este lote acabou de esgotar.');
          }
          if (category.capacity !== null) {
            const occupied = await tx.eventRegistrationReservation.count({ where: { ...activeWhere, categoryId: category.id } })
              + await tx.eventRegistrationWaitlistEntry.count({ where: { ...otherOffers, categoryId: category.id } });
            if (occupied >= category.capacity) throw new ConflictException('Esta categoria acabou de esgotar.');
          }

          let benefit: { id: string; kind: RegistrationBenefitKind; discountPercent: number; maxUses: number } | null = null;
          if (input.benefitCode) {
            const found = await tx.eventRegistrationBenefit.findFirst({
              where: {
                eventId: event.id,
                organizationId: event.organizationId,
                code: input.benefitCode,
                active: true,
                validFrom: { lte: now },
                validUntil: { gt: now },
              },
            });
            if (!found || found.usedCount >= found.maxUses) throw new BadRequestException('O código informado é inválido, expirou ou atingiu o limite.');
            benefit = found;
          }
          if (event.registrationMode === RegistrationMode.INVITATION && benefit?.kind !== RegistrationBenefitKind.INVITATION) {
            throw new BadRequestException('Este evento exige um código de convite válido.');
          }

          const discountPercent = benefit?.discountPercent ?? 0;
          const basePriceCents = event.registrationMode === RegistrationMode.FREE ? 0 : lot.priceCents;
          const finalPriceCents = calculateRegistrationPrice(basePriceCents, discountPercent);
          const requiresPayment = event.registrationMode === RegistrationMode.PAID && finalPriceCents > 0;
          if (options?.desk && !deskCanConfirmFreeRegistration(finalPriceCents)) {
            throw new BadRequestException('Inscrição paga não é confirmada no posto. A pessoa conclui o pagamento na página pública.');
          }
          const status = requiresPayment
            ? RegistrationReservationStatus.PENDING_PAYMENT
            : RegistrationReservationStatus.CONFIRMED;
          const hold = event.capabilities?.[0];
          const expiresAt = requiresPayment ? new Date(now.getTime() + readHoldMinutes(hold?.status ?? null, hold?.config) * 60_000) : null;
          const confirmedAt = requiresPayment ? null : now;

          const reservation = await tx.eventRegistrationReservation.create({
            data: {
              organizationId: event.organizationId,
              eventId: event.id,
              categoryId: category.id,
              lotId: lot.id,
              benefitId: benefit?.id,
              protocol: `EVO-${randomBytes(8).toString('hex').toUpperCase()}`,
              idempotencyKeyHash,
              payloadHash,
              identityHash,
              emailHash,
              registrationData: input.answers as Prisma.InputJsonObject,
              registrationFormVersion: formVersion,
              termsDocumentId: terms.id,
              termsDocumentVersion: terms.version,
              ...(requiresPayment && input.billing ? { billingSnapshot: input.billing as Prisma.InputJsonObject } : {}),
              basePriceCents,
              discountPercent,
              finalPriceCents,
              status,
              expiresAt,
              confirmedAt,
            },
          });
          if (benefit) {
            const consumed = await tx.eventRegistrationBenefit.updateMany({
              where: { id: benefit.id, eventId: event.id, organizationId: event.organizationId, usedCount: { lt: benefit.maxUses } },
              data: { usedCount: { increment: 1 } },
            });
            if (consumed.count !== 1) throw new ConflictException('O código informado não pôde ser reservado.');
          }
          if (offer) {
            const accepted = await tx.eventRegistrationWaitlistEntry.updateMany({
              where: { id: offer.id, status: RegistrationWaitlistStatus.OFFERED, offerExpiresAt: { gt: now } },
              data: { status: RegistrationWaitlistStatus.ACCEPTED, reservationId: reservation.id },
            });
            if (accepted.count !== 1) throw new ConflictException('A vaga oferecida pela fila expirou ou não está mais ativa.');
          }
          await tx.auditLog.create({
            data: {
              organizationId: event.organizationId,
              eventId: event.id,
              actorUserId: options?.actorUserId ?? options?.waitlistUserId ?? options?.participantAccount?.id,
              action: 'registration.reservation_created',
              entityType: 'EventRegistrationReservation',
              entityId: reservation.id,
              metadata: {
                status,
                channel: options?.desk ? 'desk' : offer ? 'waitlist'
                  : options?.participantAccount && sha256(options.participantAccount.email.trim().toLowerCase()) === emailHash
                    ? 'participant_account' : 'public',
                hasBenefit: Boolean(benefit),
                benefitKind: benefit?.kind ?? null,
                basePriceCents,
                finalPriceCents,
                termsDocumentVersion: terms.version,
                termsChecksumSha256: terms.checksumSha256,
              } as Prisma.InputJsonObject,
            },
          });
          if (status === RegistrationReservationStatus.CONFIRMED) {
            notice = {
              organizationId: event.organizationId,
              eventId: event.id,
              reservationId: reservation.id,
              protocol: reservation.protocol,
              slug: event.slug,
            };
          }
          return this.toPublicReservation(reservation, isPublicTicketOffer(event.profileCode, event.eventType));
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        committed = true;
        if (notice) await this.webhooks.notifyRegistrationConfirmed(notice);
        return result;
      } catch (error) {
        // A post-commit transport failure must never enter the database retry path.
        if (committed) throw error;
        notice = null;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          // The failed transaction has rolled back; only replay the winner.
          const event = await this.prisma.event.findUnique({
            where: { slug: slug.trim().toLowerCase() },
            select: { id: true, organizationId: true, status: true, profileCode: true, eventType: true },
          });
          if (event?.organizationId && event.status === EventStatus.PUBLISHED) {
            const winner = await this.prisma.eventRegistrationReservation.findUnique({
              where: { eventId_idempotencyKeyHash: { eventId: event.id, idempotencyKeyHash } },
            });
            if (winner && winner.organizationId === event.organizationId) {
              if (winner.payloadHash !== payloadHash) {
                throw new ConflictException('A chave de idempotência já foi usada com dados diferentes.');
              }
              return this.toPublicReservation(winner, isPublicTicketOffer(event.profileCode, event.eventType));
            }
          }
          throw new ConflictException('Já existe uma inscrição para este documento ou a solicitação foi repetida.');
        }
        throw error;
      }
    }
    throw new ConflictException('Não foi possível concluir a reserva. Tente novamente.');
  }

  private async expireStaleReservations(tx: Prisma.TransactionClient, eventId: string, organizationId: string) {
    const now = new Date();
    const stale = await tx.eventRegistrationReservation.findMany({
      where: {
        eventId,
        organizationId,
        status: RegistrationReservationStatus.PENDING_PAYMENT,
        expiresAt: { lte: now },
      },
      select: { id: true, benefitId: true },
    });
    // Persist the parent order's expiration in the same Serializable transaction.
    // A public EXPIRED projection alone leaves grouped orders PENDING_PAYMENT in storage.
    // Scope by tenant/event and only transition still-pending, expired orders;
    // never rewrite CONFIRMED orders or claim the provider checkout was cancelled.
    await tx.eventRegistrationOrder.updateMany({
      where: {
        eventId, organizationId,
        status: RegistrationReservationStatus.PENDING_PAYMENT,
        expiresAt: { lte: now },
      },
      data: { status: RegistrationReservationStatus.EXPIRED },
    });
    if (stale.length === 0) return;
    const counts = new Map<string, number>();
    for (const item of stale) if (item.benefitId) counts.set(item.benefitId, (counts.get(item.benefitId) ?? 0) + 1);
    for (const [benefitId, count] of counts) {
      await tx.eventRegistrationBenefit.updateMany({
        where: { id: benefitId, eventId, organizationId, usedCount: { gte: count } },
        data: { usedCount: { decrement: count } },
      });
    }
    await tx.eventRegistrationReservation.updateMany({
      where: { id: { in: stale.map((item) => item.id) }, status: RegistrationReservationStatus.PENDING_PAYMENT },
      data: { status: RegistrationReservationStatus.EXPIRED },
    });
  }

  private async holdMinutes(db: PrismaService | Prisma.TransactionClient, eventId: string) {
    const row = await db.eventCapability.findUnique({
      where: { eventId_code: { eventId, code: REGISTRATION_HOLD_CAPABILITY } },
      select: { status: true, config: true },
    });
    if (row?.status !== CapabilityStatus.ACTIVE) return DEFAULT_HOLD_MINUTES;
    return readHoldMinutes(row.status, row.config);
  }

  private async lotDisplayMode(db: PrismaService | Prisma.TransactionClient, eventId: string) {
    const row = await db.eventCapability.findUnique({
      where: { eventId_code: { eventId, code: LOT_DISPLAY_CAPABILITY } },
      select: { status: true, config: true },
    });
    if (row?.status !== CapabilityStatus.ACTIVE) return 'LADDER' as const;
    return readLotDisplayMode(row.config);
  }

  private toPublicReservation(reservation: {
    protocol: string;
    status: RegistrationReservationStatus;
    basePriceCents: number;
    discountPercent: number;
    finalPriceCents: number;
    expiresAt: Date | null;
    confirmedAt: Date | null;
  }, ticketEvent = false) {
    return {
      protocol: reservation.protocol,
      status: reservation.status,
      basePriceCents: reservation.basePriceCents,
      discountPercent: reservation.discountPercent,
      finalPriceCents: reservation.finalPriceCents,
      expiresAt: reservation.expiresAt?.toISOString() ?? null,
      confirmedAt: reservation.confirmedAt?.toISOString() ?? null,
      paymentEnabled: this.asaas.isConfigured(),
      nextStep: reservation.status === RegistrationReservationStatus.PENDING_PAYMENT
        ? this.asaas.isConfigured()
          ? 'Sua vaga está reservada. Inicie o pagamento seguro antes do vencimento.'
          : 'Sua vaga está reservada, mas o pagamento está temporariamente indisponível.'
        : ticketEvent
          ? 'Ingresso confirmado. Guarde o protocolo para acompanhamento.'
          : 'Inscrição confirmada. Guarde o protocolo para acompanhamento.',
    };
  }
}

