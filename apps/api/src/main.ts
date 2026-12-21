import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import {
  describeEmailDeliveryReadiness,
  describePasswordRecoveryReadiness,
  formatDeliveryWarning,
} from './email-delivery-readiness';
import { PASSWORD_RECOVERY_MIN_PEPPER_LENGTH } from './auth/password-recovery-adapters';
import { GlobalExceptionFilter } from './global-exception.filter';
import { configureHttpBodyParsers } from './http-body-policy';
import { validationExceptionFactory } from './validation-errors';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.disable('x-powered-by');
  configureHttpBodyParsers(app);
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    exceptionFactory: validationExceptionFactory,
  }));
  // Fora de producao o padrao http://localhost:3000 e legitimo, e avisar a
  // cada arranque seria ruido. Em producao ele significa que nenhum e-mail
  // sai, e o silencio sobre isso ja custou dias.
  if (process.env.NODE_ENV === 'production') {
    const logger = new Logger('EmailDelivery');
    const entrega = describeEmailDeliveryReadiness(process.env);
    if (entrega.length > 0) logger.warn(formatDeliveryWarning(entrega));
    for (const item of describePasswordRecoveryReadiness(process.env, PASSWORD_RECOVERY_MIN_PEPPER_LENGTH)) {
      logger.warn(`recuperacao de senha degradada: ${item.variable} ${item.problem}`);
    }
  }
  await app.listen(Number(process.env.PORT ?? 4000), '0.0.0.0');
}
bootstrap();
