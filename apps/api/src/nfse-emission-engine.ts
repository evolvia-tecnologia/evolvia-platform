/**
 * Gate G2.14 — the emission engine: authorization, state machine, transport
 * window and reconciliation for a municipal NFS-e.
 *
 * WHAT THIS MODULE IS NOT. It does not talk to any provider, hold any
 * credential, or know any provider's wire format. It decides; something else
 * transports. That separation is the point: an NFS-e is a legal tax document,
 * a duplicate is a real tax liability, and the decision of whether a second
 * attempt is allowed must be reviewable in isolation — not buried in an
 * adapter next to an HTTP client.
 *
 * Zero imports, deliberately, so the whole decision core runs under
 * `node --test` with no database, no Prisma Client and no network.
 *
 * THE RULE THAT SHAPES EVERYTHING: an ambiguous answer is never retried.
 * A timeout, a dropped socket, a 5xx after the request left — none of these
 * tell us whether the municipality registered the invoice. Retrying there is
 * how a company ends up with two tax documents for one receipt. Those go to
 * UNKNOWN, and only a reconciliation that ASKS the provider about the same
 * idempotency key can move them. The single retryable failure is the one
 * proven to have happened before the request was sent.
 */

export const EMISSION_STATES = [
  'AUTHORIZED', 'SENDING', 'ISSUED', 'REJECTED', 'UNKNOWN', 'FAILED', 'CANCELLED',
] as const;
export type EmissionState = (typeof EMISSION_STATES)[number];

/** Nothing is final until it is one of these. */
export const TERMINAL_STATES: readonly EmissionState[] = ['ISSUED', 'REJECTED', 'CANCELLED'];

/**
 * Only SANDBOX exists here. PRODUCTION is absent from the type on purpose:
 * emitting a real invoice needs a provider contract, credentials, a municipal
 * homologation and an explicit executive authorization that this repository
 * does not have. Adding the string is not what unlocks it.
 */
export const ENVIRONMENTS = ['SANDBOX'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * Somente `enotas` (Nota Gateway) tem transporte SANDBOX registrado e contrato
 * autorizado. `notazz` permanece no catálogo/prévia, mas não autoriza emissão:
 * autorizar um provedor sem adaptador abriria um caminho sem fail-closed no envio.
 */
export const PROVIDERS = ['enotas'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * The exact phrase an authorization must carry. A boolean would make an
 * accidental `true` enough to authorize a tax document; a phrase cannot be
 * produced by a default value, a coerced empty object or a truthy mistake.
 */
export const AUTHORIZATION_PHRASE = 'EMITIR_NFSE';

export type AuthorizationRefusal =
  | 'missing_confirmation'
  | 'environment_not_authorized'
  | 'unknown_provider'
  | 'draft_key_mismatch'
  | 'invalid_actor'
  | 'invalid_moment'
  | 'already_authorized'
  | 'already_terminal';

export type AuthorizationRequest = {
  readonly receiptId: string;
  /** Key of the emission being authorized. */
  readonly idempotencyKey: string;
  /** Key the stored draft carries right now. Must be identical. */
  readonly draftKey: string;
  readonly environment: string;
  readonly provider: string;
  readonly actorUserId: string;
  readonly at: unknown;
  readonly confirmation: unknown;
  /** State of an emission that already exists for this receipt, if any. */
  readonly currentState?: EmissionState | null;
};

export type AuthorizationRecord = {
  readonly receiptId: string;
  readonly idempotencyKey: string;
  readonly environment: Environment;
  readonly provider: Provider;
  readonly authorizedByUserId: string;
  readonly authorizedAtMs: number;
  readonly state: 'AUTHORIZED';
};

export type AuthorizationOutcome =
  | { readonly allowed: true; readonly record: AuthorizationRecord }
  | { readonly allowed: false; readonly refusal: AuthorizationRefusal };

const KEY = /^[0-9a-f]{64}$/u;
const ID = /^[A-Za-z0-9_-]{1,128}$/u;

function instantMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && value !== '') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Explicit authorization to emit. Fails closed on every axis, and the order of
 * the checks is not cosmetic: the confirmation phrase is checked first so that
 * a caller who never meant to emit cannot learn anything else about the
 * receipt from the refusal reason.
 */
export function authorizeEmission(request: AuthorizationRequest): AuthorizationOutcome {
  const input = (request ?? {}) as AuthorizationRequest;
  if (input.confirmation !== AUTHORIZATION_PHRASE) {
    return { allowed: false, refusal: 'missing_confirmation' };
  }
  if (typeof input.environment !== 'string' || !(ENVIRONMENTS as readonly string[]).includes(input.environment)) {
    return { allowed: false, refusal: 'environment_not_authorized' };
  }
  if (typeof input.provider !== 'string' || !(PROVIDERS as readonly string[]).includes(input.provider)) {
    return { allowed: false, refusal: 'unknown_provider' };
  }
  if (typeof input.receiptId !== 'string' || !ID.test(input.receiptId)
    || typeof input.actorUserId !== 'string' || !ID.test(input.actorUserId)) {
    return { allowed: false, refusal: 'invalid_actor' };
  }
  if (typeof input.idempotencyKey !== 'string' || !KEY.test(input.idempotencyKey)
    || typeof input.draftKey !== 'string' || !KEY.test(input.draftKey)
    || input.idempotencyKey !== input.draftKey) {
    return { allowed: false, refusal: 'draft_key_mismatch' };
  }
  const at = instantMs(input.at);
  if (at === null) return { allowed: false, refusal: 'invalid_moment' };
  // An emission that already exists is never re-authorized. Terminal is
  // reported apart from in-flight because the two need different answers from
  // the caller: one is done, the other is someone else's turn.
  if (input.currentState != null) {
    if (TERMINAL_STATES.includes(input.currentState)) {
      return { allowed: false, refusal: 'already_terminal' };
    }
    return { allowed: false, refusal: 'already_authorized' };
  }
  return {
    allowed: true,
    record: {
      receiptId: input.receiptId,
      idempotencyKey: input.idempotencyKey,
      environment: input.environment as Environment,
      provider: input.provider as Provider,
      authorizedByUserId: input.actorUserId,
      authorizedAtMs: at,
      state: 'AUTHORIZED',
    },
  };
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export type EmissionEvent =
  /** Take the emission to start a transport attempt, under a lease. */
  | { readonly kind: 'claim'; readonly atMs: number; readonly leaseMs: number }
  /** The provider answered, accepted, and gave a reference we can store. */
  | { readonly kind: 'accepted'; readonly providerReference: string }
  /** The provider answered and refused. A refusal is an answer: it is final. */
  | { readonly kind: 'rejected'; readonly reason: string }
  /**
   * We do not know whether the provider got it. Timeout, dropped connection,
   * 5xx, an accept with no reference. This is the DEFAULT shape of trouble.
   */
  | { readonly kind: 'uncertain'; readonly reason: string }
  /**
   * The attempt provably never left: the request was not built, the window
   * closed first, the adapter refused to run. Only this is safe to retry, and
   * the caller has to assert it — it is not inferred from an error string.
   */
  | { readonly kind: 'failed_before_transport'; readonly reason: string }
  /** An answer obtained by ASKING the provider about the idempotency key. */
  | {
      readonly kind: 'reconciled';
      readonly finding: 'ISSUED' | 'REJECTED' | 'ABSENT';
      readonly providerReference?: string;
      /** How long the emission has been UNKNOWN, for the ABSENT rule below. */
      readonly unknownForMs?: number;
    }
  | { readonly kind: 'cancel'; readonly reason: string };

export type Transition = {
  readonly from: EmissionState;
  readonly to: EmissionState;
  readonly providerReference?: string;
  readonly reason?: string;
  readonly claimUntilMs?: number;
  readonly countsAsAttempt: boolean;
};

export type TransitionOutcome =
  | { readonly moved: true; readonly transition: Transition }
  | { readonly moved: false; readonly refusal: string };

/**
 * A provider saying "I have no record of this key" is only trustworthy once
 * enough time has passed for its own write path to settle. Before that, an
 * ABSENT finding leaves the emission UNKNOWN rather than freeing it to retry.
 */
export const ABSENT_SETTLE_MS = 60_000;

export function decideTransition(current: EmissionState, event: EmissionEvent): TransitionOutcome {
  if (!(EMISSION_STATES as readonly string[]).includes(current)) {
    return { moved: false, refusal: 'unknown_state' };
  }
  const kind = (event ?? {}) as EmissionEvent;
  // ISSUED, REJECTED and CANCELLED absorb everything. ISSUED above all: a
  // second transport for an invoice the municipality already registered is
  // the exact harm this module exists to make impossible.
  if (TERMINAL_STATES.includes(current)) return { moved: false, refusal: 'terminal_state' };

  switch (kind.kind) {
    case 'claim': {
      if (current !== 'AUTHORIZED' && current !== 'FAILED') {
        return { moved: false, refusal: 'not_claimable' };
      }
      if (!Number.isSafeInteger(kind.atMs) || kind.atMs <= 0
        || !Number.isSafeInteger(kind.leaseMs) || kind.leaseMs <= 0) {
        return { moved: false, refusal: 'invalid_lease' };
      }
      return {
        moved: true,
        transition: {
          from: current, to: 'SENDING',
          claimUntilMs: kind.atMs + kind.leaseMs,
          countsAsAttempt: true,
        },
      };
    }
    case 'accepted': {
      if (current !== 'SENDING') return { moved: false, refusal: 'not_in_transport' };
      // Accepted with nothing to store is not an acceptance we can prove.
      // It is ambiguity wearing a success code.
      if (typeof kind.providerReference !== 'string' || kind.providerReference.trim() === '') {
        return {
          moved: true,
          transition: { from: current, to: 'UNKNOWN', reason: 'accepted_without_reference', countsAsAttempt: false },
        };
      }
      return {
        moved: true,
        transition: {
          from: current, to: 'ISSUED',
          providerReference: kind.providerReference.trim(),
          countsAsAttempt: false,
        },
      };
    }
    case 'rejected': {
      if (current !== 'SENDING') return { moved: false, refusal: 'not_in_transport' };
      return {
        moved: true,
        transition: { from: current, to: 'REJECTED', reason: String(kind.reason ?? 'rejected'), countsAsAttempt: false },
      };
    }
    case 'uncertain': {
      if (current !== 'SENDING') return { moved: false, refusal: 'not_in_transport' };
      return {
        moved: true,
        transition: { from: current, to: 'UNKNOWN', reason: String(kind.reason ?? 'uncertain'), countsAsAttempt: false },
      };
    }
    case 'failed_before_transport': {
      if (current !== 'SENDING' && current !== 'AUTHORIZED') {
        return { moved: false, refusal: 'not_in_transport' };
      }
      return {
        moved: true,
        transition: { from: current, to: 'FAILED', reason: String(kind.reason ?? 'failed'), countsAsAttempt: false },
      };
    }
    case 'reconciled': {
      if (current !== 'UNKNOWN') return { moved: false, refusal: 'nothing_to_reconcile' };
      if (kind.finding === 'ISSUED') {
        if (typeof kind.providerReference !== 'string' || kind.providerReference.trim() === '') {
          return { moved: false, refusal: 'reconciled_issued_without_reference' };
        }
        return {
          moved: true,
          transition: {
            from: current, to: 'ISSUED',
            providerReference: kind.providerReference.trim(),
            reason: 'reconciled', countsAsAttempt: false,
          },
        };
      }
      if (kind.finding === 'REJECTED') {
        return {
          moved: true,
          transition: { from: current, to: 'REJECTED', reason: 'reconciled', countsAsAttempt: false },
        };
      }
      if (kind.finding === 'ABSENT') {
        const age = kind.unknownForMs;
        if (!Number.isSafeInteger(age) || (age as number) < ABSENT_SETTLE_MS) {
          return { moved: false, refusal: 'absent_not_settled' };
        }
        return {
          moved: true,
          transition: { from: current, to: 'FAILED', reason: 'reconciled_absent', countsAsAttempt: false },
        };
      }
      return { moved: false, refusal: 'unknown_finding' };
    }
    case 'cancel': {
      if (current === 'SENDING') return { moved: false, refusal: 'cannot_cancel_in_transport' };
      return {
        moved: true,
        transition: { from: current, to: 'CANCELLED', reason: String(kind.reason ?? 'cancelled'), countsAsAttempt: false },
      };
    }
    default:
      // Fail closed on an event this module does not know. A new event kind
      // has to be decided here on purpose, never by falling through.
      return { moved: false, refusal: 'unknown_event' };
  }
}

// ---------------------------------------------------------------------------
// Transport window — do not start what cannot finish inside the transaction
// ---------------------------------------------------------------------------

export type WindowDecision =
  | { readonly mayStart: true; readonly remainingMs: number }
  | { readonly mayStart: false; readonly refusal: 'window_closed' | 'invalid_window' };

/**
 * Refuse to begin the external call when what is left of the transaction
 * budget is smaller than the margin the commit itself needs.
 *
 * Why this exists as a decision and not as a comment: starting a provider call
 * with 200ms of budget left produces the worst outcome available — the
 * provider may register the invoice while our transaction is rolled back, so
 * we lose the record of an emission that happened. Better to not start.
 */
export function emissionWindow(input: {
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly commitMarginMs: number;
  readonly transportMs: number;
}): WindowDecision {
  const { elapsedMs, budgetMs, commitMarginMs, transportMs } = input ?? ({} as typeof input);
  if (![elapsedMs, budgetMs, commitMarginMs, transportMs].every(
    value => Number.isSafeInteger(value) && value >= 0,
  ) || budgetMs === 0) {
    return { mayStart: false, refusal: 'invalid_window' };
  }
  const remaining = budgetMs - elapsedMs;
  if (remaining <= 0 || remaining < transportMs + commitMarginMs) {
    return { mayStart: false, refusal: 'window_closed' };
  }
  return { mayStart: true, remainingMs: remaining };
}

// ---------------------------------------------------------------------------
// Retry and claim expiry
// ---------------------------------------------------------------------------

export type RetryDecision =
  | { readonly retry: true; readonly attempt: number; readonly notBeforeMs: number }
  | { readonly retry: false; readonly refusal: 'state_not_retryable' | 'attempts_exhausted' | 'invalid_input' };

/**
 * UNKNOWN is absent from the retryable set, and that absence is the whole
 * point of the module. ISSUED, REJECTED and CANCELLED are done. Only a failure
 * proven to precede the transport, or an authorization never yet taken, may be
 * attempted.
 */
const RETRYABLE: readonly EmissionState[] = ['AUTHORIZED', 'FAILED'];

export function decideRetry(input: {
  readonly state: EmissionState;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly baseBackoffMs: number;
  readonly lastTransitionAtMs: number;
}): RetryDecision {
  const { state, attempts, maxAttempts, baseBackoffMs, lastTransitionAtMs } = input ?? ({} as typeof input);
  if (!Number.isSafeInteger(attempts) || attempts < 0
    || !Number.isSafeInteger(maxAttempts) || maxAttempts <= 0
    || !Number.isSafeInteger(baseBackoffMs) || baseBackoffMs <= 0
    || !Number.isSafeInteger(lastTransitionAtMs) || lastTransitionAtMs <= 0) {
    return { retry: false, refusal: 'invalid_input' };
  }
  if (!RETRYABLE.includes(state)) return { retry: false, refusal: 'state_not_retryable' };
  if (attempts >= maxAttempts) return { retry: false, refusal: 'attempts_exhausted' };
  // Exponential, capped by the exponent so the shift cannot overflow.
  const steps = Math.min(attempts, 10);
  return {
    retry: true,
    attempt: attempts + 1,
    notBeforeMs: lastTransitionAtMs + baseBackoffMs * 2 ** steps,
  };
}

/**
 * A SENDING row whose lease has run out is a worker that died mid-transport.
 * It is swept to UNKNOWN, never back to AUTHORIZED: we do not know what that
 * worker managed to send before it stopped.
 */
export function expiredClaim(input: {
  readonly state: EmissionState;
  readonly claimUntilMs: number | null;
  readonly nowMs: number;
}): { readonly expired: boolean; readonly to?: EmissionState; readonly reason?: string } {
  const { state, claimUntilMs, nowMs } = input ?? ({} as typeof input);
  if (state !== 'SENDING') return { expired: false };
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) return { expired: false };
  if (claimUntilMs === null || !Number.isSafeInteger(claimUntilMs)) {
    return { expired: true, to: 'UNKNOWN', reason: 'claim_without_deadline' };
  }
  if (nowMs <= claimUntilMs) return { expired: false };
  return { expired: true, to: 'UNKNOWN', reason: 'claim_expired' };
}
