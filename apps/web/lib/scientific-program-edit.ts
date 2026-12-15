import { instantFromZonedDateTime, localDateTimeInputValue, zonedDateTimeInputValue } from './event-time-zone';

export type EditableProgramActivity = {
  id: string;
  title: string;
  activityType: string;
  startAt: string;
  endAt: string;
  spaceId: string | null;
};

export function programActivityEditForm(activity: EditableProgramActivity, timeZone?: string) {
  const inputValue = (value: string) => timeZone
    ? zonedDateTimeInputValue(new Date(value), timeZone)
    : localDateTimeInputValue(value);
  return {
    title: activity.title,
    activityType: activity.activityType,
    startAt: inputValue(activity.startAt),
    endAt: inputValue(activity.endAt),
    spaceId: activity.spaceId ?? '',
  };
}

export type ProgramActivityEditForm = ReturnType<typeof programActivityEditForm>;

/** Send only changes; preserve original instants (including fractions) on no-op. */
export function programActivityEditPatch(activity: EditableProgramActivity, form: ProgramActivityEditForm, timeZone?: string) {
  const original = programActivityEditForm(activity, timeZone);
  const instant = (value: string, previous: string, displayed: string) => {
    if (value === displayed) return previous;
    const parsed = timeZone ? instantFromZonedDateTime(value, timeZone) : new Date(value);
    if (!parsed || !Number.isFinite(parsed.getTime()) || (!timeZone && localDateTimeInputValue(parsed.toISOString()) !== value)) {
      throw new Error('Informe datas e horários válidos para o início e o término da atividade.');
    }
    return parsed.toISOString();
  };
  const startAt = instant(form.startAt, activity.startAt, original.startAt);
  const endAt = instant(form.endAt, activity.endAt, original.endAt);
  if (new Date(endAt) <= new Date(startAt)) throw new Error('O término da atividade deve ser posterior ao início.');
  if (!form.title.trim() || !form.activityType.trim()) throw new Error('Informe o título e o tipo da atividade.');
  if (activity.spaceId && !form.spaceId) throw new Error('Escolha um espaço para substituir o espaço atual.');

  return {
    ...(form.title.trim() !== activity.title ? { title: form.title.trim() } : {}),
    ...(form.activityType.trim() !== activity.activityType ? { activityType: form.activityType.trim() } : {}),
    ...(startAt !== activity.startAt ? { startAt } : {}),
    ...(endAt !== activity.endAt ? { endAt } : {}),
    ...(form.spaceId !== original.spaceId ? { spaceId: form.spaceId } : {}),
  };
}
