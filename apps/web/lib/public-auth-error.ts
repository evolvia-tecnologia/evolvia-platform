import { ApiError } from './api';

// Extraido de app/login/page.tsx, onde nasceu: as telas de recuperacao de senha
// precisam da mesma proteccao. Mensagem de erro de autenticacao vai para a tela
// de quem esta sem acesso a conta, entao nada de rastro tecnico, stack nem
// nome de host vazando por ali.

export const PUBLIC_AUTH_ERROR_MAX_LENGTH = 180;
const UNSAFE_PUBLIC_AUTH_ERROR = /[{}\[\]<>]|traceId|stack|ECONN|Failed to fetch|NetworkError|Internal Server|statusCode|at \//iu;
const SAFE_PUBLIC_AUTH_ERROR = /^[\p{L}\p{N}\s.,;:!?()'’"%+\-–—/]+$/u;

export function isSafePublicAuthMessage(message: string): boolean {
  const normalized = message.trim();
  if (!normalized || normalized.length > PUBLIC_AUTH_ERROR_MAX_LENGTH) return false;
  if (!/\s/u.test(normalized) || UNSAFE_PUBLIC_AUTH_ERROR.test(normalized)) return false;
  return SAFE_PUBLIC_AUTH_ERROR.test(normalized);
}

export function toPublicAuthError(reason: unknown, fallback: string): string {
  if (reason instanceof ApiError && isSafePublicAuthMessage(reason.message)) {
    return reason.message.trim();
  }
  return fallback;
}
