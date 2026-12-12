import { createHmac } from 'node:crypto';

// A deterministic, opaque 96-bit alias. The caller must persist a unique
// mapping scoped to the organization and event before exposing this value.
// It is not a replacement for reservation status or operator authorization.
export function compactCredentialAlias(eventId: string, organizationId: string, reservationId: string, secret: string): string {
  if (![eventId, organizationId, reservationId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 128)
    || typeof secret !== 'string' || secret.length < 32) {
    throw new Error('Configuração da credencial indisponível.');
  }
  const digest = createHmac('sha256', secret)
    .update(JSON.stringify(['evolvia:compact-credential:v2', organizationId, eventId, reservationId]))
    .digest('hex').slice(0, 24);
  return '92' + BigInt('0x' + digest).toString(10).padStart(30, '0');
}

export function isCompactCredentialAlias(value: unknown): value is string {
  return typeof value === 'string' && /^92[0-9]{30}$/u.test(value)
    && BigInt(value.slice(2)) < (1n << 96n);
}
