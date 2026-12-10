/**
 * Monta o registro de transporte fiscal SANDBOX a partir da configuração do servidor.
 * Sem credenciais completas, o registro fica vazio e a emissão HTTP falha fechado (503).
 * Nunca registra transporte PRODUCTION.
 */
import type { PrismaClient } from '@prisma/client';
import { createEnotasSandboxTransport, type EnotasSandboxInvoice } from './nfse-enotas-sandbox-transport';
import type { FiscalTransport } from './nfse-emission-transport';

type Db = Pick<PrismaClient, '$queryRaw'>;

type InvoiceRow = {
  amountCents: number;
  serviceCode: string;
  municipalityIbgeCode: string;
  billingSnapshot: unknown;
};

function readCustomer(billingSnapshot: unknown): EnotasSandboxInvoice['customer'] | null {
  if (!billingSnapshot || typeof billingSnapshot !== 'object' || Array.isArray(billingSnapshot)) return null;
  const recipient = (billingSnapshot as { recipient?: unknown }).recipient;
  if (!recipient || typeof recipient !== 'object' || Array.isArray(recipient)) return null;
  const kind = (recipient as { kind?: unknown }).kind;
  const name = typeof (recipient as { name?: unknown }).name === 'string'
    ? (recipient as { name: string }).name.trim().replace(/\s+/gu, ' ')
    : '';
  const document = typeof (recipient as { document?: unknown }).document === 'string'
    ? (recipient as { document: string }).document.replace(/[^A-Za-z0-9]/gu, '').toUpperCase()
    : '';
  const email = typeof (recipient as { email?: unknown }).email === 'string'
    ? (recipient as { email: string }).email.trim().toLowerCase()
    : '';
  if ((kind !== 'PERSON' && kind !== 'COMPANY') || name.length < 2 || name.length > 180) return null;
  if (document.length < 5 || document.length > 40 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) return null;
  if (kind === 'COMPANY' && !/^\d{14}$/u.test(document)) return null;
  if (kind === 'PERSON' && !/^\d{11}$/u.test(document)) return null;
  return { kind, name, document, email };
}

export async function loadEnotasSandboxInvoice(db: Db, idempotencyKey: string): Promise<EnotasSandboxInvoice | null> {
  if (!/^[a-f0-9]{64}$/u.test(idempotencyKey)) return null;
  const [row] = await db.$queryRaw<InvoiceRow[]>`
    SELECT r."amountCents", d."serviceCode", d."municipalityIbgeCode", s."billingSnapshot"
    FROM "FiscalReceiptDraft" d
    JOIN "EventRegistrationPaymentReceipt" r ON r.id = d."receiptId" AND r."organizationId" = d."issuerId"
    JOIN "EventRegistrationReservation" s ON s.id = r."reservationId"
      AND s."eventId" = r."eventId" AND s."organizationId" = r."organizationId"
    WHERE d."idempotencyKey" = ${idempotencyKey}
      AND d."sandboxProvider" = 'enotas'
      AND d."sandboxPreparedAt" IS NOT NULL
    LIMIT 1`;
  if (!row || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) return null;
  const customer = readCustomer(row.billingSnapshot);
  if (!customer) return null;
  return {
    amountCents: row.amountCents,
    serviceCode: row.serviceCode,
    municipalityIbgeCode: row.municipalityIbgeCode,
    customer,
    serviceDescription: `Inscrição em evento — serviço ${row.serviceCode}`,
  };
}

export function readSandboxFiscalCredentials() {
  const provider = process.env.EVOLVIA_NFSE_SANDBOX_PROVIDER?.trim();
  const organizationId = process.env.EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID?.trim();
  const municipality = process.env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY?.trim();
  const apiKey = process.env.EVOLVIA_NFSE_SANDBOX_API_KEY?.trim();
  const empresaId = process.env.EVOLVIA_NFSE_SANDBOX_EMPRESA_ID?.trim();
  const apiUrl = process.env.EVOLVIA_NFSE_SANDBOX_API_URL?.trim();
  return { provider, organizationId, municipality, apiKey, empresaId, apiUrl };
}

/**
 * True somente quando o transporte SANDBOX enotas poderia ser registrado.
 * Usado por preparação/autorização para falhar fechado antes de persistir
 * AUTHORIZED sem API_KEY/EMPRESA_ID (estado sem caminho de envio).
 */
export function isSandboxFiscalTransportArmed(): boolean {
  const config = readSandboxFiscalCredentials();
  if (config.provider !== 'enotas' || !config.organizationId || !config.municipality
      || !config.apiKey || !config.empresaId) {
    return false;
  }
  try {
    createEnotasSandboxTransport({
      apiKey: config.apiKey,
      empresaId: config.empresaId,
      apiUrl: config.apiUrl,
      loadInvoice: async () => null,
    });
    return true;
  } catch {
    return false;
  }
}

/** Registro explícito do servidor. Vazio quando a homologação fiscal não está armada. */
export function buildSandboxFiscalRegistry(db: Db): readonly FiscalTransport[] {
  if (!isSandboxFiscalTransportArmed()) return [];
  const config = readSandboxFiscalCredentials();
  try {
    return [createEnotasSandboxTransport({
      apiKey: config.apiKey!,
      empresaId: config.empresaId!,
      apiUrl: config.apiUrl,
      loadInvoice: (idempotencyKey) => loadEnotasSandboxInvoice(db, idempotencyKey),
    })];
  } catch {
    return [];
  }
}
