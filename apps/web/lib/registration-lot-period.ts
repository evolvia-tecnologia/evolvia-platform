/** Encerramento sugerido para um lote novo: sete dias, limitado ao fim do evento. */
export function defaultLotEnd(startsAt: Date, eventEndDate?: string | null): Date {
  const endsAt = new Date(startsAt);
  endsAt.setDate(endsAt.getDate() + 7);
  const eventEnd = eventEndDate ? Date.parse(eventEndDate) : Number.NaN;
  if (Number.isFinite(eventEnd) && eventEnd > startsAt.getTime() && eventEnd < endsAt.getTime()) {
    return new Date(eventEnd);
  }
  return endsAt;
}
