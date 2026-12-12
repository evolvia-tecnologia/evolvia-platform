import { isIP } from 'node:net';
import { URL } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Canonicalize IPv6 and mapped IPv4, including the form emitted by Node sockets.
function canonicalIp(value: string): string | null {
  if (value.includes('%')) return null;
  const family = isIP(value);
  if (family === 4) return value;
  if (family !== 6) return null;
  const address = new URL('http://[' + value + ']/').hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (!mapped) return address;
  const hi = parseInt(mapped[1], 16);
  const lo = parseInt(mapped[2], 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

/** Explicit exact peer addresses only. Empty configuration trusts no proxy. */
export function trustedProxyPolicy(raw: string | undefined): (address: string, hop: number) => boolean {
  const configured = raw?.trim() ?? '';
  const peers = new Set<string>();
  if (configured) {
    for (const item of configured.split(',')) {
      const address = canonicalIp(item.trim());
      if (!address || address === '0.0.0.0' || address === '::') {
        throw new Error('EVOLVIA_TRUSTED_PROXY_IPS deve conter somente IPs individuais válidos.');
      }
      peers.add(address);
    }
  }
  // Only the socket peer, never another address supplied in a forwarded chain.
  return (address, hop) => hop === 0 && peers.has(canonicalIp(address) ?? '');
}

export function configureTrustedProxy(app: Pick<NestExpressApplication, 'set'>, raw: string | undefined): void {
  app.set('trust proxy', trustedProxyPolicy(raw));
}

/** Only the already resolved Express IP (or socket fallback) is used. Invalid
 * values share a single restrictive bucket; never hash arbitrary header text. */
export function masterRateLimitOrigin(ip: string | undefined, socketIp: string | undefined): string {
  return canonicalIp(ip ?? socketIp ?? '') ?? 'unknown';
}
