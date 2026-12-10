import EventWorkspace from '../../../../../../components/event-workspace';
import EventCommunicationAuthorConsent from '../../../../../../components/event-communication-author-consent';

export default async function EventAuthorConsentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <EventWorkspace eventId={id} section="communication" contentTag="div">
      <EventCommunicationAuthorConsent eventId={id} />
    </EventWorkspace>
  );
}
