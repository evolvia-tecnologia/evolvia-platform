import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from './auth.guard';
import { EventAuthorCommunicationConsentService } from './event-author-communication-consent.service';

// Rotas de OPERADOR, sob o mesmo guarda e o mesmo prefixo de evento das demais
// rotas de comunicação. O portal do autor — consentimento dado pelo próprio
// titular, com procedência AUTHOR_PORTAL — é interface separada e não está
// aqui; a procedência existe justamente para distinguir as duas vias.
@UseGuards(AuthGuard)
@Controller('events/:eventId/communication/author-consent')
export class EventAuthorCommunicationConsentController {
  constructor(private readonly consent: EventAuthorCommunicationConsentService) {}
  @Get()
  list(@Req() request: AuthenticatedRequest, @Param('eventId') eventId: string, @Query('purpose') purpose?: string) {
    return this.consent.list(request.user!.id, eventId, purpose);
  }
  @Get(':personId/history')
  history(@Req() request: AuthenticatedRequest, @Param('eventId') eventId: string,
    @Param('personId') personId: string, @Query('purpose') purpose?: string) {
    return this.consent.history(request.user!.id, eventId, personId, purpose);
  }
  @Post()
  grant(@Req() request: AuthenticatedRequest, @Param('eventId') eventId: string, @Body() raw: unknown) {
    return this.consent.grant(request.user!.id, eventId, raw);
  }
  @Post('revocation')
  revoke(@Req() request: AuthenticatedRequest, @Param('eventId') eventId: string, @Body() raw: unknown) {
    return this.consent.revoke(request.user!.id, eventId, raw);
  }
}
