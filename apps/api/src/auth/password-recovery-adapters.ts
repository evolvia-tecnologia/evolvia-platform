import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { PrismaService } from '../prisma.service';
import { readDeliveryConfig } from '../registration-confirmation-mail.policy';
import type {
  PasswordRecoveryAudit,
  PasswordRecoveryAuditOutcome,
  PasswordRecoveryDelivery,
  PasswordRecoveryDiagnostics,
  PasswordRecoveryOperation,
  PasswordRecoveryOperationalStage,
} from './password-recovery-request.service';

// O fluxo de recuperacao ja existia inteiro em src/auth/, testado, e sem nada
// ligado a modulo ou controller. Faltavam as tres pontas de fora: onde a
// auditoria grava, onde o diagnostico sai e por onde o e-mail parte. Sao estas.

export const PASSWORD_RECOVERY_DELIVERY_KIND = 'password-recovery';
const DELIVERY_TIMEOUT_MS = 10_000;

export class PasswordRecoveryDeliveryUnavailableError extends Error {
  constructor() {
    super('Entrega de recuperacao de senha nao configurada.');
    this.name = 'PasswordRecoveryDeliveryUnavailableError';
  }
}

/**
 * Grava em PasswordRecoveryAuditEvent, e nao em AuditLog: AuditLog exige
 * organizationId com chave estrangeira restritiva, e quem pede recuperacao de
 * senha pode nao pertencer a organizacao nenhuma. O schema ja previu a tabela
 * dedicada, com o mesmo formato de action, outcome e subjectUserId.
 */
export class PrismaPasswordRecoveryAudit implements PasswordRecoveryAudit {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: Readonly<{
    action: PasswordRecoveryOperation;
    outcome: PasswordRecoveryAuditOutcome;
    subjectUserId?: string;
  }>): Promise<void> {
    await this.prisma.passwordRecoveryAuditEvent.create({
      data: {
        action: input.action,
        outcome: input.outcome,
        subjectUserId: input.subjectUserId ?? null,
      },
    });
  }
}

/**
 * Registra apenas operacao e estagio. Nao sai daqui e-mail, token, identificador
 * nem id de usuario: o diagnostico serve para saber onde o fluxo quebrou, e o
 * log de aplicacao nao e lugar de dado de quem esta recuperando a conta.
 */
export class LoggerPasswordRecoveryDiagnostics implements PasswordRecoveryDiagnostics {
  private readonly logger = new Logger('PasswordRecovery');

  async capture(input: Readonly<{
    operation: PasswordRecoveryOperation;
    stage: PasswordRecoveryOperationalStage;
  }>): Promise<void> {
    this.logger.error(`${input.operation}:${input.stage}`);
  }
}

/**
 * Entrega pelo mesmo relay que ja envia confirmacao de inscricao e aviso
 * cientifico, com um kind proprio. O corpo nao leva evento nem protocolo,
 * porque recuperacao de senha nao tem nenhum dos dois.
 */
export class RelayPasswordRecoveryDelivery implements PasswordRecoveryDelivery {
  constructor(
    private readonly config: Readonly<{
      endpoint: string;
      token: string;
      sender: string;
      publicBaseUrl: string;
    }>,
    private readonly post: (
      url: string,
      body: string,
      headers: Record<string, string>,
    ) => Promise<number> = postDelivery,
  ) {}

  async send(input: Readonly<{ recipient: string; token: string; expiresAt: Date }>): Promise<void> {
    const url = new URL('/redefinir-senha', this.config.publicBaseUrl);
    url.searchParams.set('token', input.token);
    const body = JSON.stringify({
      kind: PASSWORD_RECOVERY_DELIVERY_KIND,
      sender: this.config.sender,
      recipient: input.recipient,
      resetUrl: url.toString(),
      expiresAt: input.expiresAt.toISOString(),
    });
    const status = await this.post(this.config.endpoint, body, {
      Authorization: `Bearer ${this.config.token}`,
      'Content-Type': 'application/json',
    });
    // Recusa do relay tem de virar excecao: o servico chamador revoga o token
    // e audita DELIVERY_FAILED. Engolir aqui deixaria token valido solto sem
    // ninguem para receber o link.
    if (status < 200 || status >= 300) throw new PasswordRecoveryDeliveryUnavailableError();
  }
}

/**
 * Sem as variaveis de entrega, nada e enviado. Esta implementacao existe para
 * que a ausencia de configuracao falhe alto em vez de passar em silencio; o
 * controller recusa o pedido antes de chegar aqui.
 */
export class UnavailablePasswordRecoveryDelivery implements PasswordRecoveryDelivery {
  async send(): Promise<void> {
    throw new PasswordRecoveryDeliveryUnavailableError();
  }
}

export function createPasswordRecoveryDelivery(
  env: NodeJS.ProcessEnv,
): PasswordRecoveryDelivery {
  const config = readDeliveryConfig(env);
  if (!config) return new UnavailablePasswordRecoveryDelivery();
  return new RelayPasswordRecoveryDelivery(config);
}

export const PASSWORD_RECOVERY_MIN_PEPPER_LENGTH = 32;

/**
 * Pepper de boot. O construtor do servico recusa pepper curto e derrubaria a
 * API inteira enquanto a variavel nao existir, entao a fabrica usa um valor
 * aleatorio por processo. Isso nao liga o fluxo: quem decide se ele atende e
 * isPasswordRecoveryConfigured, e com pepper aleatorio a resposta e nao.
 */
export function readPasswordRecoveryPepper(value: string | undefined): string {
  const pepper = value?.trim() ?? '';
  if (pepper.length >= PASSWORD_RECOVERY_MIN_PEPPER_LENGTH) return pepper;
  return randomBytes(32).toString('hex');
}

export function isPasswordRecoveryDeliveryConfigured(env: NodeJS.ProcessEnv): boolean {
  return readDeliveryConfig(env) !== null;
}

/**
 * Chave de ativacao, separada da configuracao de proposito. Preencher as
 * variaveis de entrega e os peppers nao basta: a virada e um ato deliberado.
 * Sem isso, os segredos entrariam no ambiente e o fluxo passaria a prometer
 * e-mail no mesmo instante — possivelmente antes de o relay aceitar o kind
 * password-recovery, o que faria a plataforma prometer o que ninguem envia.
 */
export function isPasswordRecoveryEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.PASSWORD_RECOVERY_ENABLED?.trim().toLowerCase() === 'true';
}

/**
 * Interruptor de incidente, separado da chave de ativacao porque responde a
 * outra pergunta. Desligar PASSWORD_RECOVERY_ENABLED impede pedidos novos e
 * deixa os links ja enviados funcionarem ate expirarem, que e o certo numa
 * parada de rotina: ninguem fica preso no meio do caminho. Mas se o motivo da
 * parada for vazamento de token ou comprometimento do relay, o que se quer e
 * cortar tambem a troca de senha, e para isso serve esta variavel. O padrao
 * ausente preserva o comportamento de rotina.
 */
export function isPasswordResetDisabled(env: NodeJS.ProcessEnv): boolean {
  return env.PASSWORD_RECOVERY_RESET_DISABLED?.trim().toLowerCase() === 'true';
}

/**
 * O fluxo so atende quando tudo esta no lugar: chave de ativacao ligada,
 * entrega configurada e os dois peppers presentes. Faltando qualquer um, o
 * controller recusa com 503 em vez de gerar token que ninguem recebe.
 */
export function isPasswordRecoveryConfigured(env: NodeJS.ProcessEnv): boolean {
  if (!isPasswordRecoveryEnabled(env)) return false;
  if (!isPasswordRecoveryDeliveryConfigured(env)) return false;
  const identifier = env.PASSWORD_RECOVERY_IDENTIFIER_PEPPER?.trim() ?? '';
  const origin = env.PASSWORD_RECOVERY_ORIGIN_PEPPER?.trim() ?? '';
  return identifier.length >= PASSWORD_RECOVERY_MIN_PEPPER_LENGTH
    && origin.length >= PASSWORD_RECOVERY_MIN_PEPPER_LENGTH;
}

async function postDelivery(
  url: string,
  body: string,
  headers: Record<string, string>,
): Promise<number> {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers,
    body,
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  });
  try {
    return response.status;
  } finally {
    await response.body?.cancel().catch(() => undefined);
  }
}
