/**
 * Gate G2.14 — the provider port, and the translation of what a provider says
 * into what the engine may act on.
 *
 * THERE IS NO PROVIDER CONTRACT IN THIS FILE, and that is not an omission.
 * A municipal NFS-e needs a signed agreement with the provider or the
 * municipality, API credentials, a digital certificate and a per-municipality
 * homologation. None of that exists in this repository, and inventing an
 * endpoint, a header or a payload shape would produce code that looks
 * integrated and emits nothing — the worst possible outcome for a fiscal
 * feature. So this module defines the port in OUR vocabulary, ships the one
 * adapter that is honest today (the one that refuses), and names exactly what
 * is missing in `MISSING_PROVIDER_DEPENDENCIES`.
 *
 * Imports are TYPE-ONLY on purpose. Type stripping erases them, so this module
 * has no runtime dependency and its tests run from source with no build and no
 * database. Turning any of these into a value import would silently move its
 * test to the compiled output. Keep them type-only.
 */

import type { EmissionEvent, Environment, Provider } from './nfse-emission-engine';

/** What the transport came back with. Our words, not any provider's. */
export type FiscalTransportAnswer =
  /** The provider answered and registered it, with something we can store. */
  | { readonly outcome: 'accepted'; readonly providerReference: string }
  /** The provider answered and refused. An answer, therefore final. */
  | { readonly outcome: 'rejected'; readonly reason: string }
  /** Anything else at all. */
  | { readonly outcome: 'uncertain'; readonly reason: string };

/** What asking about one idempotency key came back with. */
export type FiscalInquiryAnswer =
  | { readonly finding: 'ISSUED'; readonly providerReference: string }
  | { readonly finding: 'REJECTED'; readonly reason: string }
  /** The provider has no record of this key. */
  | { readonly finding: 'ABSENT' }
  /** The inquiry itself did not resolve. Nothing is learned. */
  | { readonly finding: 'INCONCLUSIVE'; readonly reason: string };

/**
 * The port. An adapter that satisfies this is the only thing that may touch a
 * provider, and it must satisfy two obligations that are not expressible in
 * the type and therefore have to be stated:
 *
 *  1. `send` MUST be idempotent at the provider on `idempotencyKey`. If the
 *     provider does not offer that, the adapter does not get written — the
 *     retry story collapses without it.
 *  2. `inquire` MUST answer about a key the provider may never have seen,
 *     and say ABSENT rather than erroring. This is the only way out of
 *     UNKNOWN, so an adapter without it leaves invoices stuck forever.
 */
export type FiscalTransport = {
  readonly provider: Provider;
  readonly environment: Environment;
  send(
    contract: { readonly idempotencyKey: string; readonly version: number },
    options: { readonly timeoutMs: number },
  ): Promise<FiscalTransportAnswer>;
  inquire(
    idempotencyKey: string,
    options: { readonly timeoutMs: number },
  ): Promise<FiscalInquiryAnswer>;
};

/**
 * Exactly what is missing before a real adapter can exist. Structured rather
 * than prose so an endpoint can report it and a test can pin it: "pending
 * external dependency" stops being a sentence someone has to believe.
 */
export const MISSING_PROVIDER_DEPENDENCIES = [
  {
    id: 'provider_agreement',
    what: 'Contrato com o provedor fiscal ou com o município emissor.',
    blocks: 'Sem contrato não existe ambiente de homologação a que se conectar.',
  },
  {
    id: 'api_contract',
    what: 'Especificação de API do provedor: endpoints, formato, taxonomia de erro e garantia de idempotência por chave.',
    blocks: 'É o que esta porta exige e o que não se pode inventar: um formato suposto não emite nada.',
    // Contrato SANDBOX do provedor `enotas` (Nota Gateway) já está materializado em nfse-enotas-sandbox-transport.ts.
  },
  {
    id: 'credentials',
    what: 'Credenciais de homologação, guardadas fora do repositório.',
    blocks: 'Nenhuma credencial é lida, gravada ou versionada aqui.',
  },
  {
    id: 'digital_certificate',
    what: 'Certificado digital do emissor (A1 ou A3), conforme a exigência do município.',
    blocks: 'A maioria dos municípios assina a nota; sem certificado não há assinatura.',
  },
  {
    id: 'municipal_homologation',
    what: 'Homologação no município, por código IBGE, com código de serviço aceito.',
    blocks: 'Homologação é por município: aprovação em um não vale para outro.',
  },
  {
    id: 'executive_authorization',
    what: 'Autorização executiva específica para emitir em ambiente real.',
    blocks: 'Emitir NFS-e cria obrigação tributária. Não é decisão de implementação.',
  },
] as const;

export class FiscalTransportUnavailable extends Error {
  readonly missing: typeof MISSING_PROVIDER_DEPENDENCIES;
  constructor(message: string) {
    super(message);
    this.name = 'FiscalTransportUnavailable';
    this.missing = MISSING_PROVIDER_DEPENDENCIES;
  }
}

/**
 * The only adapter that ships. It refuses, and it refuses the same way for
 * `send` and `inquire` so that nothing downstream can mistake it for a
 * half-working integration.
 *
 * It is not a stub standing in for a real one: while the dependencies above
 * are missing, this IS the correct behaviour, and the engine treats its
 * refusal as a failure proven to precede transport — which is exactly what it
 * is, since nothing left the process.
 */
export function unauthorizedFiscalTransport(provider: Provider, environment: Environment): FiscalTransport {
  const refuse = (): never => {
    throw new FiscalTransportUnavailable(
      'Emissão fiscal indisponível: dependências externas de provedor ainda não atendidas.',
    );
  };
  return {
    provider,
    environment,
    async send() { return refuse(); },
    async inquire() { return refuse(); },
  };
}

/**
 * Picks the transport for an authorized emission, failing closed. An unknown
 * pair, or a registry entry whose own provider/environment disagree with what
 * was asked for, yields the refusing transport — never a different provider's,
 * and never a different environment's.
 */
export function resolveFiscalTransport(
  registry: readonly FiscalTransport[] | null | undefined,
  want: { readonly provider: Provider; readonly environment: Environment },
): FiscalTransport {
  if (!Array.isArray(registry) || !want) {
    return unauthorizedFiscalTransport(want?.provider as Provider, want?.environment as Environment);
  }
  const found = registry.find(
    transport => transport
      && transport.provider === want.provider
      && transport.environment === want.environment
      && typeof transport.send === 'function'
      && typeof transport.inquire === 'function',
  );
  return found ?? unauthorizedFiscalTransport(want.provider, want.environment);
}

// ---------------------------------------------------------------------------
// Translation into engine events
// ---------------------------------------------------------------------------

/**
 * Everything that is not an explicit, well-formed accept or reject becomes
 * `uncertain`. The default direction matters more than the happy path here: a
 * malformed answer that fell through to "retry" is how one receipt becomes two
 * tax documents.
 */
export function translateTransportAnswer(answer: FiscalTransportAnswer | null | undefined): EmissionEvent {
  const given = (answer ?? {}) as FiscalTransportAnswer;
  if (given.outcome === 'accepted') {
    // Reference validity is the engine's call, not ours: it is the engine that
    // turns an accept with no reference into UNKNOWN. Passing it through keeps
    // that decision in one place.
    return { kind: 'accepted', providerReference: (given as { providerReference: string }).providerReference };
  }
  if (given.outcome === 'rejected') {
    const reason = (given as { reason?: unknown }).reason;
    if (typeof reason !== 'string' || reason.trim() === '') {
      // A refusal with no stated motive is not a refusal we can record as
      // final. Treat it as ambiguity.
      return { kind: 'uncertain', reason: 'rejected_without_reason' };
    }
    return { kind: 'rejected', reason: reason.trim() };
  }
  if (given.outcome === 'uncertain') {
    const reason = (given as { reason?: unknown }).reason;
    return { kind: 'uncertain', reason: typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : 'uncertain' };
  }
  return { kind: 'uncertain', reason: 'unrecognized_transport_answer' };
}

/**
 * An exception from the transport. `sent` is the caller's ASSERTION that the
 * request provably never left the process — it is not inferred from the error,
 * because error strings cannot prove it. Anything else is ambiguous.
 */
export function translateTransportFailure(
  error: unknown,
  proof: { readonly provablyNotSent: boolean },
): EmissionEvent {
  const reason = error instanceof Error && error.message ? error.message : 'transport_error';
  if (proof?.provablyNotSent === true) {
    return { kind: 'failed_before_transport', reason };
  }
  return { kind: 'uncertain', reason };
}

/** An inquiry answer becomes a reconciliation event, or nothing at all. */
export function translateInquiry(
  answer: FiscalInquiryAnswer | null | undefined,
  context: { readonly unknownForMs: number },
): EmissionEvent | null {
  const given = (answer ?? {}) as FiscalInquiryAnswer;
  if (given.finding === 'ISSUED') {
    return {
      kind: 'reconciled',
      finding: 'ISSUED',
      providerReference: (given as { providerReference: string }).providerReference,
    };
  }
  if (given.finding === 'REJECTED') return { kind: 'reconciled', finding: 'REJECTED' };
  if (given.finding === 'ABSENT') {
    return { kind: 'reconciled', finding: 'ABSENT', unknownForMs: context?.unknownForMs };
  }
  // INCONCLUSIVE, or anything unrecognized: nothing was learned, so nothing
  // moves. Returning null instead of an event keeps the emission in UNKNOWN
  // rather than inventing a finding.
  return null;
}
