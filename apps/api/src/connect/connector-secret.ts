import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type ConnectorScope = Readonly<{ organizationId: string; eventId: string; connector: string }>;

function key(value: string | undefined): Buffer {
  if (!value || !/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new Error('Connector encryption key unavailable.');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== value) throw new Error('Connector encryption key invalid.');
  return bytes;
}
function aad(scope: ConnectorScope): Buffer {
  if (!scope || typeof scope !== 'object') throw new Error('Invalid connector scope.');
  for (const value of [scope.organizationId, scope.eventId, scope.connector]) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) throw new Error('Invalid connector scope.');
  }
  return Buffer.from(JSON.stringify(['evolvia-connect', 1, scope.organizationId, scope.eventId, scope.connector]));
}
export function sealConnectorSecret(secret: string, scope: ConnectorScope, encodedKey = process.env.EVOLVIA_CONNECT_KEY): string {
  if (typeof secret !== 'string' || !secret.length || Buffer.byteLength(secret) > 4096) throw new Error('Invalid connector secret.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(encodedKey), iv);
  cipher.setAAD(aad(scope));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}
export function openConnectorSecret(envelope: string, scope: ConnectorScope, encodedKey = process.env.EVOLVIA_CONNECT_KEY): string {
  if (typeof envelope !== 'string' || envelope.length > 5600) throw new Error('Invalid connector envelope.');
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1' || parts.slice(1).some(part => !/^[A-Za-z0-9_-]+$/u.test(part))) throw new Error('Invalid connector envelope.');
  const [iv, tag, ciphertext] = parts.slice(1).map(part => Buffer.from(part, 'base64url'));
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length || ciphertext.length > 4096) throw new Error('Invalid connector envelope.');
  const decipher = createDecipheriv('aes-256-gcm', key(encodedKey), iv);
  decipher.setAAD(aad(scope));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
