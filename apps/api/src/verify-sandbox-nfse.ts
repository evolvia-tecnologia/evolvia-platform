/**
 * G2.14 — verificador operacional SANDBOX da NFS-e (eNotas/Nota Gateway).
 * Somente organização/município/provedor autorizados. Sem PII, tokens ou corpo do provedor no retorno.
 */
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { readExternalProviderJson } from './external-provider-json';

class VerificationError extends Error {}

function readConfig(env: NodeJS.ProcessEnv) {
  const organizationId = env.EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID?.trim();
  const municipality = env.EVOLVIA_NFSE_SANDBOX_MUNICIPALITY?.trim();
  const provider = env.EVOLVIA_NFSE_SANDBOX_PROVIDER?.trim();
  const apiKey = env.EVOLVIA_NFSE_SANDBOX_API_KEY?.trim();
  const empresaId = env.EVOLVIA_NFSE_SANDBOX_EMPRESA_ID?.trim();
  const apiUrl = (env.EVOLVIA_NFSE_SANDBOX_API_URL?.trim() || 'https://api.notagateway.com.br').replace(/\/+$/u, '');
  if (!organizationId || !municipality || provider !== 'enotas' || !apiKey || !empresaId) {
    throw new VerificationError('Configuração de homologação incompleta.');
  }
  if (apiUrl !== 'https://api.notagateway.com.br' && apiUrl !== 'https://api.enotasgw.com.br') {
    throw new VerificationError('URL fiscal sandbox não autorizada.');
  }
  if (!/^[A-Za-z0-9_-]{8,64}$/u.test(empresaId) || apiKey.length < 16) {
    throw new VerificationError('Configuração de homologação incompleta.');
  }
  return { organizationId, municipality, provider, apiKey, empresaId, apiUrl };
}

export async function verifySandboxNfse(
  db: Pick<PrismaClient, '$queryRaw'>,
  eventId: string,
  receiptId: string,
  env: NodeJS.ProcessEnv = process.env,
  transport: typeof fetch = fetch,
) {
  const config = readConfig(env);
  if (!eventId?.trim() || !receiptId?.trim()) throw new VerificationError('Configuração de homologação incompleta.');

  const [row] = await db.$queryRaw<Array<{
    idempotencyKey: string;
    providerReference: string | null;
    state: string;
    amountCents: number;
    lastTransitionAt: Date;
  }>>`
    SELECT d."idempotencyKey", i."providerReference", i.state, r."amountCents", i."lastTransitionAt"
    FROM "FiscalInvoiceEmission" i
    JOIN "FiscalReceiptDraft" d ON d."receiptId" = i."receiptId"
    JOIN "EventRegistrationPaymentReceipt" r ON r.id = i."receiptId"
      AND r."organizationId" = d."issuerId" AND r."eventId" = ${eventId}
    WHERE i."receiptId" = ${receiptId}
      AND r."organizationId" = ${config.organizationId}
      AND i.environment = 'SANDBOX'
      AND i.provider = 'enotas'
      AND i.state = 'ISSUED'
      AND d."sandboxProvider" = 'enotas'
      AND d."municipalityIbgeCode" = ${config.municipality}
      AND d."sandboxPreparedAt" IS NOT NULL
    LIMIT 1`.catch(() => {
    throw new VerificationError('Consulta ao banco de homologação indisponível.');
  });
  if (!row?.idempotencyKey || !row.providerReference) {
    throw new VerificationError('Emissão fiscal sandbox não comprovada localmente.');
  }

  const url = `${config.apiUrl}/v1/empresas/${encodeURIComponent(config.empresaId)}/nfes/porIdExterno/${encodeURIComponent(row.idempotencyKey)}`;
  let response: Response;
  try {
    response = await transport(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Basic ${config.apiKey}`,
        Accept: 'application/json',
        'User-Agent': 'Evolvia',
      },
    });
  } catch {
    throw new VerificationError('Consulta ao provedor fiscal sandbox indisponível.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new VerificationError('Confirmação do provedor pendente.');
  }
  const body = await readExternalProviderJson(response).catch(() => {
    throw new VerificationError('Confirmação do provedor pendente.');
  }) as { status?: unknown; nfeId?: unknown; id?: unknown };
  const nfeId = typeof body?.nfeId === 'string' ? body.nfeId : typeof body?.id === 'string' ? body.id : null;
  if (body?.status !== 'Autorizada' || nfeId !== row.providerReference) {
    throw new VerificationError('Confirmação do provedor pendente.');
  }

  const evidenceHash = createHash('sha256').update(JSON.stringify([
    'nfse-enotas-sandbox-v1',
    config.organizationId,
    eventId,
    receiptId,
    row.idempotencyKey,
    row.providerReference,
    row.amountCents,
    row.lastTransitionAt.toISOString(),
  ])).digest('hex');

  return {
    environment: 'SANDBOX' as const,
    status: 'ISSUED' as const,
    amountCents: row.amountCents,
    evidenceHash,
  };
}

export { VerificationError as SandboxNfseVerificationError };
