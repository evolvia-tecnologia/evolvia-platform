type Ref<T> = { current: T };
type SaveState = 'saving' | 'saved' | 'error';

export type WizardSaveContext<T, P> = {
  queue: Ref<Promise<void>>;
  savedStep: Ref<string>;
  /** Incrementado em 409 para invalidar snapshots já enfileirados antes da recuperação. */
  conflictEpoch?: Ref<number>;
  getDirty: () => boolean;
  currentDraft: () => T;
  request: (step: string, snapshot: T) => Promise<P>;
  applyPayload: (payload: P, overwrite: boolean, markSaved?: boolean) => void;
  setDirty: (dirty: boolean) => void;
  setSaveState: (state: SaveState) => void;
  isConflict: (reason: unknown) => boolean;
  recoverLatest: () => Promise<void>;
  datesConfirmed?: (snapshot: T, payload: P) => boolean;
  rejectionOf?: (snapshot: T, payload: P) => string | null;
  resume?: () => void;
};

function sameInstant(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): unknown => {
    if (value == null) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    return value;
  };
  const a = normalize(left);
  const b = normalize(right);
  if (a == null && b == null) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return a === b;
  const parsedLeft = Date.parse(a);
  const parsedRight = Date.parse(b);
  if (Number.isNaN(parsedLeft) || Number.isNaN(parsedRight)) return a === b;
  return parsedLeft === parsedRight;
}

/** Mesma normalização do servidor em `event-schedule-policy` (trim + colapsar espaços). */
export function canonicalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/gu, ' ');
  return normalized === '' ? null : normalized;
}

/** O local só está confirmado quando o texto limpo e a pendência coincidem. */
export function wizardVenueConfirmed(
  snapshot: { venue?: string | null; venuePending?: boolean | null },
  answers: { venue?: string | null; venuePending?: boolean | null } | null | undefined,
): boolean {
  const server = answers ?? {};
  return canonicalText(snapshot.venue) === canonicalText(server.venue)
    && (snapshot.venuePending === true) === (server.venuePending === true);
}

/** Recusa o primeiro campo do rascunho que o servidor não confirmou. */
export function wizardScheduleRejection(
  snapshot: {
    startDate?: string | null;
    endDate?: string | null;
    timeZone?: string | null;
    venue?: string | null;
    venuePending?: boolean | null;
  },
  answers: {
    startDate?: string | null;
    endDate?: string | null;
    timeZone?: string | null;
    venue?: string | null;
    venuePending?: boolean | null;
  } | null | undefined,
): string | null {
  if (!wizardDatesConfirmed(snapshot, answers)) {
    return 'O servidor manteve a data anterior. A alteração desta tela não foi gravada.';
  }
  if (!wizardVenueConfirmed(snapshot, answers)) {
    return 'O servidor manteve o local anterior. A alteração desta tela não foi gravada.';
  }
  return null;
}

/** A data só está confirmada quando o servidor devolve o mesmo instante e o mesmo fuso. */
export function wizardDatesConfirmed(
  snapshot: { startDate?: string | null; endDate?: string | null; timeZone?: string | null },
  answers: { startDate?: string | null; endDate?: string | null; timeZone?: string | null } | null | undefined,
): boolean {
  const server = answers ?? {};
  const zone = (value: string | null | undefined) => value ?? '';
  return sameInstant(snapshot.startDate ?? null, server.startDate ?? null)
    && sameInstant(snapshot.endDate ?? null, server.endDate ?? null)
    && zone(snapshot.timeZone) === zone(server.timeZone);
}

const EXIT_SAVE_ATTEMPTS = 3;

/** Sai só quando o rascunho enviado ainda é o rascunho visível depois da resposta. */
export async function saveCurrentDraftBeforeExit<T>(input: {
  currentDraft: () => T;
  save: (snapshot: T) => Promise<void>;
  maxAttempts?: number;
}): Promise<void> {
  const maxAttempts = input.maxAttempts ?? EXIT_SAVE_ATTEMPTS;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const snapshot = input.currentDraft();
    const snapshotJson = JSON.stringify(snapshot);
    await input.save(snapshot);
    if (JSON.stringify(input.currentDraft()) === snapshotJson) return;
  }
  throw new Error('O rascunho mudou durante o salvamento. Confira os valores e tente de novo.');
}

/** A saída só segue depois de um salvamento aceito. A falha permanece nesta tela. */
export function wizardBlockedExitMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return 'Não foi possível salvar. Os valores desta tela foram mantidos.';
}

/** “Tudo salvo” só com evento existente, rascunho limpo e sem erro. */
export function wizardSaveLabel(input: { hasEvent: boolean; saveState: string; dirty: boolean }): string {
  if (!input.hasEvent) return 'Rascunho local';
  if (input.saveState === 'saving') return 'Salvando…';
  if (input.saveState === 'error' || input.dirty) return 'Não salvo';
  return 'Tudo salvo';
}

export type QueueWizardSaveOptions = {
  /** Autosave usa retentativa via resume; saída/salvar explícito deixa o laço como único dono. */
  resumeOnStale?: boolean;
};

// Compartilhado pelo Wizard e pelos testes, sem dependência do ciclo de renderização.
export function queueWizardSave<T, P>(
  targetStep: string,
  snapshot: T,
  context: WizardSaveContext<T, P>,
  options?: QueueWizardSaveOptions,
): Promise<void> {
  const resumeOnStale = options?.resumeOnStale !== false;
  const snapshotJson = JSON.stringify(snapshot);
  const epochAtEnqueue = context.conflictEpoch?.current ?? 0;
  const operation = context.queue.current.then(async () => {
    // Snapshot enfileirado antes de um 409 não pode gravar após a recuperação.
    if ((context.conflictEpoch?.current ?? 0) !== epochAtEnqueue) return;
    if (!context.getDirty() && context.savedStep.current === targetStep) return;
    context.setSaveState('saving');
    try {
      const payload = await context.request(targetStep, snapshot);
      if ((context.conflictEpoch?.current ?? 0) !== epochAtEnqueue) return;
      const stillCurrent = JSON.stringify(context.currentDraft()) === snapshotJson;
      const rejection = context.rejectionOf
        ? context.rejectionOf(snapshot, payload)
        : context.datesConfirmed && !context.datesConfirmed(snapshot, payload)
          ? 'O servidor manteve a data anterior. A alteração desta tela não foi gravada.'
          : null;
      if (rejection) {
        // Metadados (revisão) sem sobrescrever o rascunho. Recusa só se o snapshot
        // ainda estiver visível; resposta obsoleta deixa o próximo salvamento seguir.
        context.applyPayload(payload, false, false);
        context.setDirty(true);
        if (stillCurrent) {
          context.setSaveState('error');
          throw new Error(rejection);
        }
        if (resumeOnStale) context.resume?.();
        return;
      }
      const isNavigating = targetStep !== context.savedStep.current;
      // Mesmo passo preserva espaços em edição; navegação recebe a versão canônica.
      context.applyPayload(payload, stillCurrent && isNavigating, false);
      context.savedStep.current = targetStep;
      context.setDirty(!stillCurrent);
      if (stillCurrent) context.setSaveState('saved');
      else if (resumeOnStale) context.resume?.();
    } catch (reason) {
      context.setSaveState('error');
      if (context.isConflict(reason)) {
        if (context.conflictEpoch) context.conflictEpoch.current += 1;
        await context.recoverLatest();
        throw new Error('O rascunho foi alterado em outra sessão. Confira a versão mais recente antes de continuar.');
      }
      throw reason;
    }
  });
  // Uma falha continua visível ao chamador sem inutilizar a fila seguinte.
  context.queue.current = operation.catch(() => undefined);
  return operation;
}
