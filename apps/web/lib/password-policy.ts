// Espelho de apps/api/src/password-policy.ts. O servidor continua sendo a
// autoridade: isto existe para a pessoa conhecer a regra ANTES de enviar, em
// vez de descobri-la na recusa. Num fluxo de uso unico, como a redefinicao por
// link, cada recusa depois do envio e uma tentativa gasta com uma regra que
// ninguem mostrou.
//
// Nasceu duplicado dentro de app/cadastro/page.tsx. Fica num lugar so porque
// duas copias de uma politica de senha sao duas chances de divergir do
// servidor, e quem paga a divergencia e sempre quem esta sem acesso a conta.

export const PASSWORD_MIN_LENGTH = 8;
// bcrypt trunca depois disto; o servidor recusa em vez de truncar em silencio.
export const PASSWORD_MAX_BCRYPT_BYTES = 72;

const UPPERCASE_PATTERN = /\p{Lu}/u;
const NUMBER_PATTERN = /\p{N}/u;
const SYMBOL_PATTERN = /[^\p{L}\p{N}\s]/u;

export function passwordCharacterLength(value: string): number {
  // Array.from conta pontos de codigo, nao unidades UTF-16: um emoji vale 1.
  return Array.from(value).length;
}

export function passwordUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export type PasswordCheck = { label: string; complete: boolean };

export function getPasswordChecks(password: string): PasswordCheck[] {
  return [
    { label: 'Pelo menos 8 caracteres', complete: passwordCharacterLength(password) >= PASSWORD_MIN_LENGTH },
    { label: 'Uma letra maiúscula', complete: UPPERCASE_PATTERN.test(password) },
    { label: 'Um número', complete: NUMBER_PATTERN.test(password) },
    { label: 'Um símbolo, como ! @ # $ % & *', complete: SYMBOL_PATTERN.test(password) },
    {
      label: 'Tamanho compatível com o limite de segurança',
      complete: password.length > 0 && passwordUtf8ByteLength(password) <= PASSWORD_MAX_BCRYPT_BYTES,
    },
  ];
}

export function isPasswordStrong(password: string): boolean {
  return getPasswordChecks(password).every((item) => item.complete);
}
