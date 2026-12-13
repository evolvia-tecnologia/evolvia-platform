import { redirect } from 'next/navigation';
import EventDesk from '../../../../../../components/event-desk';
import EventWorkspace from '../../../../../../components/event-workspace';
import { deskModeFromSlug } from '../../../../../../lib/desk-routes';

export default async function CheckInModePage({
  params,
}: {
  params: Promise<{ id: string; modo: string }>;
}) {
  const { id, modo } = await params;
  const mode = deskModeFromSlug(modo);
  if (!mode) redirect(`/eventos/${encodeURIComponent(id)}/painel/check-in`);
  return (
    <EventWorkspace eventId={id} section="check-in" contentTag="div">
      <EventDesk eventId={id} initialMode={mode} />
    </EventWorkspace>
  );
}
