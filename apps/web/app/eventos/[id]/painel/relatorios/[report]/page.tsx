import { redirect } from 'next/navigation';
import EventWorkspace from '../../../../../../components/event-workspace';
import PostEventReports from '../../../../../../components/post-event-reports';
import ReportsSubnav from '../../../../../../components/reports-subnav';
import { reportRouteBySlug, reportsHubHref } from '../../../../../../lib/report-routes';

export default async function DedicatedReportPage({
  params,
}: {
  params: Promise<{ id: string; report: string }>;
}) {
  const { id, report: slug } = await params;
  const route = reportRouteBySlug(slug);
  if (!route) redirect(reportsHubHref(id));

  if (route.kind === 'module' && route.modulePath) {
    redirect(`/eventos/${encodeURIComponent(id)}${route.modulePath}`);
  }

  return (
    <EventWorkspace eventId={id} section="reports">
      <ReportsSubnav eventId={id} />
      <PostEventReports
        key={`${id}-${slug}`}
        eventId={id}
        initialSection={route.sectionId ?? 'all'}
        pageTitle={route.title}
        exportsFocus={route.kind === 'exports'}
      />
    </EventWorkspace>
  );
}
