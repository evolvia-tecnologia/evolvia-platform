/**
 * G2.14 — adaptador SANDBOX do provedor `enotas` (Nota Gateway, sucessora da eNotas).
 *
 * Contrato oficial usado aqui (sem inventar endpoint):
 * - POST /v1/empresas/{empresaId}/nfes com ambienteEmissao=Homologacao
 * - GET  /v1/empresas/{empresaId}/nfes/porIdExterno/{idExterno}
 * - Authorization: Basic <API_KEY já codificada>
 * - Base padrão: https://api.notagateway.com.br
 *
 * Produção permanece fora deste módulo: nunca envia ambienteEmissao=Producao.
 */
import { readExternalProviderJson } from './external-provider-json';
import type { FiscalInquiryAnswer, FiscalTransport, FiscalTransportAnswer } from './nfse-emission-transport';

export type EnotasSandboxCustomer = {
  readonly kind: 'PERSON' | 'COMPANY';
  readonly name: string;
  readonly document: string;
  readonly email: string;
};

export type EnotasSandboxInvoice = {
  readonly amountCents: number;
  readonly serviceCode: string;
  readonly municipalityIbgeCode: string;
  readonly customer: EnotasSandboxCustomer;
  readonly serviceDescription: string;
};

export type EnotasSandboxTransportConfig = {
  readonly apiKey: string;
  readonly empresaId: string;
  readonly apiUrl?: string;
  readonly loadInvoice: (idempotencyKey: string) => Promise<EnotasSandboxInvoice | null>;
  readonly fetchImpl?: typeof fetch;
};

const DEFAULT_API_URL = 'https://api.notagateway.com.br';
const EMPRESA_ID = /^[A-Za-z0-9_-]{8,64}$/u;
const IDEMPOTENCY_KEY = /^[a-f0-9]{64}$/u;

function normalizeApiUrl(value: string | undefined): string {
  const raw = (value ?? DEFAULT_API_URL).trim().replace(/\/+$/u, '');
  if (raw !== 'https://api.notagateway.com.br' && raw !== 'https://api.enotasgw.com.br') {
    throw new Error('URL fiscal sandbox não autorizada.');
  }
  return raw;
}

function headers(apiKey: string): HeadersInit {
  return {
    Authorization: `Basic ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Evolvia',
  };
}

function moneyFromCents(amountCents: number): number {
  return amountCents / 100;
}

function buildPayload(idempotencyKey: string, invoice: EnotasSandboxInvoice) {
  return {
    tipo: 'NFS-e',
    idExterno: idempotencyKey,
    ambienteEmissao: 'Homologacao',
    enviarPorEmail: false,
    cliente: {
      tipoPessoa: invoice.customer.kind === 'COMPANY' ? 'J' : 'F',
      nome: invoice.customer.name,
      cpfCnpj: invoice.customer.document,
      email: invoice.customer.email,
    },
    servico: {
      descricao: invoice.serviceDescription,
      codigoServicoMunicipio: invoice.serviceCode,
      municipioPrestacaoServico: invoice.municipalityIbgeCode,
    },
    valorTotal: moneyFromCents(invoice.amountCents),
  } as const;
}

function mapStatus(status: unknown, nfeId: unknown): FiscalInquiryAnswer {
  if (typeof nfeId !== 'string' || !/^[A-Za-z0-9_.:/-]{1,128}$/u.test(nfeId)) {
    return { finding: 'INCONCLUSIVE', reason: 'invalid_provider_reference' };
  }
  if (status === 'Autorizada') return { finding: 'ISSUED', providerReference: nfeId };
  if (status === 'Negada' || status === 'Cancelada') return { finding: 'REJECTED', reason: 'provider_rejected' };
  if (typeof status === 'string' && status.trim()) {
    return { finding: 'INCONCLUSIVE', reason: 'awaiting_authorization' };
  }
  return { finding: 'INCONCLUSIVE', reason: 'unrecognized_status' };
}

export function createEnotasSandboxTransport(config: EnotasSandboxTransportConfig): FiscalTransport {
  const apiKey = config.apiKey?.trim();
  const empresaId = config.empresaId?.trim();
  if (!apiKey || apiKey.length < 16 || apiKey.length > 512) {
    throw new Error('Credencial fiscal sandbox inválida.');
  }
  if (!empresaId || !EMPRESA_ID.test(empresaId)) {
    throw new Error('Empresa fiscal sandbox inválida.');
  }
  const apiUrl = normalizeApiUrl(config.apiUrl);
  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    provider: 'enotas',
    environment: 'SANDBOX',
    async send(contract, options): Promise<FiscalTransportAnswer> {
      if (!IDEMPOTENCY_KEY.test(contract.idempotencyKey)) {
        return { outcome: 'rejected', reason: 'invalid_idempotency_key' };
      }
      const invoice = await config.loadInvoice(contract.idempotencyKey);
      if (!invoice || !Number.isSafeInteger(invoice.amountCents) || invoice.amountCents <= 0) {
        return { outcome: 'rejected', reason: 'invoice_unavailable' };
      }
      if (!invoice.customer?.name || !invoice.customer.document || !invoice.customer.email) {
        return { outcome: 'rejected', reason: 'customer_unavailable' };
      }
      const url = `${apiUrl}/v1/empresas/${encodeURIComponent(empresaId)}/nfes`;
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(options.timeoutMs),
          headers: headers(apiKey),
          body: JSON.stringify(buildPayload(contract.idempotencyKey, invoice)),
        });
      } catch {
        return { outcome: 'uncertain', reason: 'transport_uncertain' };
      }
      if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 422) {
        await response.body?.cancel().catch(() => undefined);
        return { outcome: 'rejected', reason: 'provider_rejected' };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { outcome: 'uncertain', reason: 'transport_uncertain' };
      }
      try {
        const body = await readExternalProviderJson(response) as { nfeId?: unknown };
        // A emissão na Nota Gateway é assíncrona: o POST só prova aceite do gateway.
        // A conciliação por idExterno promove para ISSUED quando status=Autorizada.
        if (typeof body?.nfeId === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/u.test(body.nfeId)) {
          return { outcome: 'uncertain', reason: 'awaiting_authorization' };
        }
        return { outcome: 'uncertain', reason: 'missing_provider_reference' };
      } catch {
        return { outcome: 'uncertain', reason: 'transport_uncertain' };
      }
    },
    async inquire(idempotencyKey, options): Promise<FiscalInquiryAnswer> {
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
        return { finding: 'INCONCLUSIVE', reason: 'invalid_idempotency_key' };
      }
      const url = `${apiUrl}/v1/empresas/${encodeURIComponent(empresaId)}/nfes/porIdExterno/${encodeURIComponent(idempotencyKey)}`;
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(options.timeoutMs),
          headers: headers(apiKey),
        });
      } catch {
        return { finding: 'INCONCLUSIVE', reason: 'transport_uncertain' };
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { finding: 'ABSENT' };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { finding: 'INCONCLUSIVE', reason: 'transport_uncertain' };
      }
      try {
        const body = await readExternalProviderJson(response) as { status?: unknown; nfeId?: unknown; id?: unknown };
        return mapStatus(body?.status, body?.nfeId ?? body?.id);
      } catch {
        return { finding: 'INCONCLUSIVE', reason: 'transport_uncertain' };
      }
    },
  };
}
