import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JWT_VERIFY_OPTIONS } from './access-shield';
import { PrismaService } from './prisma.service';

export interface AuthenticatedRequest {
  user?: { id: string; email: string };
  headers: { authorization?: string };
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException('Sessão não informada.');
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown; email?: unknown; credentialVersion?: unknown }>(authorization.slice(7), JWT_VERIFY_OPTIONS);
      if (!payload || typeof payload.sub !== 'string' || payload.sub.length < 8 || typeof payload.email !== 'string' || !payload.email.includes('@')) {
        throw new UnauthorizedException('Sessão inválida ou expirada.');
      }
      // Tokens emitidos antes desta mudança só valem para a versão inicial.
      const credentialVersion = payload.credentialVersion === undefined ? 0 : payload.credentialVersion;
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { credentialVersion: true },
      });
      if (!user || user.credentialVersion !== credentialVersion) {
        throw new UnauthorizedException('Sessão inválida ou expirada.');
      }
      request.user = { id: payload.sub, email: payload.email };
      return true;
    } catch { throw new UnauthorizedException('Sessão inválida ou expirada.'); }
  }
}
