import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CapabilityStatus,
  EventFormat,
  EventStatus,
  MembershipStatus,
  Prisma,
  RegistrationMode,
  WizardSessionStatus,
} from '@prisma/client';
import { AuthorizationService } from './authorization.service';
import { SaveEventWizardDto, StartEventWizardDto } from './dto';
import { EventMutationPolicy } from './event-mutation-policy.service';
import { EVENT_EDITOR_ROLES } from './membership-policy';
import { PrismaService } from './prisma.service';
import { eventPublicSlug } from './slug';
import {
  CAPABILITY_CATALOG,
  CANONICAL_EVENT_TYPE_PROFILES,
  WIZARD_FLOW_VERSION,
  capabilityStatus,
  getRecommendedCapabilities,
  getWizardCompletion,
  getWizardCompletionIssues,
  isWizardStep,
  normalizeWizardAnswers,
  publicWizardSession,
  type WizardAnswers,
} from './wizard-policy';
import {
  agendaResultante,
  getAgendaSaveIssues,
  getWizardSaveIssues,
  subjectAreasToPersist,
  type AgendaResultante,
} from './wizard-save-policy';

@Injectable()
export class EventWizardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly mutationPolicy: EventMutationPolicy,
  ) {}

  async start(userId: string, dto: StartEventWizardDto) {
    const organizationId = await this.resolveOrganization(userId, dto.organizationId);
    const eventType = dto.eventType?.trim();
    if (!eventType || !CANONICAL_EVENT_TYPE_PROFILES.some((profile) => profile.eventType === eventType)) {
      throw new BadRequestException('Escolha um tipo de evento disponível.');
    }
    const answers = normalizeWizardAnswers({
      organizationId,
      eventType,
      capabilitiesCustomized: false,
    });

    const event = await this.prisma.$transaction(async (tx) => {
      const created = await tx.event.create({
        data: {
          ownerId: userId,
          createdById: userId,
          organizationId,
          name: 'Novo evento',
          slug: `rascunho-${randomBytes(12).toString('hex')}`,
          eventType,
          profileCode: answers.profileCode,
          format: EventFormat.IN_PERSON,
          registrationMode: RegistrationMode.FREE,
          status: EventStatus.DRAFT,
        },
      });

      await tx.eventWizardSession.create({
        data: {
          eventId: created.id,
          flowVersion: WIZARD_FLOW_VERSION,
          currentStep: 'format',
          answers: answers as Prisma.InputJsonValue,
          completionPercent: getWizardCompletion(answers),
          status: WizardSessionStatus.ACTIVE,
        },
      });

      await this.syncCapabilities(tx, created.id, answers.capabilities ?? []);

      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId: userId,
          eventId: created.id,
          action: 'event.wizard_started',
          entityType: 'EventWizardSession',
          entityId: created.id,
          metadata: { flowVersion: WIZARD_FLOW_VERSION, profileCode: answers.profileCode },
        },
      });

      return created;
    });

    return this.get(userId, event.id);
  }

  async get(userId: string, eventId: string) {
    const event = await this.requireReadableEvent(userId, eventId);
    let session = await this.prisma.eventWizardSession.findUnique({
      where: { eventId_flowVersion: { eventId, flowVersion: WIZARD_FLOW_VERSION } },
    });

    if (!session) session = await this.bootstrapExistingEvent(userId, event);

    const stored = session.answers && typeof session.answers === 'object' && !Array.isArray(session.answers)
      ? session.answers as Record<string, unknown>
      : {};
    // Datas/local/fuso e áreas vêm do Event quando gravados: o rascunho parcial
    // na sessão não pode apagar o que o organizador já confirmou no banco.
    const published = event.status === EventStatus.PUBLISHED;
    const answers = normalizeWizardAnswers({
      ...stored,
      startDate: event.startDate?.toISOString() ?? (published ? null : stored.startDate ?? null),
      endDate: event.endDate?.toISOString() ?? (published ? null : stored.endDate ?? null),
      timeZone: event.timeZone ?? (published ? undefined : stored.timeZone),
      datesPending: event.startDate ? false : stored.datesPending,
      venue: event.venue ?? (published ? null : stored.venue ?? null),
      venuePending: event.venue ? false : stored.venuePending,
      subjectAreas: event.subjectAreas.length > 0 ? event.subjectAreas : stored.subjectAreas,
    });
    const selected = new Set(answers.capabilities ?? []);

    return {
      event: {
        id: event.id,
        name: event.name,
        slug: event.slug,
        status: event.status,
        profileCode: event.profileCode,
        format: event.format,
        organizationId: event.organizationId,
        organization: event.organization,
        updatedAt: event.updatedAt,
      },
      session: publicWizardSession(session),
      answers,
      capabilityCatalog: CAPABILITY_CATALOG.map((item) => ({
        ...item,
        selected: selected.has(item.code),
        recommended: getRecommendedCapabilities(
          answers.profileCode,
          answers.registrationMode,
          answers.eventType,
        ).includes(item.code),
      })),
    };
  }

  async save(userId: string, eventId: string, dto: SaveEventWizardDto) {
    if (!isWizardStep(dto.currentStep)) throw new BadRequestException('Etapa do Wizard inválida.');

    const event = await this.requireReadableEvent(userId, eventId);
    this.mutationPolicy.assertFoundationMutable(event.status);
    const answers = this.normalizeAnswersForEvent(event, dto.answers);
    // Corpo parcial: validar e gravar o intervalo RESULTANTE, não só o pedido.
    const agenda = this.resolveWizardAgenda(event, answers);
    const saveIssues = getAgendaSaveIssues(agenda);
    if (saveIssues.length > 0) throw new BadRequestException(saveIssues);

    await this.prisma.$transaction(async (tx) => {
      const sessionAnswers = await this.persistEventData(tx, event, answers, agenda);
      if (event.status !== EventStatus.PUBLISHED) await this.auditTimeZoneChange(tx, userId, event, answers);
      await this.syncCapabilities(tx, event.id, answers.capabilities ?? []);

      const updated = await tx.eventWizardSession.updateMany({
        where: {
          eventId,
          flowVersion: WIZARD_FLOW_VERSION,
          revision: dto.revision,
          status: { in: [WizardSessionStatus.ACTIVE, WizardSessionStatus.COMPLETED] },
        },
        data: {
          currentStep: dto.currentStep,
          answers: sessionAnswers as Prisma.InputJsonValue,
          completionPercent: getWizardCompletion(sessionAnswers),
          ...(event.status === EventStatus.DRAFT || event.status === EventStatus.SETUP
            ? { status: WizardSessionStatus.ACTIVE }
            : {}),
          lastSavedAt: new Date(),
          revision: { increment: 1 },
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'Este rascunho foi atualizado em outra sessão. Recarregue para continuar com a versão mais recente.',
        });
      }
    });

    return this.get(userId, eventId);
  }

  async complete(userId: string, eventId: string, dto: SaveEventWizardDto) {
    const event = await this.requireReadableEvent(userId, eventId);
    const nextStatus = this.mutationPolicy.statusAfterFoundationCompletion(event.status);
    const answers = this.normalizeAnswersForEvent(event, dto.answers);
    const agenda = this.resolveWizardAgenda(event, answers);
    const issues = [...new Set([
      ...getWizardCompletionIssues(answers),
      ...getWizardSaveIssues(agenda),
    ])];
    if (issues.length > 0) throw new BadRequestException(issues);

    await this.prisma.$transaction(async (tx) => {
      const sessionAnswers = await this.persistEventData(tx, event, answers, agenda, true);
      if (event.status !== EventStatus.PUBLISHED) await this.auditTimeZoneChange(tx, userId, event, answers);
      await this.syncCapabilities(tx, event.id, answers.capabilities ?? []);

      const updated = await tx.eventWizardSession.updateMany({
        where: {
          eventId,
          flowVersion: WIZARD_FLOW_VERSION,
          revision: dto.revision,
          status: { in: [WizardSessionStatus.ACTIVE, WizardSessionStatus.COMPLETED] },
        },
        data: {
          currentStep: 'review',
          answers: sessionAnswers as Prisma.InputJsonValue,
          completionPercent: 100,
          status: WizardSessionStatus.COMPLETED,
          lastSavedAt: new Date(),
          revision: { increment: 1 },
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'Este rascunho foi atualizado em outra sessão. Recarregue para concluir com segurança.',
        });
      }

      if (nextStatus !== event.status) {
        await tx.event.update({ where: { id: event.id }, data: { status: nextStatus } });
      }

      await tx.auditLog.create({
        data: {
          organizationId: event.organizationId!,
          actorUserId: userId,
          eventId: event.id,
          action: 'event.wizard_completed',
          entityType: 'EventWizardSession',
          entityId: event.id,
          metadata: {
            flowVersion: WIZARD_FLOW_VERSION,
            profileCode: answers.profileCode,
            previousStatus: event.status,
            resultingStatus: nextStatus,
            capabilities: answers.capabilities ?? [],
          },
        },
      });
    });

    return this.get(userId, eventId);
  }

  private normalizeAnswersForEvent(
    event: Awaited<ReturnType<EventWizardService['requireReadableEvent']>>,
    value: unknown,
  ): WizardAnswers {
    const requested = normalizeWizardAnswers(value);
    const canonical = CANONICAL_EVENT_TYPE_PROFILES.find(
      (profile) => profile.eventType === requested.eventType,
    );
    if (!canonical && requested.eventType !== event.eventType) {
      throw new BadRequestException('Escolha um tipo de evento disponível.');
    }

    return normalizeWizardAnswers({
      ...requested,
      organizationId: event.organizationId ?? undefined,
      profileCode: canonical?.profileCode ?? event.profileCode ?? undefined,
      // Corpo sem áreas NÃO pede apagamento (rota dedicada /subject-areas).
      subjectAreas: subjectAreasToPersist(requested.subjectAreas, event.subjectAreas),
    });
  }

  private async resolveOrganization(userId: string, requestedId?: string) {
    if (requestedId) {
      await this.authorization.requireRole(userId, requestedId, EVENT_EDITOR_ROLES);
      return requestedId;
    }

    const membership = await this.prisma.organizationMembership.findFirst({
      where: {
        userId,
        status: MembershipStatus.ACTIVE,
        role: { in: [...EVENT_EDITOR_ROLES] },
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!membership) throw new NotFoundException('Nenhuma organização disponível para criar o evento.');
    return membership.organizationId;
  }

  private async requireReadableEvent(userId: string, eventId: string) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: {
        organization: { select: { id: true, name: true, slug: true, status: true } },
        capabilities: {
          where: { status: CapabilityStatus.ACTIVE },
          select: { code: true },
          orderBy: { code: 'asc' },
        },
      },
    });

    if (!event) throw new NotFoundException('Evento não encontrado.');

    if (event.organizationId) {
      await this.authorization.requireRole(userId, event.organizationId, EVENT_EDITOR_ROLES);
    } else if (event.ownerId !== userId) {
      throw new NotFoundException('Evento não encontrado.');
    }

    return event;
  }

  private async bootstrapExistingEvent(
    userId: string,
    event: Awaited<ReturnType<EventWizardService['requireReadableEvent']>>,
  ) {
    const existingCodes = event.capabilities.map((capability) => capability.code);
    const answers = normalizeWizardAnswers({
      organizationId: event.organizationId ?? undefined,
      eventType: event.eventType,
      profileCode: event.profileCode ?? undefined,
      format: event.format,
      name: event.name,
      startDate: event.startDate?.toISOString() ?? null,
      endDate: event.endDate?.toISOString() ?? null,
      timeZone: event.timeZone ?? undefined,
      datesPending: !event.startDate,
      venue: event.venue,
      venuePending: !event.venue,
      estimatedAudience: event.estimatedAudience,
      audiencePending: !event.estimatedAudience,
      registrationMode: event.registrationMode,
      capabilities: existingCodes.length > 0
        ? existingCodes
        : getRecommendedCapabilities(
          event.profileCode ?? undefined,
          event.registrationMode,
          event.eventType ?? undefined,
        ),
      capabilitiesCustomized: existingCodes.length > 0,
      subjectAreas: event.subjectAreas,
    });
    const completed = event.status !== EventStatus.DRAFT;

    return this.prisma.$transaction(async (tx) => {
      // A leitura de um evento legado pode criar apenas a sessão de apoio do Wizard.
      // Capabilities nunca são alteradas por GET, especialmente em eventos publicados
      // ou encerrados; a persistência ocorre somente em save/complete por um editor autorizado.
      const session = await tx.eventWizardSession.upsert({
        where: { eventId_flowVersion: { eventId: event.id, flowVersion: WIZARD_FLOW_VERSION } },
        create: {
          eventId: event.id,
          flowVersion: WIZARD_FLOW_VERSION,
          currentStep: completed ? 'review' : 'profile',
          answers: answers as Prisma.InputJsonValue,
          completionPercent: completed ? 100 : getWizardCompletion(answers),
          status: completed ? WizardSessionStatus.COMPLETED : WizardSessionStatus.ACTIVE,
        },
        update: {},
      });

      if (event.organizationId) {
        await tx.auditLog.create({
          data: {
            organizationId: event.organizationId,
            actorUserId: userId,
            eventId: event.id,
            action: 'event.wizard_bootstrapped',
            entityType: 'EventWizardSession',
            entityId: session.id,
            metadata: { flowVersion: WIZARD_FLOW_VERSION, profileCode: answers.profileCode },
          },
        });
      }
      return session;
    });
  }

  private resolveWizardAgenda(
    event: Awaited<ReturnType<EventWizardService['requireReadableEvent']>>,
    answers: WizardAnswers,
  ): AgendaResultante {
    const agenda = agendaResultante(answers, event);
    if (event.status !== EventStatus.PUBLISHED) return agenda;

    const asIso = (date: Date | string | null | undefined) => date ? new Date(date).toISOString() : null;
    const venue = answers.venue !== undefined || answers.venuePending ? answers.venue ?? null : event.venue;
    if (
      asIso(agenda.startDate) !== asIso(event.startDate)
      || asIso(agenda.endDate) !== asIso(event.endDate)
      || (answers.timeZone !== undefined && answers.timeZone !== event.timeZone)
      || venue !== event.venue
    ) {
      throw new BadRequestException('Use a alteração de agenda para salvar datas, fuso ou local de um evento publicado.');
    }
    return agendaResultante({}, event);
  }

  private async persistEventData(
    tx: Prisma.TransactionClient,
    event: Awaited<ReturnType<EventWizardService['requireReadableEvent']>>,
    answers: WizardAnswers,
    agenda: AgendaResultante,
    publishSlug = false,
  ): Promise<WizardAnswers> {
    const eventId = event.id;
    const data: Prisma.EventUpdateInput = {};
    if (answers.eventType) data.eventType = answers.eventType;
    if (answers.profileCode) data.profileCode = answers.profileCode;
    if (answers.format) data.format = answers.format;
    if (answers.name) {
      data.name = answers.name;
      if (publishSlug) {
        const current = await tx.event.findUnique({ where: { id: eventId }, select: { slug: true } });
        if (current?.slug.startsWith('rascunho-')) {
          data.slug = eventPublicSlug(answers.name, randomBytes(6).toString('hex'));
        }
      }
    }
    if (agenda.gravaStartDate) data.startDate = agenda.startDate ? new Date(agenda.startDate) : null;
    if (agenda.gravaEndDate) data.endDate = agenda.endDate ? new Date(agenda.endDate) : null;
    if (event.status !== EventStatus.PUBLISHED) {
      if (answers.timeZone) data.timeZone = answers.timeZone;
      if (answers.venue !== undefined || answers.venuePending) data.venue = answers.venue ?? null;
    }
    if (answers.estimatedAudience !== undefined || answers.audiencePending) {
      data.estimatedAudience = answers.estimatedAudience ?? null;
    }
    if (answers.registrationMode) data.registrationMode = answers.registrationMode;
    data.subjectAreas = answers.subjectAreas ?? [];
    // Sessão Wizard deve espelhar as datas efetivas do Event (omitir no PATCH não apaga o JSON).
    const effective = await tx.event.update({
      where: { id: eventId, status: event.status },
      data,
      select: { startDate: true, endDate: true, timeZone: true, venue: true },
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: 'O estado do evento mudou em outra sessão. Recarregue para editar.',
        });
      }
      throw error;
    });
    // Evento gratuito nao pode conservar lote com preco. normalizeRegistrationCatalog
    // recusa esse estado ("Eventos gratuitos so podem possuir lotes com preco zero"),
    // mas so roda ao salvar o catalogo; a troca de modelo acontece aqui e deixava os
    // lotes intactos. O resultado era oferta publica anunciando valor e reserva
    // gratuita nascendo com basePriceCents/finalPriceCents do preco antigo.
    // findMany + update por lote em vez de updateMany: sao as formas que o
    // repositorio ja usa neste modelo. Event.organizationId e String? e
    // EventRegistrationLot.organizationId e String, dai o const local.
    const organizationId = event.organizationId;
    if (answers.registrationMode === RegistrationMode.FREE && organizationId) {
      const lotesComPreco = await tx.eventRegistrationLot.findMany({
        where: { eventId, organizationId },
        select: { id: true, priceCents: true },
      });
      for (const lote of lotesComPreco) {
        if (lote.priceCents === 0) continue;
        await tx.eventRegistrationLot.update({
          where: { id: lote.id },
          data: { priceCents: 0 },
        });
      }
    }
    return {
      ...answers,
      startDate: effective.startDate?.toISOString() ?? null,
      endDate: effective.endDate?.toISOString() ?? null,
      datesPending: answers.datesPending === true,
      ...(event.status === EventStatus.PUBLISHED ? {
        datesPending: !effective.startDate && answers.datesPending === true,
        timeZone: effective.timeZone ?? undefined,
        venue: effective.venue,
        venuePending: !effective.venue && answers.venuePending === true,
      } : {}),
    };
  }

  private async auditTimeZoneChange(
    tx: Prisma.TransactionClient,
    userId: string,
    event: Awaited<ReturnType<EventWizardService['requireReadableEvent']>>,
    answers: WizardAnswers,
  ) {
    if (!event.organizationId || !answers.timeZone || answers.timeZone === event.timeZone) return;

    await tx.auditLog.create({
      data: {
        organizationId: event.organizationId,
        actorUserId: userId,
        eventId: event.id,
        action: 'event.time_zone_changed',
        entityType: 'Event',
        entityId: event.id,
        metadata: {
          previousTimeZone: event.timeZone,
          nextTimeZone: answers.timeZone,
          datesAlreadyConfigured: Boolean(event.startDate || event.endDate),
          instantsReinterpreted: false,
        },
      },
    });
  }

  private async syncCapabilities(tx: Prisma.TransactionClient, eventId: string, selectedCodes: string[]) {
    const selected = new Set(selectedCodes);
    await Promise.all(
      CAPABILITY_CATALOG.map((definition) =>
        tx.eventCapability.upsert({
          where: { eventId_code: { eventId, code: definition.code } },
          create: {
            eventId,
            code: definition.code,
            status: capabilityStatus(selected.has(definition.code)),
            schemaVersion: 1,
            config: {},
          },
          update: { status: capabilityStatus(selected.has(definition.code)) },
        }),
      ),
    );
  }
}
