import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { assertAccessRate, type AccessShieldRequest, shieldDigest } from './access-shield';
import { MembershipStatus } from '@prisma/client';
import { LoginDto } from './auth/login.dto';
import { ConfirmEmailDto } from './auth/confirm-email.dto';
import { ParticipantRegisterDto } from './auth/participant-register.dto';
import { RegisterDto } from './auth/register.dto';
import { AuthGuard, AuthenticatedRequest } from './auth.guard';
import { AuthService } from './auth.service';
import { PrismaService } from './prisma.service';
import { EmailVerificationService } from './email-verification.service';
import { createPasswordRecoveryOriginKey } from './auth/password-recovery-origin';
import { PasswordRecoveryRateLimitExceededError } from './auth/password-recovery-rate-limiter';
import { PasswordRecoveryRequestService } from './auth/password-recovery-request.service';
import { PasswordRecoveryRequestDto, PasswordResetDto } from './auth/password-recovery.dto';
import {
  PasswordResetPasswordPolicyError,
  PasswordResetRejectedError,
  PasswordResetService,
  PasswordResetUnavailableError,
} from './auth/password-reset.service';
import {
  isPasswordRecoveryConfigured,
  isPasswordResetDisabled,
} from './auth/password-recovery-adapters';

// O cabecalho encaminhado entra na derivacao da origem, com a lista de proxies
// confiaveis vinda do ambiente: sem ela, qualquer um forja o proprio endereco e
// escapa do limite por origem.
type PasswordRecoveryHttpRequest = AccessShieldRequest & {
  headers?: { 'x-forwarded-for'?: string | string[] };
};

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function trustedProxyAddresses(env: NodeJS.ProcessEnv): readonly string[] {
  return (env.PASSWORD_RECOVERY_TRUSTED_PROXIES ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address.length > 0);
}

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly emailVerification: EmailVerificationService,
    private readonly passwordRecovery: PasswordRecoveryRequestService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Post('auth/register')
  register(@Req() request: AccessShieldRequest, @Body() dto: RegisterDto) {
    assertAccessRate(request, 'register', 12);
    return this.auth.register(dto);
  }

  @Post('auth/participant/register')
  registerParticipant(@Req() request: AccessShieldRequest, @Body() dto: ParticipantRegisterDto) {
    assertAccessRate(request, 'participant-register', 5);
    return this.auth.registerParticipant(dto);
  }

  @Post('auth/login')
  login(@Req() request: AccessShieldRequest, @Body() dto: LoginDto) {
    assertAccessRate(request, 'login', 20);
    assertAccessRate(request, `login:${shieldDigest(dto.email.trim().toLowerCase())}`, 8);
    return this.auth.login(dto);
  }

  @Post('auth/email-verification/confirm')
  confirmEmail(@Req() request: AccessShieldRequest, @Body() dto: ConfirmEmailDto) {
    assertAccessRate(request, 'email-confirm', 10);
    return this.emailVerification.confirm(dto.token);
  }

  @UseGuards(AuthGuard)
  @Post('auth/email-verification/request')
  requestEmailVerification(@Req() request: AuthenticatedRequest) {
    return this.emailVerification.issue(request.user!.id);
  }

  @Post('auth/password-recovery')
  async requestPasswordRecovery(
    @Req() request: PasswordRecoveryHttpRequest,
    @Body() dto: PasswordRecoveryRequestDto,
  ) {
    // Sem entrega configurada o pedido e recusado aqui, antes de gerar token.
    // A alternativa seria devolver a resposta publica uniforme ("se o e-mail
    // existir, enviamos instrucoes") sem enviar nada — isto e, mentir para quem
    // esta sem acesso a propria conta.
    if (!isPasswordRecoveryConfigured(process.env)) {
      // code proprio: o filtro so deixa passar a mensagem do 503 que adere
      // explicitamente. Sem ele, quem esta sem acesso a conta le "Ocorreu um
      // erro interno" e acha que a plataforma quebrou.
      throw new ServiceUnavailableException({
        code: 'PASSWORD_RECOVERY_UNAVAILABLE',
        message: 'Recuperação de senha indisponível no momento. Fale com o suporte.',
      });
    }
    assertAccessRate(request, 'password-recovery', 10);
    const originKey = createPasswordRecoveryOriginKey({
      socketAddress: request.socket?.remoteAddress ?? '',
      forwardedFor: firstHeaderValue(request.headers?.['x-forwarded-for']),
      trustedProxyAddresses: trustedProxyAddresses(process.env),
      originPepper: process.env.PASSWORD_RECOVERY_ORIGIN_PEPPER ?? '',
    });
    try {
      return await this.passwordRecovery.request({ email: dto.email, originKey });
    } catch (error) {
      if (error instanceof PasswordRecoveryRateLimitExceededError) {
        throw new HttpException(
          'Muitas tentativas de recuperação. Tente novamente mais tarde.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw error;
    }
  }

  @Post('auth/password-reset')
  async resetPassword(@Req() request: AccessShieldRequest, @Body() dto: PasswordResetDto) {
    // Interruptor de incidente. Fora dele, a redefinicao segue aceitando token
    // valido mesmo com os pedidos novos desligados: link em transito tem de
    // chegar ao fim, ou a parada de rotina deixa gente trancada fora da conta.
    if (isPasswordResetDisabled(process.env)) {
      throw new ServiceUnavailableException({
        code: 'PASSWORD_RESET_SUSPENDED',
        message: 'Redefinição de senha temporariamente suspensa. Tente novamente mais tarde.',
      });
    }
    assertAccessRate(request, 'password-reset', 10);
    try {
      await this.passwordReset.reset({ token: dto.token, newPassword: dto.newPassword });
    } catch (error) {
      // Token invalido, expirado, ja usado ou revogado respondem igual: dizer
      // qual dos quatro entrega ao atacante o estado do token alheio.
      if (error instanceof PasswordResetRejectedError) {
        throw new HttpException(
          'Link de redefinição inválido ou expirado. Peça um novo.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (error instanceof PasswordResetPasswordPolicyError) {
        throw new HttpException(error.message, HttpStatus.BAD_REQUEST);
      }
      if (error instanceof PasswordResetUnavailableError) {
        throw new ServiceUnavailableException({
          code: 'PASSWORD_RESET_UNAVAILABLE',
          message: 'Não foi possível redefinir a senha agora. Tente novamente.',
        });
      }
      throw error;
    }
    return { message: 'Senha redefinida. Entre com a nova senha.' };
  }

  @UseGuards(AuthGuard)
  @Get('me')
  me(@Req() request: AuthenticatedRequest) {
    return this.prisma.user.findUnique({
      where: { id: request.user!.id },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true,
        memberships: {
          where: { status: MembershipStatus.ACTIVE },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            role: true,
            organization: { select: { id: true, name: true, slug: true, status: true } },
          },
        },
      },
    });
  }
}
