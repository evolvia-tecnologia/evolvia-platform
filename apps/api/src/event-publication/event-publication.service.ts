import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { CapabilityStatus, EventFormat, EventMediaAssetState, EventStatus, MembershipRole, Prisma, RegistrationMode, RegistrationTermsDocumentState } from '@prisma/client';
import { readTransmission, TRANSMISSION_CAPABILITY_CODE } from '../transmission-policy';
import { AuthorizationService } from '../authorization.service';
import { EVENT_EDITOR_ROLES } from '../membership-policy';
import { PrismaService } from '../prisma.service';
import { TransitionEventPublicationDto, UpdateEventPublicationDto } from './event-publication.dto';
import { buildPublicationEvaGuidance } from './event-publication-eva-guidance';
import {
  canMutateEventPublication,
  canRepeatEventPublicationTransition,
  canTransitionEventPublication,
} from './event-publication.policy';
import {
  EventPublicationEditable,
  EventPublicationRepository,
  EventPublicationRow,
  EventPublicationSectionRow,
} from './event-publication.repository';
import { lookalikeSignals, LookalikeFingerprint } from './event-lookalike.policy';
import { assertPublicationRichTextSafe } from '../publication-text-style';
import { normalizeEventPublicationTheme } from './event-publication-theme.policy';
import { RegistrationTermsDocumentStorage } from '../registration-terms-document.storage';

type EventScope = {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  status: EventStatus;
  format: EventFormat;
  registrationMode: RegistrationMode;
  startDate: Date | null;
  endDate: Date | null;
  timeZone: string | null;
  venue: string | null;
  updatedAt: Date;
};

type PublicationChecklistItem = {
  code:
    | 'EVENT_NAME'
    | 'PUBLIC_URL'
    | 'EVENT_DATES'
    | 'EVENT_TIME_ZONE'
    | 'LOCATION'
    | 'ONLINE_ACCESS'
    | 'SHORT_DESCRIPTION'
    | 'PUBLIC_MEDIA'
    | 'REGISTRATION_TERMS'
    | 'FINANCIAL_RESPONSIBILITY'
    | 'PUBLIC_CONTACT'
    | 'ACCESSIBILITY_SUMMARY';
  label: string;
  ready: boolean;
  required: boolean;
};

@Injectable()
export class EventPublicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly repository: EventPublicationRepository,
    private readonly termsStorage: RegistrationTermsDocumentStorage,
  ) {}

  async getAdmin(userId: string, eventId: string) {
    const event = await this.requireEventScope(eventId);
    const membership = await this.authorization.requireMembership(userId, event.organizationId);
    const publication = await this.repository.findByScope(this.prisma, event.organizationId, event.id);
    const sections = publication
      ? await this.repository.findSectionsByScope(
          this.prisma,
          event.organizationId,
          event.id,
          publication.id,
        )
      : [];
    return this.adminPayload(event, publication, sections, membership.role);
  }

  async updateAdmin(userId: string, eventId: string, dto: UpdateEventPublicationDto) {
    const event = await this.requireEventScope(eventId);
    const membership = await this.authorization.requireMembership(userId, event.organizationId);

    if (!EVENT_EDITOR_ROLES.includes(membership.role)) {
      throw new NotFoundException('Evento não encontrado.');
    }
    this.requireMutationAllowed(membership.role, event.status);

    try {
      const publication = await this.prisma.$transaction(async (tx) => {
        const lockedEvent = await this.repository.lockEventScope(tx, event.organizationId, event.id);
        if (!lockedEvent) throw new NotFoundException('Evento não encontrado.');
        this.requireMutationAllowed(membership.role, lockedEvent.status);

        const current = await this.repository.findByScope(tx, event.organizationId, event.id);
        if (!current && dto.revision !== 0) {
          throw new ConflictException('A Divulgação foi alterada. Recarregue os dados antes de salvar novamente.');
        }
        if (current && current.revision !== dto.revision) {
          throw new ConflictException('A Divulgação foi alterada em outra sessão. Recarregue os dados antes de salvar novamente.');
        }

        const editable = this.mergeEditable(current, dto);
        const saved = current
          ? await this.repository.updateIfRevision(tx, current, dto.revision, editable)
          : await this.repository.create(tx, event.organizationId, event.id, editable);

        if (!saved) {
          throw new ConflictException('A Divulgação foi alterada em outra sessão. Recarregue os dados antes de salvar novamente.');
        }

        await tx.event.updateMany({
          where: { id: event.id, organizationId: event.organizationId },
          data: { catalogListed: editable.catalogListed },
        });

        await tx.auditLog.create({
          data: {
            organizationId: event.organizationId,
            actorUserId: userId,
            eventId: event.id,
            action: current ? 'event.publication.updated' : 'event.publication.created',
            entityType: 'EventPublication',
            entityId: saved.id,
            metadata: {
              fromRevision: current?.revision ?? 0,
              toRevision: saved.revision,
              changedFields: this.changedFields(dto),
            },
          },
        });

        return saved;
      });

      const freshEvent = await this.requireEventScope(eventId);
      const sections = await this.repository.findSectionsByScope(
        this.prisma,
        freshEvent.organizationId,
        freshEvent.id,
        publication.id,
      );
      return this.adminPayload(freshEvent, publication, sections, membership.role);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A Divulgação foi criada em outra sessão. Recarregue os dados antes de salvar novamente.');
      }
      throw error;
    }
  }

  async transitionStatus(userId: string, eventId: string, dto: TransitionEventPublicationDto) {
    const event = await this.requireEventScope(eventId);
    const membership = await this.authorization.requireMembership(userId, event.organizationId);

    if (!EVENT_EDITOR_ROLES.includes(membership.role)) {
      throw new NotFoundException('Evento não encontrado.');
    }

    const targetStatus = dto.targetStatus as EventStatus;
    return this.prisma.$transaction(async (tx) => {
      const lockedEvent = await this.repository.lockEventScope(tx, event.organizationId, event.id);
      if (!lockedEvent) throw new NotFoundException('Evento não encontrado.');

      if (lockedEvent.status === targetStatus) {
        if (!canRepeatEventPublicationTransition({
          role: membership.role,
          status: targetStatus,
        })) {
          throw new ConflictException({
            code: 'INVALID_PUBLICATION_TRANSITION',
            message: 'Esta transição da Divulgação não é permitida para seu papel ou para o estado atual.',
            context: { fromStatus: lockedEvent.status, toStatus: targetStatus },
          });
        }

        const currentPublication = await this.repository.findByScope(
          tx,
          lockedEvent.organizationId,
          lockedEvent.id,
        );
        if (!currentPublication || currentPublication.revision !== dto.publicationRevision) {
          throw new ConflictException({
            code: 'STALE_PUBLICATION_REVISION',
            message: 'A Divulgação foi alterada. Recarregue o checklist antes de continuar.',
          });
        }
        if (targetStatus === EventStatus.PUBLISHED && dto.confirmation?.trim().toUpperCase() !== 'PUBLICAR') {
          throw new BadRequestException({
            code: 'PUBLICATION_CONFIRMATION_REQUIRED',
            message: 'Digite PUBLICAR para confirmar que a página ficará disponível ao público.',
          });
        }

        const currentSections = await this.repository.findSectionsByScope(
          tx,
          lockedEvent.organizationId,
          lockedEvent.id,
          currentPublication.id,
        );
        return this.adminPayload(
          lockedEvent,
          currentPublication,
          currentSections,
          membership.role,
          tx,
        );
      }

      if (!canTransitionEventPublication({
        role: membership.role,
        fromStatus: lockedEvent.status,
        toStatus: targetStatus,
      })) {
        throw new ConflictException({
          code: 'INVALID_PUBLICATION_TRANSITION',
          message: 'Esta transição da Divulgação não é permitida para seu papel ou para o estado atual.',
          context: { fromStatus: lockedEvent.status, toStatus: targetStatus },
        });
      }

      const publication = await this.repository.findByScope(
        tx,
        lockedEvent.organizationId,
        lockedEvent.id,
      );
      if (!publication || publication.revision !== dto.publicationRevision) {
        throw new ConflictException({
          code: 'STALE_PUBLICATION_REVISION',
          message: 'A Divulgação foi alterada. Recarregue o checklist antes de continuar.',
        });
      }

      const sections = await this.repository.findSectionsByScope(
        tx,
        lockedEvent.organizationId,
        lockedEvent.id,
        publication.id,
      );
      const readiness = await this.loadOperationalReadiness(tx, lockedEvent);
      const onlineAccessReady = await this.readOnlineAccessReady(tx, lockedEvent);
      const checklist = this.buildChecklist(lockedEvent, publication, readiness, onlineAccessReady);
      const blocking = checklist.filter((item) => item.required && !item.ready);
      if (targetStatus !== EventStatus.SETUP && blocking.length > 0) {
        const financialOnly = blocking.length === 1 && blocking[0].code === 'FINANCIAL_RESPONSIBILITY';
        throw new BadRequestException({
          code: financialOnly ? 'FINANCIAL_RESPONSIBILITY_REQUIRED' : 'PUBLICATION_NOT_READY',
          message: financialOnly
            ? 'Configure o responsável financeiro e confirme os dados PF/PJ antes de avançar o evento pago.'
            : 'Conclua os itens obrigatórios antes de avançar a Divulgação.',
          context: { pendingCodes: blocking.map((item) => item.code) },
        });
      }

      if (targetStatus === EventStatus.PUBLISHED && dto.confirmation?.trim().toUpperCase() !== 'PUBLICAR') {
        throw new BadRequestException({
          code: 'PUBLICATION_CONFIRMATION_REQUIRED',
          message: 'Digite PUBLICAR para confirmar que a página ficará disponível ao público.',
        });
      }

      const transitioned = await this.repository.transitionEventStatus(
        tx,
        lockedEvent.organizationId,
        lockedEvent.id,
        lockedEvent.status,
        targetStatus,
      );
      if (!transitioned) {
        throw new ConflictException('O estado do evento mudou. Recarregue antes de tentar novamente.');
      }

      await tx.auditLog.create({
        data: {
          organizationId: lockedEvent.organizationId,
          actorUserId: userId,
          eventId: lockedEvent.id,
          action: 'event.publication.status_changed',
          entityType: 'Event',
          entityId: lockedEvent.id,
          metadata: {
            fromStatus: lockedEvent.status,
            toStatus: targetStatus,
            publicationRevision: publication.revision,
            requiredChecklistReady: blocking.length === 0,
            explicitPublicationConfirmation: targetStatus === EventStatus.PUBLISHED,
          },
        },
      });
      await this.noteLookalikePublication(tx, lockedEvent, targetStatus);

      return this.adminPayload(
        { ...lockedEvent, status: transitioned.status, updatedAt: transitioned.updatedAt },
        publication,
        sections,
        membership.role,
        tx,
      );
    });
  }

  private async requireEventScope(eventId: string): Promise<EventScope> {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        organizationId: true,
        name: true,
        slug: true,
        status: true,
        format: true,
        registrationMode: true,
        startDate: true,
        endDate: true,
        timeZone: true,
        venue: true,
        updatedAt: true,
      },
    });
    if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
    return { ...event, organizationId: event.organizationId };
  }

  private requireMutationAllowed(role: MembershipRole, eventStatus: EventStatus): void {
    if (!canMutateEventPublication({ role, eventStatus, mutation: 'UPDATE_EDITORIAL' })) {
      throw new ConflictException('A edição da Divulgação exige um estado de evento válido e um papel autorizado.');
    }
  }

  private mergeEditable(
    current: EventPublicationRow | null,
    dto: UpdateEventPublicationDto,
  ): EventPublicationEditable {
    const baseline: EventPublicationEditable = current
      ? {
          shortDescription: current.shortDescription,
          fullDescription: current.fullDescription,
          publicContactEmail: current.publicContactEmail,
          publicContactPhone: current.publicContactPhone,
          seoTitle: current.seoTitle,
          seoDescription: current.seoDescription,
          accessibilitySummary: current.accessibilitySummary,
          catalogListed: current.catalogListed,
          themeConfig: current.themeConfig,
        }
      : {
          shortDescription: null,
          fullDescription: null,
          publicContactEmail: null,
          publicContactPhone: null,
          seoTitle: null,
          seoDescription: null,
          accessibilitySummary: null,
          catalogListed: true,
          themeConfig: null,
        };

    return {
      shortDescription: this.mergeText(baseline.shortDescription, dto, 'shortDescription'),
      fullDescription: this.mergeText(baseline.fullDescription, dto, 'fullDescription'),
      publicContactEmail: this.mergeText(baseline.publicContactEmail, dto, 'publicContactEmail'),
      publicContactPhone: this.mergeText(baseline.publicContactPhone, dto, 'publicContactPhone'),
      seoTitle: this.mergeText(baseline.seoTitle, dto, 'seoTitle'),
      seoDescription: this.mergeText(baseline.seoDescription, dto, 'seoDescription'),
      accessibilitySummary: this.mergeText(baseline.accessibilitySummary, dto, 'accessibilitySummary'),
      catalogListed: typeof dto.catalogListed === 'boolean' ? dto.catalogListed : baseline.catalogListed !== false,
      themeConfig: Object.prototype.hasOwnProperty.call(dto, 'themeConfig')
        ? normalizeEventPublicationTheme(dto.themeConfig ?? null)
        : baseline.themeConfig,
    };
  }

  private mergeText(
    current: string | null,
    dto: UpdateEventPublicationDto,
    key:
      | 'shortDescription'
      | 'fullDescription'
      | 'publicContactEmail'
      | 'publicContactPhone'
      | 'seoTitle'
      | 'seoDescription'
      | 'accessibilitySummary',
  ): string | null {
    if (!Object.prototype.hasOwnProperty.call(dto, key)) return current;
    const value = dto[key];
    if (value === null || value === undefined) return null;
    const normalized = value.trim();
    if (normalized.length === 0) return null;
    if (key === 'shortDescription' || key === 'fullDescription') {
      try {
        assertPublicationRichTextSafe(normalized, 'texto da divulgação');
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Formatação não permitida na divulgação.';
        throw new BadRequestException(message);
      }
    }
    return normalized;
  }

  private changedFields(dto: UpdateEventPublicationDto): string[] {
    return [
      'shortDescription',
      'fullDescription',
      'publicContactEmail',
      'publicContactPhone',
      'seoTitle',
      'seoDescription',
      'accessibilitySummary',
      'catalogListed',
      'themeConfig',
    ].filter((field) => field === 'catalogListed'
      ? typeof dto.catalogListed === 'boolean'
      : Object.prototype.hasOwnProperty.call(dto, field));
  }

  private async noteLookalikePublication(
    tx: Prisma.TransactionClient,
    event: EventScope,
    targetStatus: EventStatus,
  ) {
    const venue = event.venue?.trim();
    if (targetStatus !== EventStatus.PUBLISHED || !venue || !event.startDate) return;
    const rangeEnd = event.endDate ?? event.startDate;
    const similar = await tx.event.findMany({
      where: {
        status: EventStatus.PUBLISHED,
        id: { not: event.id },
        NOT: { organizationId: event.organizationId },
        venue: { equals: venue, mode: 'insensitive' },
        startDate: { lte: rangeEnd },
        OR: [
          { endDate: { gte: event.startDate } },
          { endDate: null, startDate: { gte: event.startDate } },
        ],
      },
      select: { id: true },
      take: 20,
    });
    if (similar.length === 0) return;
    const ids = [event.id, ...similar.map((item) => item.id)];
    const [publications, categories] = await Promise.all([
      tx.eventPublication.findMany({
        where: { eventId: { in: ids } },
        select: { eventId: true, logoAsset: { select: { checksumSha256: true, state: true } } },
      }),
      tx.eventRegistrationCategory.findMany({
        where: { eventId: { in: ids }, active: true },
        select: { eventId: true, name: true, lots: { where: { active: true }, select: { priceCents: true } } },
      }),
    ]);
    const fingerprints = new Map<string, LookalikeFingerprint>(ids.map((id) => [id, {
      logoChecksum: null,
      categoryNames: [],
      priceCents: [],
    }]));
    for (const publication of publications) {
      const fingerprint = fingerprints.get(publication.eventId);
      if (fingerprint && publication.logoAsset?.state === EventMediaAssetState.ACTIVE) {
        fingerprint.logoChecksum = publication.logoAsset.checksumSha256;
      }
    }
    for (const category of categories) {
      const fingerprint = fingerprints.get(category.eventId);
      if (!fingerprint) continue;
      fingerprint.categoryNames.push(category.name);
      fingerprint.priceCents.push(...category.lots.map((lot) => lot.priceCents));
    }
    const current = fingerprints.get(event.id);
    if (!current) return;
    const matched = similar.flatMap((item) => {
      const other = fingerprints.get(item.id);
      const signals = other ? lookalikeSignals(current, other) : null;
      return signals ? [{ id: item.id, signals }] : [];
    }).slice(0, 5);
    if (matched.length === 0) return;
    await tx.platformSupportAlert.create({
      data: {
        kind: 'event_lookalike',
        organizationId: event.organizationId,
        eventId: event.id,
        metadata: {
          matchedEventIds: matched.map((item) => item.id),
          signals: [...new Set(matched.flatMap((item) => item.signals))],
        },
      },
    });
  }

  private async adminPayload(
    event: EventScope,
    publication: EventPublicationRow | null,
    sections: EventPublicationSectionRow[],
    role: MembershipRole,
    db: Pick<Prisma.TransactionClient, 'eventRegistrationTermsDocument' | 'eventFinancialResponsibility' | 'organizationLegalProfile' | 'eventCapability'> = this.prisma,
  ) {
    const readiness = await this.loadOperationalReadiness(db, event);
    const checklist = this.buildChecklist(event, publication, readiness, await this.readOnlineAccessReady(db, event));
    const permissions = {
      canEdit: canMutateEventPublication({
        role,
        eventStatus: event.status,
        mutation: 'UPDATE_EDITORIAL',
      }),
      canEditSections: canMutateEventPublication({
        role,
        eventStatus: event.status,
        mutation: 'UPDATE_SECTIONS',
      }),
      canPreparePreview: canMutateEventPublication({
        role,
        eventStatus: event.status,
        mutation: 'PREPARE_PREVIEW',
      }),
      canSubmitForHomologation: canTransitionEventPublication({
        role,
        fromStatus: event.status,
        toStatus: EventStatus.HOMOLOGATION,
      }) && checklist.every((item) => !item.required || item.ready),
      canReturnToSetup: canTransitionEventPublication({
        role,
        fromStatus: event.status,
        toStatus: EventStatus.SETUP,
      }),
      canApproveHomologation: canTransitionEventPublication({
        role,
        fromStatus: event.status,
        toStatus: EventStatus.READY_TO_PUBLISH,
      }) && checklist.every((item) => !item.required || item.ready),
      canPublish: canTransitionEventPublication({
        role,
        fromStatus: event.status,
        toStatus: EventStatus.PUBLISHED,
      }) && checklist.every((item) => !item.required || item.ready),
    };
    const checklistPayload = {
      items: checklist,
      blockingCount: checklist.filter((item) => item.required && !item.ready).length,
      recommendedPendingCount: checklist.filter((item) => !item.required && !item.ready).length,
    };

    return {
      event: {
        id: event.id,
        name: event.name,
        slug: event.slug,
        status: event.status,
        format: event.format,
        startDate: event.startDate,
        endDate: event.endDate,
        timeZone: event.timeZone,
        venue: event.venue,
        updatedAt: event.updatedAt,
      },
      publication: publication
        ? {
            shortDescription: publication.shortDescription,
            fullDescription: publication.fullDescription,
            publicContactEmail: publication.publicContactEmail,
            publicContactPhone: publication.publicContactPhone,
            seoTitle: publication.seoTitle,
            seoDescription: publication.seoDescription,
            accessibilitySummary: publication.accessibilitySummary,
            catalogListed: publication.catalogListed,
            themeConfig: publication.themeConfig,
            revision: publication.revision,
            updatedAt: publication.updatedAt,
          }
        : {
            shortDescription: null,
            fullDescription: null,
            publicContactEmail: null,
            publicContactPhone: null,
            seoTitle: null,
            seoDescription: null,
            accessibilitySummary: null,
            catalogListed: true,
            themeConfig: null,
            revision: 0,
            updatedAt: null,
          },
      sections: sections.map((section) => ({
        id: section.id,
        kind: section.kind,
        title: section.title,
        enabled: section.enabled,
        sortOrder: section.sortOrder,
        content: section.content,
        canonicalSourceType: section.canonicalSourceType,
        canonicalSourceId: section.canonicalSourceId,
        revision: section.revision,
        updatedAt: section.updatedAt,
      })),
      permissions,
      checklist: checklistPayload,
      registrationTermsReady: readiness.registrationTermsReady,
      evaGuidance: buildPublicationEvaGuidance({
        status: event.status,
        checklist,
        permissions,
      }),
    };
  }

  private async loadOperationalReadiness(
    db: Pick<Prisma.TransactionClient, 'eventRegistrationTermsDocument' | 'eventFinancialResponsibility' | 'organizationLegalProfile'>,
    event: EventScope,
  ) {
    const terms = await db.eventRegistrationTermsDocument.findFirst({
      where: {
        eventId: event.id,
        organizationId: event.organizationId,
        state: RegistrationTermsDocumentState.ACTIVE,
      },
      select: { id: true, storageKey: true },
    });
    const registrationTermsReady = Boolean(terms && await this.termsStorage.exists(terms.storageKey));
    if (event.registrationMode !== RegistrationMode.PAID) {
      return { registrationTermsReady, financialReady: true };
    }
    const [responsibility, profile] = await Promise.all([
      db.eventFinancialResponsibility.findUnique({ where: { eventId: event.id } }),
      db.organizationLegalProfile.findUnique({ where: { organizationId: event.organizationId } }),
    ]);
    return {
      registrationTermsReady,
      financialReady: Boolean(responsibility && profile
        && responsibility.organizationId === event.organizationId
        && responsibility.sellerLegalProfileRevision === profile.revision),
    };
  }

  // Le a capability de transmissao para saber se o evento ja tem acesso online
  // configurado. Devolve true quando o evento e presencial: nao ha acesso online
  // a exigir, e o item nem aparece no checklist nesse caso.
  private async readOnlineAccessReady(
    db: Pick<Prisma.TransactionClient, 'eventCapability'>,
    event: EventScope,
  ): Promise<boolean> {
    if (event.format !== EventFormat.ONLINE && event.format !== EventFormat.HYBRID) return true;
    const row = await db.eventCapability.findUnique({
      where: { eventId_code: { eventId: event.id, code: TRANSMISSION_CAPABILITY_CODE } },
      select: { status: true, config: true },
    });
    if (row?.status !== CapabilityStatus.ACTIVE) return false;
    return readTransmission(row.config) !== null;
  }

  private buildChecklist(
    event: EventScope,
    publication: EventPublicationRow | null,
    readiness: { registrationTermsReady: boolean; financialReady: boolean },
    onlineAccessReady: boolean,
  ): PublicationChecklistItem[] {
    const hasVenue = event.format === EventFormat.ONLINE || Boolean(event.venue?.trim());
    const hasPublicMedia = Boolean(publication?.logoAssetId || publication?.coverAssetId);
    const hasPublicContact = Boolean(
      publication?.publicContactEmail?.trim() || publication?.publicContactPhone?.trim(),
    );

    return [
      {
        code: 'EVENT_NAME',
        label: 'Nome público do evento',
        ready: Boolean(event.name.trim()),
        required: true,
      },
      {
        code: 'PUBLIC_URL',
        label: 'Endereço público do evento',
        ready: Boolean(event.slug.trim()),
        required: true,
      },
      {
        code: 'EVENT_DATES',
        label: 'Datas do evento',
        ready: Boolean(event.startDate),
        required: true,
      },
      {
        code: 'EVENT_TIME_ZONE',
        label: 'Fuso horário do evento',
        ready: Boolean(event.timeZone),
        required: true,
      },
      {
        code: 'LOCATION',
        label: 'Local ou formato online',
        ready: hasVenue,
        required: true,
      },
      // Evento online satisfazia LOCATION pelo formato sozinho, e hibrido
      // satisfazia so com o local fisico: nenhum dos dois era obrigado a ter
      // onde o participante entra. O item so aparece onde faz sentido exigir.
      ...(event.format === EventFormat.ONLINE || event.format === EventFormat.HYBRID ? [{
        code: 'ONLINE_ACCESS' as const,
        label: 'Acesso online do participante',
        ready: onlineAccessReady,
        required: true,
      }] : []),
      {
        code: 'SHORT_DESCRIPTION',
        label: 'Descrição curta',
        ready: Boolean(publication?.shortDescription?.trim()),
        required: true,
      },
      {
        code: 'PUBLIC_MEDIA',
        label: 'Logo ou capa do evento',
        ready: hasPublicMedia,
        required: true,
      },
      {
        code: 'REGISTRATION_TERMS',
        label: 'Termos de inscrição publicados',
        ready: readiness.registrationTermsReady,
        required: true,
      },
      ...(event.registrationMode === RegistrationMode.PAID ? [{
        code: 'FINANCIAL_RESPONSIBILITY' as const,
        label: 'Responsável financeiro e dados PF/PJ vigentes',
        ready: readiness.financialReady,
        required: true,
      }] : []),
      {
        code: 'PUBLIC_CONTACT',
        label: 'Contato público',
        ready: hasPublicContact,
        required: false,
      },
      {
        code: 'ACCESSIBILITY_SUMMARY',
        label: 'Informações públicas de acessibilidade',
        ready: Boolean(publication?.accessibilitySummary?.trim()),
        required: false,
      },
    ];
  }
}
