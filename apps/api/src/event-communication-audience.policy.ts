import { readRegistrationEmail } from './registration-confirmation-mail.policy';

export const COMMUNICATION_SCIENTIFIC_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED', 'ACCEPTED_WITH_CHANGES'] as const;


export function communicationAudienceInput(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Informe os filtros de destinatários.');
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).some(key => !['categoryIds', 'payment', 'page', 'audience', 'submissionStatus', 'filterMode', 'registrationProtocol', 'registrationPresence', 'presenceDay', 'registrationScientificResult'].includes(key))) throw new Error('Filtro de destinatários desconhecido.');
  const audience = row.audience ?? 'CONFIRMED_REGISTRATIONS';
  if (audience !== 'CONFIRMED_REGISTRATIONS' && audience !== 'CORRESPONDING_AUTHORS' && audience !== 'ALL_SCIENTIFIC_AUTHORS') throw new Error('Público inválido.');
  const requestedMode = row.filterMode;
  if (requestedMode !== undefined && requestedMode !== 'AND' && requestedMode !== 'OR') throw new Error('Combinação de filtros inválida.');
  const filterMode: 'AND' | 'OR' | undefined = requestedMode;
  if (audience !== 'CONFIRMED_REGISTRATIONS' && filterMode === 'OR') throw new Error('A combinação OU só se aplica aos inscritos.');
  const submissionStatus = row.submissionStatus ?? 'ALL';
  if (typeof submissionStatus !== 'string' || (submissionStatus !== 'ALL' && !COMMUNICATION_SCIENTIFIC_STATUSES.some(status => status === submissionStatus))) throw new Error('Situação científica inválida.');
  const categoryIds = row.categoryIds ?? [];
  if (!Array.isArray(categoryIds) || categoryIds.length > 50 || categoryIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/u.test(id))) throw new Error('Selecione até 50 categorias válidas.');
  const payment = row.payment ?? 'ALL';
  if (!['ALL', 'PAID', 'ZERO'].includes(String(payment)) || typeof payment !== 'string') throw new Error('Situação financeira inválida.');
  const registrationProtocol = row.registrationProtocol;
  if (registrationProtocol !== undefined && (typeof registrationProtocol !== 'string' || !/^EVO-[A-F0-9]{16}$/u.test(registrationProtocol))) {
    throw new Error('O protocolo da inscrição é inválido.');
  }
  const registrationPresence = row.registrationPresence;
  if (registrationPresence !== undefined && registrationPresence !== 'PRESENT' && registrationPresence !== 'ABSENT') {
    throw new Error('Filtro de presença inválido.');
  }
  const presenceDay = row.presenceDay;
  if (presenceDay !== undefined) {
    if (!registrationPresence || typeof presenceDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(presenceDay)) throw new Error('Data de presença inválida.');
    const day = new Date(presenceDay + 'T00:00:00.000Z');
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== presenceDay) throw new Error('Data de presença inválida.');
  }
  const registrationScientificResult = row.registrationScientificResult;
  if (registrationScientificResult !== undefined && registrationScientificResult !== 'ACCEPTED'
    && registrationScientificResult !== 'ACCEPTED_WITH_CHANGES' && registrationScientificResult !== 'REJECTED') {
    throw new Error('Resultado científico da inscrição inválido.');
  }
  if (audience !== 'CONFIRMED_REGISTRATIONS' && (registrationProtocol || registrationPresence || registrationScientificResult)) {
    throw new Error('Os filtros operacionais só se aplicam a inscrições confirmadas.');
  }
  const page = row.page ?? 1;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > 100) throw new Error('Página inválida.');
  if (audience !== 'CONFIRMED_REGISTRATIONS' && (categoryIds.length || payment !== 'ALL')) throw new Error('Categorias e pagamento não se aplicam aos autores.');
  if (audience === 'CONFIRMED_REGISTRATIONS' && submissionStatus !== 'ALL') throw new Error('Situação científica só se aplica aos autores.');
  return { audience, ...(filterMode === undefined ? {} : { filterMode }), submissionStatus: submissionStatus as 'ALL' | typeof COMMUNICATION_SCIENTIFIC_STATUSES[number], categoryIds: [...new Set(categoryIds)] as string[], payment: payment as 'ALL' | 'PAID' | 'ZERO', page,
    ...(registrationProtocol ? { registrationProtocol } : {}),
    ...(registrationPresence ? { registrationPresence } : {}),
    ...(typeof presenceDay === 'string' ? { presenceDay } : {}),
    ...(registrationScientificResult ? { registrationScientificResult: registrationScientificResult as 'ACCEPTED' | 'ACCEPTED_WITH_CHANGES' | 'REJECTED' } : {}),
  };
}

export function uniqueCommunicationContacts(rows: { registrationData: unknown }[]) {
  const seen = new Set<string>();
  const contacts: { name: string; email: string }[] = [];
  let missingEmail = 0, duplicates = 0;
  for (const row of rows) {
    const email = readRegistrationEmail(row.registrationData);
    if (!email || /[<>\u0000-\u001f\u007f]/u.test(email)) { missingEmail++; continue; }
    if (seen.has(email)) { duplicates++; continue; }
    seen.add(email);
    const data = row.registrationData as { full_name?: unknown };
    const name = typeof data.full_name === 'string' ? data.full_name.replace(/[<>\u0000-\u001f\u007f]/gu, '').trim().slice(0, 180) : '';
    contacts.push({ name: name || 'Nome não informado', email });
  }
  return { contacts, missingEmail, duplicates };
}

// Explicit event-specific opt-in. Missing, false or string values never authorize
// a bulk campaign (transactional confirmation/author notices use other policies).
export function hasCommunicationOptIn(registrationData: unknown): boolean {
  return Boolean(registrationData && typeof registrationData === 'object' && !Array.isArray(registrationData)
    && (registrationData as Record<string, unknown>).event_communications_consent === true);
}
