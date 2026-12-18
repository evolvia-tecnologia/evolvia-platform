'use client';

import Link from 'next/link';
import { queueWizardSave, saveCurrentDraftBeforeExit, wizardBlockedExitMessage, wizardSaveLabel, wizardScheduleRejection } from '../lib/event-wizard-save';
import {
  buildPublishedScheduleBody,
  isPublishedEventStatus,
  publishedScheduleRejection,
  publishedScheduleUnavailableMessage,
  type PublishedScheduleResponse,
} from '../lib/event-published-schedule';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api, ApiError, getToken } from '../lib/api';
import { EVENT_PROFILE_GROUPS } from '../lib/event-profile-catalog';
import { findEventProfileOption } from '../lib/event-profile-catalog';
import { canonicalEventDateInstant } from '../lib/event-time-zone';
import { PUBLIC_SUBJECT_AREAS, publicSubjectAreaLabel } from '../lib/public-discovery';

import { firstIncompleteWizardStep, nextWizardCompletion, openedWizardStep, showWizardCompletion, wizardStepIssues } from '../lib/event-wizard-validation';

type EventFormat = '' | 'IN_PERSON' | 'ONLINE' | 'HYBRID';
type RegistrationMode = '' | 'FREE' | 'PAID' | 'INVITATION';
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

type OrganizationMembership = {
  id: string;
  role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'OPERATOR' | 'VIEWER';
  organization: { id: string; name: string; slug: string; status: string };
};

type MeResponse = {
  id: string;
  name: string;
  email: string;
  memberships: OrganizationMembership[];
};

type WizardAnswers = {
  organizationId?: string;
  eventType?: string;
  format?: EventFormat;
  name?: string;
  startDate?: string | null;
  endDate?: string | null;
  timeZone?: string;
  datesPending?: boolean;
  estimatedAudience?: number | null;
  audiencePending?: boolean;
  venue?: string | null;
  venuePending?: boolean;
  registrationMode?: RegistrationMode;
  capabilities?: string[];
  capabilitiesCustomized?: boolean;
  subjectAreas?: string[];
};

type Capability = {
  code: string;
  label: string;
  shortLabel: string;
  description: string;
  value: string;
  category: string;
  required?: boolean;
  selected: boolean;
  recommended: boolean;
};

type WizardPayload = {
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
    organizationId: string;
    organization: { id: string; name: string; slug: string };
    updatedAt: string;
  };
  session: {
    id: string;
    currentStep: string;
    completionPercent: number;
    status: 'ACTIVE' | 'COMPLETED' | 'ABANDONED';
    revision: number;
    lastSavedAt: string;
  };
  answers: WizardAnswers;
  capabilityCatalog: Capability[];
};

type EventWizardProps = { eventId?: string };

const editorRoles = new Set(['OWNER', 'ADMIN', 'MANAGER']);

const steps = [
  { id: 'profile', label: 'Perfil', title: 'Que tipo de evento você está criando?', subtitle: 'Escolha o tipo mais próximo da sua realidade. A EVA usa essa resposta para preparar uma configuração inicial inteligente.' },
  { id: 'format', label: 'Formato', title: 'Como as pessoas participarão?', subtitle: 'Escolha a experiência principal. Tudo poderá ser refinado antes da publicação.' },
  { id: 'identity', label: 'Identidade', title: 'Dê identidade ao seu evento', subtitle: 'Um nome claro, uma previsão de data e uma noção de público já ajudam a EVA a orientar a operação.' },
  { id: 'location', label: 'Local', title: 'Onde a experiência acontecerá?', subtitle: 'Informe o local ou siga com essa definição pendente.' },
  { id: 'registration', label: 'Inscrição', title: 'Como o público participará?', subtitle: 'Essa escolha orienta a jornada de cadastro e as capacidades financeiras.' },
  { id: 'capabilities', label: 'Recursos', title: 'Sua estrutura inicial está pronta', subtitle: 'A EVA recomendou os recursos mais úteis para este perfil. Ajuste apenas o necessário.' },
  { id: 'review', label: 'Revisão', title: 'Revise a fundação do evento', subtitle: 'Nada será publicado agora. Você seguirá para o ambiente seguro de configuração.' },
] as const;

const initialDraft: WizardAnswers = {
  organizationId: '',
  eventType: '',
  format: '',
  name: '',
  startDate: null,
  endDate: null,
  timeZone: '',
  datesPending: false,
  estimatedAudience: null,
  audiencePending: false,
  venue: null,
  venuePending: false,
  registrationMode: '',
  capabilities: [],
  capabilitiesCustomized: false,
  subjectAreas: [],
};

const formatLabels: Record<string, string> = {
  IN_PERSON: 'Presencial',
  ONLINE: 'Online',
  HYBRID: 'Híbrido',
};

const timeZoneOptions = [
  ['America/Sao_Paulo', 'Brasília, São Paulo, Rio de Janeiro'],
  ['America/Manaus', 'Manaus'],
  ['America/Cuiaba', 'Cuiabá'],
  ['America/Rio_Branco', 'Rio Branco'],
  ['America/Noronha', 'Fernando de Noronha'],
  ['UTC', 'UTC — evento online internacional'],
] as const;

const timeZoneLabels = Object.fromEntries(timeZoneOptions);

const registrationLabels: Record<string, string> = {
  FREE: 'Gratuita',
  PAID: 'Paga',
  INVITATION: 'Somente convidados',
};

const WIZARD_REQUIRED_CAPABILITIES = {
  allProfiles: ['registration'],
  entertainment: ['access_control'],
} as const;

const ENTERTAINMENT_PROFILE_GROUP_ID = 'entertainment';

function getRequiredWizardCapabilities(eventType?: string): string[] {
  const required: string[] = [...WIZARD_REQUIRED_CAPABILITIES.allProfiles];
  const entertainment = EVENT_PROFILE_GROUPS.find((group) => group.id === ENTERTAINMENT_PROFILE_GROUP_ID);
  if (entertainment?.options.some((option) => option.value === eventType)) {
    required.push(...WIZARD_REQUIRED_CAPABILITIES.entertainment);
  }
  return required;
}

function isRequiredWizardCapability(code: string, eventType?: string): boolean {
  return getRequiredWizardCapabilities(eventType).includes(code);
}

function withRequiredCapabilities(answers: WizardAnswers, catalogItems: Capability[]): WizardAnswers {
  const required = getRequiredWizardCapabilities(answers.eventType);
  const selected = new Set(answers.capabilities ?? []);
  for (const code of required) selected.add(code);
  const capabilities = catalogItems.length > 0
    ? catalogItems.map((item) => item.code).filter((code) => selected.has(code))
    : [...selected];
  return { ...answers, capabilities };
}

function toDateInput(value?: string | null): string {
  return value ? value.slice(0, 10) : '';
}

function serialize(value: WizardAnswers): string {
  return JSON.stringify(value);
}

function formatAudience(value?: number | null): string {
  return value ? new Intl.NumberFormat('pt-BR').format(value) : 'Não informado';
}

export default function EventWizard({ eventId }: EventWizardProps) {
  const router = useRouter();
  const [currentEventId, setCurrentEventId] = useState(eventId ?? '');
  const [memberships, setMemberships] = useState<OrganizationMembership[]>([]);
  const [draft, setDraft] = useState<WizardAnswers>(initialDraft);
  const [catalog, setCatalog] = useState<Capability[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [revision, setRevision] = useState(1);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [dateNotice, setDateNotice] = useState('');
  const [venueNotice, setVenueNotice] = useState('');
  const [eventStatus, setEventStatus] = useState('');
  const [scheduleMotivo, setScheduleMotivo] = useState('');
  const eventStatusRef = useRef('');
  const eventUpdatedAtRef = useRef('');
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirtyState(value);
  }, []);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveGeneration, setSaveGeneration] = useState(0);
  const [error, setError] = useState('');

  const draftRef = useRef(draft);
  const savedDraftRef = useRef(draft);
  const savingAgendaRef = useRef(false);
  const catalogRef = useRef(catalog);
  const revisionRef = useRef(revision);
  const savedStepRef = useRef('profile');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const conflictEpochRef = useRef(0);
  const stepRequestApplied = useRef(false);
  const reviewingFoundation = useRef(false);

  useEffect(() => { draftRef.current = draft; }, [draft]);
  useEffect(() => { catalogRef.current = catalog; }, [catalog]);
  useEffect(() => { revisionRef.current = revision; }, [revision]);

  const editableMemberships = useMemo(
    () => memberships.filter((membership) => editorRoles.has(membership.role)),
    [memberships],
  );

  const applyPayload = useCallback((payload: WizardPayload, overwriteDraft = true, markSaved = true) => {
    setCurrentEventId(payload.event.id);
    setEventStatus(payload.event.status);
    eventStatusRef.current = payload.event.status;
    eventUpdatedAtRef.current = payload.event.updatedAt;
    setCatalog(payload.capabilityCatalog);
    setProgress(payload.session.completionPercent);
    setRevision(payload.session.revision);
    revisionRef.current = payload.session.revision;
    savedStepRef.current = payload.session.currentStep;
    savedDraftRef.current = { ...initialDraft, ...payload.answers };
    const index = steps.findIndex((step) => step.id === payload.session.currentStep);
    const stepIds = steps.map((step) => step.id);
    const currentStep = index >= 0 ? payload.session.currentStep : stepIds[0];
    const firstApply = !stepRequestApplied.current;
    const search = firstApply && typeof window !== 'undefined' ? window.location.search : null;
    const requested = search == null ? null : new URLSearchParams(search).get('step');
    if (firstApply && (
      (payload.event.status !== 'DRAFT' && payload.event.status !== 'SETUP')
      || (search != null && !showWizardCompletion('COMPLETED', search, false))
    )) reviewingFoundation.current = true;
    if (firstApply) stepRequestApplied.current = true;
    const opened = openedWizardStep(currentStep, requested, stepIds, payload.answers);
    const openedIndex = stepIds.indexOf(opened);
    if (openedIndex >= 0) setStepIndex(openedIndex);
    if (overwriteDraft) {
      const normalized = savedDraftRef.current;
      setDraft(normalized);
      draftRef.current = normalized;
      setDirty(false);
    }
    setCompleted((previous) => nextWizardCompletion(previous, firstApply, payload.session.status, search, reviewingFoundation.current));
    if (markSaved) setSaveState('saved');
  }, [setDirty]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }

    let active = true;
    async function load() {
      try {
        const me = await api<MeResponse>('/me');
        if (!active) return;
        setMemberships(me.memberships ?? []);

        if (eventId) {
          const payload = await api<WizardPayload>(`/event-wizard/${eventId}`);
          if (active) applyPayload(payload);
        } else {
          const restored = { ...initialDraft };
          const saved = localStorage.getItem('evolvia_wizard_prestart_v2');
          if (saved) {
            try {
              const parsed: unknown = JSON.parse(saved);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const previous = parsed as Record<string, unknown>;
                restored.organizationId = typeof previous.organizationId === 'string' ? previous.organizationId : '';
                restored.eventType = findEventProfileOption(previous.eventType)?.value ?? '';
              } else {
                localStorage.removeItem('evolvia_wizard_prestart_v2');
              }
            } catch {
              localStorage.removeItem('evolvia_wizard_prestart_v2');
            }
          }
          const editors = (me.memberships ?? []).filter((item) => editorRoles.has(item.role));
          if (!editors.some((item) => item.organization.id === restored.organizationId)) {
            restored.organizationId = editors[0]?.organization.id ?? '';
          }
          if (active) {
            setDraft(restored);
            draftRef.current = restored;
          }
        }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Não foi possível carregar o Wizard.');
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, [applyPayload, eventId, router]);

  useEffect(() => {
    if (!currentEventId && !loading) {
      localStorage.setItem('evolvia_wizard_prestart_v2', serialize(draft));
    }
  }, [currentEventId, draft, loading]);

  const update = useCallback(<K extends keyof WizardAnswers,>(key: K, value: WizardAnswers[K]) => {
    setDraft((current) => {
      const next = { ...current, [key]: value };
      draftRef.current = next;
      return next;
    });
    if (currentEventId) setDirty(true);
    setError('');
    setDateNotice('');
    setVenueNotice('');
  }, [currentEventId, setDirty]);

  const recoverLatest = useCallback(async () => {
    if (!currentEventId) return;
    const latest = await api<WizardPayload>(`/event-wizard/${currentEventId}`);
    applyPayload(latest);
    setError('O rascunho havia sido alterado em outra sessão. Carregamos a versão mais recente para evitar perda de dados.');
  }, [applyPayload, currentEventId]);

  const queueSave = useCallback((
    targetStep: string,
    snapshot = draftRef.current,
    options?: { resumeOnStale?: boolean },
  ) => {
    if (!currentEventId) return Promise.resolve();
    if (
      isPublishedEventStatus(eventStatusRef.current)
      && (savingAgendaRef.current || wizardScheduleRejection(snapshot, savedDraftRef.current))
    ) {
      return Promise.reject(new Error('Use Salvar datas ou Salvar local para confirmar a alteração de agenda.'));
    }
    return queueWizardSave(targetStep, snapshot, {
      queue: saveQueueRef,
      savedStep: savedStepRef,
      conflictEpoch: conflictEpochRef,
      getDirty: () => dirtyRef.current,
      currentDraft: () => draftRef.current,
      request: (currentStep, snapshot) => api<WizardPayload>(`/event-wizard/${currentEventId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          currentStep,
          answers: withRequiredCapabilities(snapshot, catalogRef.current),
          revision: revisionRef.current,
        }),
      }),
      applyPayload,
      setDirty,
      setSaveState,
      isConflict: (reason) => reason instanceof ApiError
        && reason.status === 409
        && reason.code === 'VERSION_CONFLICT',
      recoverLatest,
      rejectionOf: (snapshot, payload) => wizardScheduleRejection(snapshot, payload.answers),
      resume: () => setSaveGeneration((value) => value + 1),
    }, options);
  }, [applyPayload, currentEventId, recoverLatest, setDirty]);

  const hasPendingAgenda = isPublishedEventStatus(eventStatus)
    && Boolean(wizardScheduleRejection(draft, savedDraftRef.current));
  const editingExisting = eventStatus !== '' && eventStatus !== 'DRAFT' && eventStatus !== 'SETUP';

  useEffect(() => {
    if (!currentEventId || !dirty || loading || completed || hasPendingAgenda) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (savingAgendaRef.current) return;
      queueSave(steps[stepIndex].id).catch((reason) => {
        setError(reason instanceof Error ? reason.message : 'Não foi possível salvar automaticamente.');
      });
    }, 900);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [completed, currentEventId, dirty, hasPendingAgenda, loading, queueSave, saveGeneration, stepIndex]);

  function validationMessage(index: number): string {
    return wizardStepIssues(index, draftRef.current, getRequiredWizardCapabilities(draftRef.current.eventType)).join(' ');
  }

  function showValidation(index: number, issues: string[]) {
    setStepIndex(index);
    setError(issues.join(' '));
    requestAnimationFrame(() => document.getElementById('wizard-validation-error')?.focus());
  }

  async function startWizard() {
    const message = validationMessage(0);
    if (message) { setError(message); return; }
    setStarting(true);
    setError('');
    try {
      const payload = await api<WizardPayload>('/event-wizard/start', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: draft.organizationId,
          eventType: draft.eventType,
        }),
      });
      const saved = await api<WizardPayload>(`/event-wizard/${payload.event.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          currentStep: 'format',
          revision: payload.session.revision,
          answers: { ...payload.answers, subjectAreas: draftRef.current.subjectAreas ?? [] },
        }),
      });
      localStorage.removeItem('evolvia_wizard_prestart_v2');
      applyPayload(saved);
      router.replace(`/eventos/${payload.event.id}/configuracao`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar o evento.');
    } finally {
      setStarting(false);
    }
  }

  async function goTo(index: number) {
    if (!editingExisting && index > stepIndex) {
      const incomplete = firstIncompleteWizardStep(draftRef.current, stepIndex, getRequiredWizardCapabilities(draftRef.current.eventType));
      if (incomplete) { showValidation(incomplete.index, incomplete.issues); return; }
    }

    if (!currentEventId) {
      if (index > 0) await startWizard();
      return;
    }

    if (timerRef.current) clearTimeout(timerRef.current);
    const target = steps[index].id;
    try {
      await saveCurrentDraftBeforeExit({
        currentDraft: () => draftRef.current,
        save: (snapshot) => queueSave(target, snapshot, { resumeOnStale: false }),
      });
      setStepIndex(index);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar esta etapa.');
    }
  }

  async function finish() {
    if (editingExisting) {
      await saveAndExit();
      return;
    }
    const incomplete = firstIncompleteWizardStep(draftRef.current, 5, getRequiredWizardCapabilities(draftRef.current.eventType));
    if (incomplete) { showValidation(incomplete.index, incomplete.issues); return; }
    if (!currentEventId) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setFinishing(true);
    setError('');
    try {
      await saveQueueRef.current;
      const payload = await api<WizardPayload>(`/event-wizard/${currentEventId}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          currentStep: 'review',
          answers: withRequiredCapabilities(draftRef.current, catalogRef.current),
          revision: revisionRef.current,
        }),
      });
      applyPayload(payload);
      setCompleted(true);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) await recoverLatest();
      else setError(reason instanceof Error ? reason.message : 'Não foi possível concluir o evento.');
    } finally {
      setFinishing(false);
    }
  }

  async function savePublishedSchedule(kind: 'dates' | 'venue'): Promise<boolean> {
    if (!currentEventId || savingAgendaRef.current) return false;
    const snapshot = draftRef.current;
    const motivo = scheduleMotivo.trim();
    if (!motivo) {
      setError('Informe o motivo da alteração de agenda do evento publicado.');
      return false;
    }
    if (!eventUpdatedAtRef.current) {
      setError('Não foi possível confirmar a versão do evento. Recarregue a página antes de salvar.');
      return false;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    savingAgendaRef.current = true;
    setSaveState('saving');
    setError('');
    try {
      await saveQueueRef.current;
      const body = buildPublishedScheduleBody({
        expectedUpdatedAt: eventUpdatedAtRef.current,
        motivo,
        startDate: kind === 'dates' ? snapshot.startDate ?? null : undefined,
        endDate: kind === 'dates' ? snapshot.endDate ?? null : undefined,
        timeZone: kind === 'dates' ? snapshot.timeZone || null : undefined,
        venue: kind === 'venue' ? snapshot.venue ?? null : undefined,
        includeVenue: kind === 'venue',
      });
      const response = await api<PublishedScheduleResponse>(`/events/${currentEventId}/schedule`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      const rejection = publishedScheduleRejection(
        {
          startDate: kind === 'dates' ? snapshot.startDate : response.startDate,
          endDate: kind === 'dates' ? snapshot.endDate : response.endDate,
          timeZone: kind === 'dates' ? snapshot.timeZone : response.timeZone,
          venue: kind === 'venue' ? snapshot.venue : undefined,
        },
        response,
        { requireVenue: kind === 'venue' },
      );
      const current = draftRef.current;
      const datesStillCurrent = current.startDate === snapshot.startDate
        && current.endDate === snapshot.endDate
        && current.timeZone === snapshot.timeZone;
      const venueStillCurrent = current.venue === snapshot.venue;
      const stillCurrent = kind === 'dates' ? datesStillCurrent : venueStillCurrent;

      if (response.updatedAt) {
        eventUpdatedAtRef.current = response.updatedAt;
      }

      if (rejection) {
        setDirty(true);
        setSaveState('error');
        if (stillCurrent) throw new Error(rejection);
        // Resposta do envio antigo: não anuncia falha do rascunho novo; o usuário salva de novo.
        return false;
      }

      const saved = { ...savedDraftRef.current };
      const next = { ...current };
      if (kind === 'dates') {
        saved.startDate = response.startDate ?? null;
        saved.endDate = response.endDate ?? null;
        saved.timeZone = response.timeZone ?? '';
        saved.datesPending = false;
      } else {
        saved.venue = response.venue ?? null;
        saved.venuePending = false;
      }
      savedDraftRef.current = saved;
      if (kind === 'dates' && datesStillCurrent) {
        next.startDate = response.startDate ?? null;
        next.endDate = response.endDate ?? null;
        next.timeZone = response.timeZone ?? '';
        next.datesPending = false;
      }
      if (kind === 'venue' && venueStillCurrent) {
        next.venue = response.venue ?? null;
        next.venuePending = false;
      }
      setDraft(next);
      draftRef.current = next;
      if (!stillCurrent) {
        setDirty(true);
        setSaveState('error');
        return false;
      }
      setDirty(serialize(next) !== serialize(saved));
      setSaveGeneration((value) => value + 1);
      setSaveState('saved');
      return true;
    } catch (reason) {
      setSaveState('error');
      const unavailable = reason instanceof ApiError ? publishedScheduleUnavailableMessage(reason.status) : null;
      if (unavailable) throw new Error(unavailable);
      if (reason instanceof ApiError && reason.status === 409 && reason.code === 'VERSION_CONFLICT') {
        await recoverLatest();
        throw new Error('Este evento foi alterado em outra sessão. Confira os valores atuais antes de salvar.');
      }
      throw reason;
    } finally {
      savingAgendaRef.current = false;
    }
  }

  async function saveDates() {
    setDateNotice('');
    setVenueNotice('');
    const issues = wizardStepIssues(2, draftRef.current, getRequiredWizardCapabilities(draftRef.current.eventType));
    if (issues.length) {
      showValidation(2, issues);
      return;
    }
    setError('');
    try {
      if (isPublishedEventStatus(eventStatusRef.current)) {
        const confirmed = await savePublishedSchedule('dates');
        if (confirmed) {
          setDateNotice('Datas salvas no evento publicado. Inscrições, lotes, pagamentos, janelas científicas, programação, kits e confirmações não foram alterados.');
        }
        return;
      }
      await saveCurrentDraftBeforeExit({
        currentDraft: () => draftRef.current,
        save: (snapshot) => queueSave('identity', snapshot, { resumeOnStale: false }),
      });
      setDateNotice('Datas salvas. Inscrições, lotes, pagamentos, janelas científicas, programação, kits e confirmações não foram alterados.');
    } catch (reason) {
      setDateNotice('');
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar as datas. Os valores desta tela foram mantidos.');
    }
  }

  async function saveVenue() {
    setDateNotice('');
    setVenueNotice('');
    const issues = wizardStepIssues(3, draftRef.current, getRequiredWizardCapabilities(draftRef.current.eventType));
    if (issues.length) {
      showValidation(3, issues);
      return;
    }
    setError('');
    try {
      if (isPublishedEventStatus(eventStatusRef.current)) {
        const confirmed = await savePublishedSchedule('venue');
        if (confirmed) {
          setVenueNotice('Local salvo no evento publicado. Datas, inscrições e pagamentos não foram alterados.');
        }
        return;
      }
      await saveCurrentDraftBeforeExit({
        currentDraft: () => draftRef.current,
        save: (snapshot) => queueSave('location', snapshot, { resumeOnStale: false }),
      });
      setVenueNotice('Local salvo. Datas, inscrições e pagamentos não foram alterados.');
    } catch (reason) {
      setVenueNotice('');
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar o local. O valor desta tela foi mantido.');
    }
  }

  async function saveAndExit() {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (currentEventId && dirtyRef.current) {
      const stepId = steps[stepIndex].id;
      try {
        await saveCurrentDraftBeforeExit({
          currentDraft: () => draftRef.current,
          save: (snapshot) => queueSave(stepId, snapshot, { resumeOnStale: false }),
        });
      } catch (reason) {
        setError(wizardBlockedExitMessage(reason));
        requestAnimationFrame(() => document.getElementById('wizard-validation-error')?.focus());
        return;
      }
    }
    router.push('/painel');
  }

  function toggleCapability(item: Capability) {
    if (isRequiredWizardCapability(item.code, draft.eventType)) return;
    const selected = new Set(draft.capabilities ?? []);
    if (selected.has(item.code)) selected.delete(item.code);
    else selected.add(item.code);
    for (const code of getRequiredWizardCapabilities(draft.eventType)) selected.add(code);
    update('capabilities', catalog.map((entry) => entry.code).filter((code) => selected.has(code)));
    update('capabilitiesCustomized', true);
  }

  function restoreRecommendations() {
    const required = new Set(getRequiredWizardCapabilities(draft.eventType));
    update('capabilities', catalog.filter((item) => item.recommended || required.has(item.code)).map((item) => item.code));
    update('capabilitiesCustomized', false);
  }

  function renderCapabilityCard(item: Capability) {
    const required = isRequiredWizardCapability(item.code, draft.eventType);
    const selected = required || Boolean(draft.capabilities?.includes(item.code));
    const badge = required
      ? <span className="recommended-badge">Obrigatório</span>
      : item.recommended
        ? <span className="recommended-badge">Recomendado</span>
        : null;
    const body = <>
      <div className="capability-head"><span className="capability-category">{item.category}</span>{badge}</div>
      <strong>{item.label}</strong>
      <p>{item.description}</p>
      <small>{required ? 'Este recurso faz parte da estrutura do evento e não pode ser removido.' : item.value}</small>
      <span className={`capability-toggle ${selected ? 'on' : ''}`}>{required ? 'Obrigatório' : selected ? 'Ativado' : 'Ativar'}</span>
    </>;

    if (required) {
      return <article key={item.code} className="capability-card selected" aria-required="true" aria-disabled="true" aria-label={`${item.label}, obrigatório, não pode ser desativado`}>{body}</article>;
    }

    return <button type="button" key={item.code} className={`capability-card ${selected ? 'selected' : ''}`} onClick={() => toggleCapability(item)} aria-pressed={selected}>{body}</button>;
  }

  if (loading) {
    return <main className="shell"><div className="loading-screen"><div className="loading-mark">E</div><p>A EVA está preparando seu ambiente...</p></div></main>;
  }

  if (completed) {
    return (
      <main className="shell">
        <header className="topbar">
          <Link className="brand" href="/painel">EVOLVIA</Link>
        </header>
        <section className="container completion-page">
          <div className="completion-card">
            <div className="completion-icon">✓</div>
            <p className="eyebrow">FUNDAÇÃO CONCLUÍDA</p>
            <h1>{draft.name}</h1>
            <p className="completion-lead">
              Seu evento já tem uma estrutura inicial segura. Agora você poderá configurar detalhes, testar e homologar antes de publicar.
            </p>
            <div className="completion-grid">
              <div><strong>{formatLabels[draft.format ?? '']}</strong><span>Formato</span></div>
              <div><strong>{registrationLabels[draft.registrationMode ?? '']}</strong><span>Inscrição</span></div>
              <div><strong>{draft.capabilities?.length ?? 0}</strong><span>Recursos ativados</span></div>
            </div>
            <div className="completion-actions">
              <Link className="btn btn-primary" href={`/eventos/${currentEventId}/painel/inscricoes/categorias-lotes`}>
                Configurar categorias e lotes
              </Link>
              <Link className="btn btn-secondary" href={`/eventos/${currentEventId}/painel`}>
                Abrir painel do evento
              </Link>
              <button className="btn btn-secondary" onClick={() => { reviewingFoundation.current = true; setCompleted(false); }}>
                Revisar respostas
              </button>
            </div>
          </div>
        </section>
      </main>
    );
  }

  const current = steps[stepIndex];
  const selectedOrganization = editableMemberships.find((item) => item.organization.id === draft.organizationId);
  const saveLabel = wizardSaveLabel({ hasEvent: Boolean(currentEventId), saveState, dirty });

  return <main className="shell wizard-shell">
    <header className="topbar wizard-topbar">
      <Link className="brand" href="/painel">EVOLVIA</Link>
      <div className={`save-indicator ${saveState}`} aria-live="polite"><span className="save-dot" />{saveLabel}</div>
      <button className="btn btn-ghost-dark" onClick={saveAndExit}>Salvar e sair</button>
    </header>

    <section className="wizard-workspace">
      <aside className="wizard-sidebar">
        <div className="sidebar-event">
          <span className="eyebrow">CONFIGURAÇÃO ASSISTIDA</span>
          <strong>{draft.name || 'Novo evento'}</strong>
          <small>{selectedOrganization?.organization.name || 'Organização responsável'}</small>
        </div>
        <nav className="step-list" aria-label="Etapas do evento">
          {steps.map((item, index) => <button key={item.id} className={`step-item ${index === stepIndex ? 'active' : ''} ${index < stepIndex ? 'done' : ''}`} onClick={() => index <= stepIndex && goTo(index)} disabled={index > stepIndex} aria-current={index === stepIndex ? 'step' : undefined}><span>{index < stepIndex ? '✓' : index + 1}</span><div><strong>{item.label}</strong><small>{index === stepIndex ? 'Em andamento' : index < stepIndex ? 'Concluída' : 'Próxima'}</small></div></button>)}
        </nav>
        <div className="sidebar-security"><span>◎</span><p><strong>Ambiente seguro</strong>Nada será publicado sem sua aprovação.</p></div>
      </aside>

      <div className="wizard-main">
        <div className="wizard-progress-head"><span>Etapa {stepIndex + 1} de {steps.length}</span><strong>{currentEventId ? progress : Math.round((stepIndex / 6) * 92)}% estruturado</strong></div>
        <div className="progress-track"><div className="progress-value" style={{ width: `${currentEventId ? progress : 8}%` }} /></div>

        <div className="wizard-content-grid">
          <section className="wizard-card premium-wizard-card">
            <p className="eyebrow">{current.label.toUpperCase()}</p>
            <h1>{current.title}</h1>
            <p className="wizard-subtitle">{current.subtitle}</p>
            {error && <div id="wizard-validation-error" className="error" role="alert" tabIndex={-1}>{error}</div>}

            {stepIndex === 0 && <div className="wizard-section-stack">
              <div className="form-group"><label htmlFor="organization">Organização responsável</label><select id="organization" className="select" value={draft.organizationId ?? ''} disabled={Boolean(currentEventId)} onChange={(event) => update('organizationId', event.target.value)}><option value="">Selecione</option>{editableMemberships.map((membership) => <option key={membership.organization.id} value={membership.organization.id}>{membership.organization.name}</option>)}</select>{currentEventId && <span className="field-help">A organização fica bloqueada após o início para proteger o isolamento dos dados.</span>}</div>
              {EVENT_PROFILE_GROUPS.map((group) => <div className="form-group" role="group" aria-labelledby={`profile-group-${group.id}`} key={group.id}><strong id={`profile-group-${group.id}`}>{group.label}</strong><span className="field-help">{group.description}</span><div className="profile-grid">{group.options.map((profile) => <button type="button" className={`profile-option ${draft.eventType === profile.value ? 'selected' : ''}`} aria-pressed={draft.eventType === profile.value} key={profile.value} onClick={() => update('eventType', profile.value)}><span className="profile-icon">{profile.icon}</span><div><strong>{profile.title}</strong><p>{profile.description}</p></div><span className="selection-mark">✓</span></button>)}</div></div>)}
              <fieldset className="form-group">
                <legend>Área de atuação</legend>
                <span className="field-help">Marque de uma a três áreas. Educação, Saúde, Direito, Engenharias e as demais só encontram o evento quando esta informação é salva. O tipo do evento não substitui a área.</span>
                <div className="subject-areas">
                  {PUBLIC_SUBJECT_AREAS.map((area) => {
                    const checked = draft.subjectAreas?.includes(area.id) === true;
                    return <label className={`subject-area ${checked ? 'selected' : ''}`} key={area.id}>
                      <input type="checkbox" checked={checked} onChange={() => {
                        const selected = draft.subjectAreas ?? [];
                        if (selected.includes(area.id)) {
                          update('subjectAreas', selected.filter((item) => item !== area.id));
                          return;
                        }
                        if (selected.length >= 3) {
                          setError('Escolha no máximo 3 áreas de atuação.');
                          return;
                        }
                        setError('');
                        update('subjectAreas', [...selected, area.id]);
                      }} />
                      <div><strong>{area.label}</strong><p>{area.description}</p></div>
                    </label>;
                  })}
                </div>
              </fieldset>
            </div>}

            {stepIndex === 1 && <div className="choice-grid three-columns">{[
              ['IN_PERSON', 'Presencial', 'Recepção, credenciamento e experiência no local.', '⌂'],
              ['ONLINE', 'Online', 'Participação digital com acesso remoto.', '◉'],
              ['HYBRID', 'Híbrido', 'Público presencial e online no mesmo evento.', '⇄'],
            ].map(([value, title, description, icon]) => <button type="button" className={`choice-card ${draft.format === value ? 'selected' : ''}`} key={value} aria-pressed={draft.format === value} onClick={() => update('format', value as EventFormat)}><span className="choice-icon">{icon}</span><strong>{title}</strong><p>{description}</p><span className="selection-mark">✓</span></button>)}</div>}

            {stepIndex === 2 && <div className="wizard-section-stack">
              <p>{isPublishedEventStatus(eventStatus)
                ? 'Alterar datas / Prorrogar evento publicado. Salvar usa a agenda do evento (PATCH /schedule). Não altera inscrições, lotes, pagamentos, janelas científicas, programação, kits nem confirmações.'
                : 'Alterar datas / Prorrogar evento. Salvar grava início, término e fuso. Não altera inscrições, lotes, pagamentos, janelas científicas, programação, kits nem confirmações.'}</p>
              <div className="form-group"><label htmlFor="name">Nome do evento</label><input className="input input-large" id="name" value={draft.name ?? ''} maxLength={120} onChange={(event) => update('name', event.target.value)} placeholder="Ex.: Congresso Brasileiro de Inovação" /><span className="field-help">Use um nome que o participante reconheça facilmente.</span></div>
              <div className="form-row"><div className="form-group"><label htmlFor="startDate">Data de início</label><input className="input" id="startDate" type="date" value={toDateInput(draft.startDate)} disabled={draft.datesPending} onChange={(event) => update('startDate', canonicalEventDateInstant(event.target.value))} /></div><div className="form-group"><label htmlFor="endDate">Data de término</label><input className="input" id="endDate" type="date" value={toDateInput(draft.endDate)} disabled={draft.datesPending} min={toDateInput(draft.startDate)} onChange={(event) => update('endDate', canonicalEventDateInstant(event.target.value))} /></div></div>
              <div className="form-group"><label htmlFor="timeZone">Fuso horário do evento</label><select className="select" id="timeZone" value={draft.timeZone ?? ''} onChange={(event) => update('timeZone', event.target.value)}><option value="">Selecione e confirme</option>{timeZoneOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><span className="field-help">Os horários ficam salvos como instantes UTC. Alterar este fuso depois muda apenas a apresentação e será auditado; datas já salvas não serão reinterpretadas silenciosamente.</span></div>
              <div className="form-group"><label htmlFor="estimatedAudience">Público estimado</label><input className="input" id="estimatedAudience" type="number" inputMode="numeric" min={1} max={1000000} step={1} value={draft.estimatedAudience ?? ''} disabled={draft.audiencePending} onChange={(event) => { const value = event.target.value; update('estimatedAudience', value ? Number.parseInt(value, 10) : null); if (value) update('audiencePending', false); }} placeholder="Ex.: 800" aria-describedby="estimatedAudience-help" /><span className="field-help" id="estimatedAudience-help">É apenas uma estimativa para a EVA orientar credenciamento, acesso e infraestrutura. Não define capacidade, estoque ou limite de inscrições.</span></div>
                <label className="pending-toggle"><input type="checkbox" checked={draft.audiencePending === true} onChange={(event) => { update('audiencePending', event.target.checked); if (event.target.checked) update('estimatedAudience', null); }} /><span><strong>Definir o público estimado depois</strong><small>Você poderá ajustar essa previsão sem afetar capacidade ou inscrições.</small></span></label>
              {!isPublishedEventStatus(eventStatus) ? <label className="pending-toggle"><input type="checkbox" checked={draft.datesPending === true} onChange={(event) => { update('datesPending', event.target.checked); if (event.target.checked) { update('startDate', null); update('endDate', null); } }} /><span><strong>Definir as datas depois</strong><small>Você poderá continuar e completar essa informação na configuração.</small></span></label> : <div className="form-group"><label htmlFor="scheduleMotivo">Motivo da alteração</label><textarea className="input" id="scheduleMotivo" rows={3} value={scheduleMotivo} onChange={(event) => setScheduleMotivo(event.target.value)} placeholder="Ex.: Prorrogação autorizada pela organização" aria-describedby="scheduleMotivo-help" /><span className="field-help" id="scheduleMotivo-help">Obrigatório em evento publicado. Fica na auditoria da agenda; não altera o restante da operação.</span></div>}
              {currentEventId && selectedOrganization ? <div className="form-group"><button className="btn btn-primary" type="button" disabled={saveState === 'saving'} onClick={() => void saveDates()}>{saveState === 'saving' ? 'Salvando…' : 'Salvar datas'}</button>{dateNotice ? <p role="status">{dateNotice}</p> : null}</div> : null}
            </div>}

            {stepIndex === 3 && <div className="wizard-section-stack"><p>{isPublishedEventStatus(eventStatus) ? 'Local do evento publicado. Salvar usa a agenda (PATCH /schedule). Não altera datas além das já confirmadas, inscrições nem pagamentos.' : 'Local e endereço. Salvar grava o local informado. Não altera as datas do evento, inscrições nem pagamentos.'}</p><div className="form-group"><label htmlFor="venue">{draft.format === 'ONLINE' ? 'Plataforma ou endereço online' : draft.format === 'HYBRID' ? 'Local presencial e referência online' : 'Local do evento'}</label><input className="input input-large" id="venue" value={draft.venue ?? ''} disabled={draft.venuePending} onChange={(event) => update('venue', event.target.value)} placeholder={draft.format === 'ONLINE' ? 'Ex.: Plataforma própria ou link a definir' : 'Ex.: Centro de Convenções, São Paulo/SP'} /></div>{!isPublishedEventStatus(eventStatus) ? <label className="pending-toggle"><input type="checkbox" checked={draft.venuePending === true} onChange={(event) => { update('venuePending', event.target.checked); if (event.target.checked) update('venue', null); }} /><span><strong>Definir o local depois</strong><small>A EVA manterá essa pendência visível antes da homologação.</small></span></label> : <div className="form-group"><label htmlFor="scheduleMotivoVenue">Motivo da alteração</label><textarea className="input" id="scheduleMotivoVenue" rows={3} value={scheduleMotivo} onChange={(event) => setScheduleMotivo(event.target.value)} placeholder="Ex.: Atualização do endereço presencial" /></div>}{currentEventId && selectedOrganization ? <div className="form-group"><button className="btn btn-primary" type="button" disabled={saveState === 'saving'} onClick={() => void saveVenue()}>{saveState === 'saving' ? 'Salvando…' : 'Salvar local'}</button>{venueNotice ? <p role="status">{venueNotice}</p> : null}</div> : null}</div>}

            {stepIndex === 4 && <div className="choice-grid three-columns">{[
              ['FREE', 'Inscrição gratuita', 'Ideal quando não existe cobrança para participar.', 'R$ 0'],
              ['PAID', 'Inscrição paga', 'Prepara o evento para categorias, valores e pagamentos.', 'R$'],
              ['INVITATION', 'Somente convidados', 'Controle por convite, lista ou liberação da organização.', '✉'],
            ].map(([value, title, description, icon]) => <button type="button" className={`choice-card ${draft.registrationMode === value ? 'selected' : ''}`} key={value} aria-pressed={draft.registrationMode === value} onClick={() => update('registrationMode', value as RegistrationMode)}><span className="choice-icon text-icon">{icon}</span><strong>{title}</strong><p>{description}</p><span className="selection-mark">✓</span></button>)}</div>}

            {stepIndex === 5 && <div className="wizard-section-stack"><div className="recommendation-banner"><div><span className="eva-mini">EVA</span><strong>Pré-configuração inteligente aplicada</strong><p>Você pode confirmar a recomendação ou personalizar agora. Recursos estruturais obrigatórios não podem ser removidos.</p></div><button className="btn btn-secondary btn-small" type="button" onClick={restoreRecommendations}>Restaurar sugestões</button></div><div className="capability-grid">{catalog.map((item) => renderCapabilityCard(item))}</div></div>}

            {stepIndex === 6 && <div className="review-premium"><div className="review-hero"><span className="review-check">✓</span><div><strong>Pronto para seguir para a configuração</strong><p>A fundação está organizada. Publicação, pagamentos e acessos ainda dependerão de homologação.</p></div></div><div className="review-grid"><div className="review-block"><span>Evento</span><strong>{draft.name}</strong><p>{draft.eventType}</p><p>{(draft.subjectAreas ?? []).map((area) => publicSubjectAreaLabel(area)).filter(Boolean).join(', ') || 'Área não informada'}</p></div><div className="review-block"><span>Responsável</span><strong>{selectedOrganization?.organization.name}</strong><p>{formatLabels[draft.format ?? '']} · Inscrição {registrationLabels[draft.registrationMode ?? '']?.toLowerCase()}</p></div><div className="review-block"><span>Data</span><strong>{draft.datesPending ? 'A definir' : toDateInput(draft.startDate) || 'A definir'}</strong><p>{draft.datesPending ? 'Pendência registrada' : draft.endDate ? `até ${toDateInput(draft.endDate)}` : 'Evento de um dia'} · {timeZoneLabels[draft.timeZone ?? ''] ?? draft.timeZone}</p></div><div className="review-block"><span>Público estimado</span><strong>{draft.audiencePending ? 'A definir' : formatAudience(draft.estimatedAudience)}</strong><p>{draft.audiencePending ? 'Pendência registrada' : draft.estimatedAudience ? 'Estimativa operacional, não capacidade' : 'Opcional nesta etapa'}</p></div><div className="review-block"><span>Local</span><strong>{draft.venuePending ? 'A definir' : draft.venue || (draft.format === 'ONLINE' ? 'Online' : 'A definir')}</strong><p>{draft.venuePending ? 'Pendência registrada' : 'Informação salva'}</p></div></div><div className="review-capabilities"><div className="review-section-title"><strong>Recursos iniciais</strong><span>{draft.capabilities?.length ?? 0} ativados</span></div><div className="chip-list">{catalog.filter((item) => draft.capabilities?.includes(item.code)).map((item) => <span key={item.code}>{item.shortLabel}</span>)}</div></div></div>}

            <div className="wizard-actions premium-actions"><button className="btn btn-secondary" type="button" onClick={() => stepIndex === 0 ? saveAndExit() : goTo(stepIndex - 1)}>{stepIndex === 0 ? currentEventId ? 'Sair' : 'Cancelar' : 'Voltar'}</button>{stepIndex < steps.length - 1 ? <button className="btn btn-primary btn-next" type="button" disabled={starting || saveState === 'saving'} onClick={() => goTo(stepIndex + 1)}>{starting ? 'Criando ambiente…' : 'Continuar'}<span>→</span></button> : <button className="btn btn-primary btn-next" type="button" disabled={finishing || saveState === 'saving'} onClick={finish}>{finishing ? 'Concluindo…' : editingExisting ? 'Salvar configuração' : 'Concluir fundação'}<span>✓</span></button>}</div>
          </section>

          <aside className="eva-panel premium-eva-panel"><div className="eva-avatar">EVA</div><div className="eva-bubble"><strong>Estou com você nesta etapa</strong><p>{[
            'O tipo do evento evita que você comece de uma tela vazia. Eu transformo a escolha específica em uma base coerente com a operação real, sem engessar sua configuração.',
            'O formato influencia credenciamento, acesso, comunicação e o que precisa ser homologado.',
            'Você não precisa ter tudo decidido. Nome, datas e público estimado ajudam a antecipar necessidades sem transformar previsões em limites rígidos.',
            'Pendências ficam visíveis para que nada importante seja esquecido antes da publicação.',
            'A inscrição é a porta de entrada do participante e orienta várias regras do evento.',
            'Ative apenas o que gera valor. Menos complexidade agora significa implantação mais rápida.',
            'A partir daqui, o evento entra em configuração. Você continuará no controle de cada decisão.',
          ][stepIndex]}</p></div><div className="eva-insight"><span>✦</span><div><strong>Visão do organizador</strong><p>{[
            'Escolher o tipo mais próximo melhora as recomendações, mas você poderá refinar tudo depois.',
            'Você poderá combinar operação presencial e digital no modo híbrido.',
            'Público estimado orienta planejamento; capacidade real será configurada nas áreas próprias.',
            'O local pode ser completado quando a negociação estiver concluída.',
            'A cobrança ainda passará por configuração financeira e testes.',
            'As sugestões consideram experiência, operação e controle.',
            'Nenhuma configuração vai ao ar sem passar pelo Go/No-Go.',
          ][stepIndex]}</p></div></div></aside>
        </div>
      </div>
    </section>
  </main>;
}

