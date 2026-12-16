import { ConflictException, Injectable } from '@nestjs/common';
import { EventStatus } from '@prisma/client';

const FOUNDATION_MUTABLE_STATUSES = new Set<EventStatus>(Object.values(EventStatus));

export function isFoundationMutable(status: EventStatus): boolean {
  return FOUNDATION_MUTABLE_STATUSES.has(status);
}

@Injectable()
export class EventMutationPolicy {
  assertFoundationMutable(status: EventStatus): void {
    if (isFoundationMutable(status)) return;

    throw new ConflictException({
      code: 'INVALID_EVENT_STATE',
      message: 'O estado do evento é inválido.',
      context: { eventStatus: status },
    });
  }

  statusAfterFoundationCompletion(currentStatus: EventStatus): EventStatus {
    this.assertFoundationMutable(currentStatus);
    return currentStatus === EventStatus.DRAFT ? EventStatus.SETUP : currentStatus;
  }
}
