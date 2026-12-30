import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EventStatus, Prisma, RegistrationTermsDocumentState } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthorizationService } from './authorization.service';
import { EventMutationPolicy } from './event-mutation-policy.service';
import { EVENT_EDITOR_ROLES } from './membership-policy';
import { PrismaService } from './prisma.service';
import { validateRegistrationTermsPdf } from './registration-terms-document.policy';
import { RegistrationTermsDocumentStorage } from './registration-terms-document.storage';

export type RegistrationTermsSummary = {
  fileName: string;
  byteSize: number;
  version: number;
  available: boolean;
};

const PUBLIC_TERMS_HEADERS = {
  'Content-Type': 'application/pdf',
  'Content-Disposition': 'inline; filename="termos-de-inscricao.pdf"',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
} as const;

@Injectable()
export class RegistrationTermsDocumentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly mutationPolicy: EventMutationPolicy,
    private readonly storage: RegistrationTermsDocumentStorage,
  ) {}

  async current(organizationId: string, eventId: string): Promise<RegistrationTermsSummary | null> {
    const document = await this.prisma.eventRegistrationTermsDocument.findFirst({
      where: { organizationId, eventId, state: RegistrationTermsDocumentState.ACTIVE },
      select: { fileName: true, byteSize: true, version: true, storageKey: true },
    });
    if (!document) return null;
    return {
      fileName: document.fileName,
      byteSize: document.byteSize,
      version: document.version,
      available: await this.storage.exists(document.storageKey),
    };
  }

  async activeFileAvailable(organizationId: string, eventId: string): Promise<boolean> {
    const document = await this.prisma.eventRegistrationTermsDocument.findFirst({
      where: { organizationId, eventId, state: RegistrationTermsDocumentState.ACTIVE },
      select: { storageKey: true },
    });
    return Boolean(document && await this.storage.exists(document.storageKey));
  }

  async attach(userId: string, eventId: string, input: unknown) {
    const event = await this.requireEvent(userId, eventId);
    let validated: ReturnType<typeof validateRegistrationTermsPdf>;
    try { validated = validateRegistrationTermsPdf(input as { contentBase64?: string; fileName?: string }); }
    catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Anexe o PDF dos termos de inscrição e da Política de Privacidade.');
    }
    const existing = await this.prisma.eventRegistrationTermsDocument.findFirst({
      where: { eventId: event.id, organizationId: event.organizationId! },
      orderBy: { version: 'desc' },
      select: { id: true, storageKey: true, version: true, checksumSha256: true, state: true },
    });
    const restoring = this.canRestore(event.status, existing, validated.checksumSha256);
    if (!restoring) this.assertAttachable(event.status, existing !== null);
    const documentId = randomUUID();
    const storageKey = `${event.organizationId}/${event.id}/${documentId}.pdf`;
    // Never overwrite the active published PDF before PostgreSQL commits. A
    // restoration gets a fresh immutable storage key; the previous blob remains
    // intact if the transaction, audit, or concurrent-state check fails.
    await this.storage.write(storageKey, validated.bytes);
    try {
      const summary = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string; status: EventStatus }>>`SELECT "id", "status" FROM "Event" WHERE "id" = ${event.id} AND "organizationId" = ${event.organizationId} FOR UPDATE`;
        if (!locked[0]) throw new NotFoundException('Evento não encontrado.');
        const latest = await tx.eventRegistrationTermsDocument.findFirst({
          where: { eventId: event.id, organizationId: event.organizationId! },
          orderBy: { version: 'desc' },
          select: { id: true, storageKey: true, version: true, checksumSha256: true, state: true, fileName: true, byteSize: true },
        });
        if (restoring && latest && latest.id === existing?.id && latest.storageKey === existing.storageKey
          && this.canRestore(locked[0].status, latest, validated.checksumSha256)) {
          // The metadata swap is atomic with the audit. On rollback the old
          // key continues to point to the original bytes; only the new blob
          // is eligible for cleanup.
          const swapped = await tx.eventRegistrationTermsDocument.updateMany({
            where: {
              id: latest.id,
              eventId: event.id,
              organizationId: event.organizationId!,
              storageKey: latest.storageKey,
              state: RegistrationTermsDocumentState.ACTIVE,
              checksumSha256: validated.checksumSha256,
            },
            data: { storageKey },
          });
          if (swapped.count !== 1) throw new ConflictException('Os termos mudaram durante a recuperação. Recarregue e tente novamente.');
          await tx.auditLog.create({ data: {
            organizationId: event.organizationId!, eventId: event.id, actorUserId: userId,
            action: 'registration.terms_document_restored', entityType: 'EventRegistrationTermsDocument',
            entityId: latest.id, metadata: { version: latest.version } as Prisma.InputJsonObject,
          } });
          return { fileName: latest.fileName, byteSize: latest.byteSize, version: latest.version, available: true };
        }
        if (restoring) throw new ConflictException('Os termos mudaram durante a recuperação. Recarregue e tente novamente.');
        this.assertAttachable(locked[0].status, latest !== null);
        await tx.eventRegistrationTermsDocument.updateMany({
          where: { eventId: event.id, organizationId: event.organizationId!, state: RegistrationTermsDocumentState.ACTIVE },
          data: { state: RegistrationTermsDocumentState.REPLACED, replacedAt: new Date() },
        });
        const created = await tx.eventRegistrationTermsDocument.create({
          data: {
            id: documentId,
            organizationId: event.organizationId!,
            eventId: event.id,
            storageKey,
            fileName: validated.fileName,
            byteSize: validated.bytes.length,
            checksumSha256: validated.checksumSha256,
            version: (latest?.version ?? 0) + 1,
            createdByUserId: userId,
          },
          select: { fileName: true, byteSize: true, version: true, checksumSha256: true },
        });
        await tx.auditLog.create({
          data: {
            organizationId: event.organizationId!,
            eventId: event.id,
            actorUserId: userId,
            action: 'registration.terms_document_attached',
            entityType: 'EventRegistrationTermsDocument',
            entityId: documentId,
            metadata: { version: created.version, byteSize: created.byteSize, checksumSha256: created.checksumSha256 } as Prisma.InputJsonObject,
          },
        });
        return { fileName: created.fileName, byteSize: created.byteSize, version: created.version, available: true };
      });
      return summary;
    } catch (error) {
      await this.storage.rollbackNewWrite(storageKey);
      throw error;
    }
  }

  async readForOrganizer(userId: string, eventId: string) {
    const event = await this.requireEvent(userId, eventId);
    return this.readActive(event.organizationId!, event.id);
  }

  async readPublic(slug: string) {
    const event = await this.prisma.event.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      select: { id: true, organizationId: true, status: true },
    });
    if (!event?.organizationId || event.status !== EventStatus.PUBLISHED) {
      throw new NotFoundException('Documento dos termos não encontrado.');
    }
    return this.readActive(event.organizationId, event.id);
  }

  headers() {
    return PUBLIC_TERMS_HEADERS;
  }

  private async readActive(organizationId: string, eventId: string) {
    const document = await this.prisma.eventRegistrationTermsDocument.findFirst({
      where: { organizationId, eventId, state: RegistrationTermsDocumentState.ACTIVE },
      select: { storageKey: true },
    });
    if (!document) throw new NotFoundException('Documento dos termos não encontrado.');
    const bytes = await this.storage.read(document.storageKey);
    return { bytes };
  }

  private async requireEvent(userId: string, eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
    await this.authorization.requireRole(userId, event.organizationId, EVENT_EDITOR_ROLES);
    return event;
  }

  private canRestore(
    status: EventStatus,
    document: { state: RegistrationTermsDocumentState; checksumSha256: string } | null,
    checksum: string,
  ): boolean {
    return (status === EventStatus.PUBLISHED || status === EventStatus.READY_TO_PUBLISH || status === EventStatus.HOMOLOGATION)
      && document?.state === RegistrationTermsDocumentState.ACTIVE && document.checksumSha256 === checksum;
  }

  private assertAttachable(status: EventStatus, hasDocument: boolean): void {
    if (status === EventStatus.DRAFT || status === EventStatus.SETUP) {
      this.mutationPolicy.assertFoundationMutable(status);
      return;
    }
    // Recupera somente o primeiro documento ausente; não altera termos já aceitos.
    if (!hasDocument && (
      status === EventStatus.HOMOLOGATION ||
      status === EventStatus.READY_TO_PUBLISH ||
      status === EventStatus.PUBLISHED
    )) return;
    throw new ConflictException({
      code: 'INVALID_EVENT_STATE',
      message: 'Os termos existentes não podem ser substituídos após a homologação. Eventos encerrados não recebem novos termos.',
      context: { eventStatus: status },
    });
  }
}

