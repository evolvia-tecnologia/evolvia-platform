import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthorizationService } from './authorization.service';
import { EVENT_EDITOR_ROLES } from './membership-policy';
import { readRegistrationEmail } from './registration-confirmation-mail.policy';
import { PrismaService } from './prisma.service';
import { COMMUNICATION_SCIENTIFIC_STATUSES, communicationAudienceInput, uniqueCommunicationContacts, hasCommunicationOptIn } from './event-communication-audience.policy';
import { COMMUNICATION_CONSENT_PURPOSES, selectAuthorizedAuthorRecipients } from './event-communication-consent.policy';
import { eventReportDay, reportingTimeZone } from './post-event-report-policy';

const LIMITE_AVISO_OPERACIONAL = 40;

/**
 * Finalidade unica do consentimento de autores. Vem da politica, e nao de um
 * literal solto, para que banco, decisao e selecao nao possam divergir.
 */
const FINALIDADE_AUTORES = COMMUNICATION_CONSENT_PURPOSES[0];

@Injectable()
export class EventCommunicationAudienceService {
  constructor(private readonly prisma: PrismaService, private readonly authorization: AuthorizationService) {}
  private async scope(userId: string, eventId: string) {
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, select: { id: true, organizationId: true } });
    if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
    await this.authorization.requireRole(userId, event.organizationId, EVENT_EDITOR_ROLES);
    return { eventId: event.id, organizationId: event.organizationId };
  }
  async categories(userId: string, eventId: string) {
    const scope = await this.scope(userId, eventId);
    // Includes inactive categories: existing registrations may still belong to them.
    return this.prisma.eventRegistrationCategory.findMany({ where: scope, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  }
  // Server-side complete audience snapshot for durable outbox preparation. Never
  // expose this full contact list through a public controller.
  // `lockedIds` sao as linhas que o chamador JA travou na propria transacao, e
  // o significado segue o publico: inscricoes em `CONFIRMED_REGISTRATIONS`,
  // TITULARES nos publicos de autor. Um parametro so, posicional, para que o
  // despacho use o mesmo mecanismo nos dois casos — e porque autor nao tem
  // inscricao para simular.
  async snapshot(userId: string, eventId: string, raw: unknown, consentOnly = false,
    transaction?: Prisma.TransactionClient, lockedIds?: readonly string[]) {
    const client = transaction ?? this.prisma;
    const scope = transaction ? await (async () => {
      const event = await transaction.event.findUnique({ where: { id: eventId }, select: { id: true, organizationId: true } });
      if (!event?.organizationId) throw new NotFoundException('Evento não encontrado.');
      const member = await transaction.organizationMembership.findFirst({ where: {
        organizationId: event.organizationId, userId, status: 'ACTIVE',
        organization: { status: 'ACTIVE' }, role: { in: [...EVENT_EDITOR_ROLES] },
      }, select: { id: true } });
      if (!member) throw new NotFoundException('Evento não encontrado.');
      return { eventId: event.id, organizationId: event.organizationId };
    })() : await this.scope(userId, eventId);
    let input;
    try { input = communicationAudienceInput(raw); } catch (error) { throw new BadRequestException((error as Error).message); }
    if (input.audience !== 'CONFIRMED_REGISTRATIONS') {
      // DESPACHO DE AUTORES: a recusa cega saiu, e no lugar dela entrou a
      // conferencia. O que autoriza nao e a autoria — e um registro de
      // consentimento que case titular, organizacao, evento e finalidade, com
      // procedencia declarada e sem revogacao. Autoria nao e consentimento,
      // ter e-mail nao e consentimento, participar do evento nao e
      // consentimento; sem registro, nega.
      //
      // A previa (`consentOnly` falso) continua EXATAMENTE como estava, com a
      // consulta e a projecao de antes: ela existe para o operador ver quem
      // sao os autores, e nunca autorizou envio.
      if (consentOnly) {
        const autorias = await client.scientificSubmissionAuthor.findMany({
          where: { ...scope, ...(input.audience === 'CORRESPONDING_AUTHORS' ? { isCorresponding: true } : {}),
            submission: { is: { ...scope, submittedAt: { not: null }, status: input.submissionStatus === 'ALL' ? { in: [...COMMUNICATION_SCIENTIFIC_STATUSES] } : input.submissionStatus } },
            person: { is: { ...scope, status: 'ACTIVE' } },
            // Consultar toda a audiência: um cotitular novo pode compartilhar o endereço.
          },
          select: { personId: true, nameSnapshot: true, person: { select: { name: true, email: true } } },
          orderBy: { id: 'asc' }, take: 5001,
        });
        if (autorias.length > 5000) throw new ConflictException('Este lote suporta até 5000 autorias científicas. Restrinja a situação científica. Nenhuma lista parcial foi gerada.');
        const consentimentos = await client.eventAuthorCommunicationConsent.findMany({
          where: { ...scope, purpose: FINALIDADE_AUTORES },
          select: {
            organizationId: true, eventId: true, personId: true, purpose: true,
            grantedAt: true, revokedAt: true, expiresAt: true, source: true,
          },
          take: 5001,
        });
        if (consentimentos.length > 5000) throw new ConflictException('Este evento tem mais de 5000 consentimentos de autor. Nenhuma lista parcial foi gerada.');
        const selecao = selectAuthorizedAuthorRecipients(
          autorias.map(autoria => ({
            ...scope, personId: autoria.personId,
            nome: autoria.nameSnapshot ?? autoria.person.name, email: autoria.person.email,
          })),
          consentimentos, scope, FINALIDADE_AUTORES, new Date(),
        );
        // A identidade que o despacho vai travar e RECONFERIR e o titular, nao
        // uma inscricao inventada para ele.
        const travados = lockedIds ? new Set(lockedIds) : null;
        const recipients = selecao.recipients.filter(destinatario =>
          !travados || (destinatario.personIds.length > 0 && destinatario.personIds.every(id => travados.has(id))));
        const personIdsByEmail = new Map<string, string[]>();
        for (const destinatario of recipients) personIdsByEmail.set(destinatario.email, [...destinatario.personIds]);
        return { eventId, audience: input.audience, filters: input,
          contacts: recipients.map(destinatario => ({ name: destinatario.name, email: destinatario.email })),
          personIdsByEmail, matchedAuthors: autorias.length, matchedRegistrations: 0,
          missingEmail: selecao.excludedByReason.email_ausente_ou_invalido,
          duplicates: selecao.duplicates, excludedByReason: selecao.excludedByReason };
      }
      const rows = await client.scientificSubmissionAuthor.findMany({
        where: { ...scope, ...(input.audience === 'CORRESPONDING_AUTHORS' ? { isCorresponding: true } : {}),
          submission: { is: { ...scope, submittedAt: { not: null }, status: input.submissionStatus === 'ALL' ? { in: [...COMMUNICATION_SCIENTIFIC_STATUSES] } : input.submissionStatus } },
          person: { is: { ...scope, status: 'ACTIVE' } },
        },
        select: { nameSnapshot: true, person: { select: { name: true, email: true } } },
        orderBy: { id: 'asc' }, take: 5001,
      });
      if (rows.length > 5000) throw new ConflictException('Esta prévia suporta até 5000 autorias científicas. Restrinja a situação científica. Nenhuma lista parcial foi gerada.');
      const { contacts, missingEmail, duplicates } = uniqueCommunicationContacts(rows.map(row => ({ registrationData: { full_name: row.nameSnapshot ?? row.person.name, email: row.person.email } })));
      return { eventId, audience: input.audience, filters: input, contacts, matchedAuthors: rows.length, matchedRegistrations: 0, missingEmail, duplicates };
    }
    if (input.categoryIds.length) {
      const categories = await client.eventRegistrationCategory.count({ where: { ...scope, id: { in: input.categoryIds } } });
      if (categories !== input.categoryIds.length) throw new BadRequestException('Uma categoria selecionada não pertence a este evento.');
    }
    // Compra múltipla (#471) guarda o pagamento no pedido, não no checkout
    // individual da reserva. Uma vaga gratuita no mesmo pedido NÃO é "PAID".
    // O escopo deve acompanhar cada relação para impedir cruzamento de tenants.
    const paidCheckout = { ...scope, status: 'PAID' as const, paidAt: { not: null }, amountCents: { gt: 0 } };
    const payment: Prisma.EventRegistrationReservationWhereInput = input.payment === 'PAID'
      ? {
          finalPriceCents: { gt: 0 },
          OR: [
            { checkout: { is: paidCheckout } },
            { orderEntry: { is: {
              ...scope,
              finalPriceCents: { gt: 0 },
              order: { is: { ...scope, checkout: { is: paidCheckout } } },
            } } },
          ],
        }
      : input.payment === 'ZERO' ? { finalPriceCents: 0 } : {};
    const filters: Prisma.EventRegistrationReservationWhereInput[] = [];
    if (input.payment !== 'ALL') filters.push(payment);
    if (input.categoryIds.length) filters.push({ categoryId: { in: input.categoryIds } });
    const operational = Boolean(input.registrationProtocol || input.registrationPresence || input.registrationScientificResult);
    const operationalFilters: Prisma.EventRegistrationReservationWhereInput[] = [];
    if (input.registrationProtocol) operationalFilters.push({ protocol: input.registrationProtocol });
    if (input.registrationScientificResult) {
      operationalFilters.push({ authorSubmissions: { some: { ...scope, status: input.registrationScientificResult } } });
    }
    if (input.registrationPresence) {
      if (!input.presenceDay) {
        const event = await client.event.findFirst({
          where: { id: scope.eventId, organizationId: scope.organizationId },
          select: { timeZone: true },
        });
        if (!event) throw new NotFoundException('Evento não encontrado.');
        input = { ...input, presenceDay: eventReportDay(new Date(), reportingTimeZone(event.timeZone)) };
      }
      const presence = { ...scope, day: new Date(input.presenceDay + 'T00:00:00.000Z'), reversedAt: null };
      operationalFilters.push({ dayPresences: input.registrationPresence === 'PRESENT'
        ? { some: presence } : { none: presence } });
    }
    const predicates = input.filterMode === 'OR' && filters.length > 1 ? [{ OR: filters }] : filters;
    const rows = await client.eventRegistrationReservation.findMany({
      where: { AND: [scope, { status: 'CONFIRMED' }, ...predicates, ...operationalFilters, ...(lockedIds ? [{ id: { in: [...lockedIds] } }] : [])] },
      select: { id: true, registrationData: true }, orderBy: { id: 'asc' }, take: 5001,
    });
    if (rows.length > 5000) throw new ConflictException('Esta prévia suporta até 5000 inscrições. Selecione categorias para reduzir o público. Nenhuma lista parcial foi gerada.');
    if (operational && consentOnly && rows.length > LIMITE_AVISO_OPERACIONAL) {
      throw new ConflictException('Restrinja o aviso operacional a 40 inscrições confirmadas.');
    }
    const eligible = consentOnly ? rows.filter(row => hasCommunicationOptIn(row.registrationData)) : rows;
    const { contacts: listed, missingEmail, duplicates: initialDuplicates } = uniqueCommunicationContacts(eligible);
    // The outbox indexes canonical lowercase addresses; deduplicate on that
    // exact same representation before createMany, including historic mixed-case emails.
    const seenEmails = new Set<string>();
    const contacts: typeof listed = [];
    let foldedDuplicates = 0;
    for (const contact of listed) {
      const email = contact.email.trim().toLowerCase();
      if (seenEmails.has(email)) { foldedDuplicates++; continue; }
      seenEmails.add(email);
      contacts.push({ ...contact, email });
    }
    const registrationIdsByEmail = new Map<string, string[]>();
    if (consentOnly) for (const row of eligible) {
      const email = readRegistrationEmail(row.registrationData);
      if (!email) continue;
      const key = email.trim().toLowerCase();
      const ids = registrationIdsByEmail.get(key) ?? [];
      ids.push(row.id);
      registrationIdsByEmail.set(key, ids);
    }
    return { eventId, audience: 'CONFIRMED_REGISTRATIONS', filters: input, contacts, registrationIdsByEmail,
      matchedRegistrations: rows.length, missingEmail,
      duplicates: initialDuplicates + foldedDuplicates, excludedWithoutConsent: rows.length - eligible.length };
  }

  async preview(userId: string, eventId: string, raw: unknown) {
    const { contacts, registrationIdsByEmail: _internalIds, ...summary } = await this.snapshot(userId, eventId, raw);
    const { registrationProtocol, ...publicFilters } = summary.filters;
    const page = publicFilters.page;
    const redacted = Boolean(registrationProtocol || publicFilters.registrationPresence || publicFilters.registrationScientificResult);
    return { ...summary, filters: publicFilters, total: contacts.length, page, pageSize: 50,
      ...(redacted ? { redacted: true, items: [] } : { items: contacts.slice((page - 1) * 50, page * 50) }),
      sendingAvailable: false };
  }
}
