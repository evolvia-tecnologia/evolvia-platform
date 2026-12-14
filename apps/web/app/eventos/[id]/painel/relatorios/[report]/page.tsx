import { redirect } from 'next/navigation';
import EventWorkspace from '../../../../../../components/event-workspace';
import PostEventReports from '../../../../../../components/post-event-reports';
import ReportBenefitsPanel from '../../../../../../components/report-benefits-panel';
import ReportBridgePanel from '../../../../../../components/report-bridge-panel';
import { reportRouteBySlug, reportsHubHref } from '../../../../../../lib/report-routes';

export default async function DedicatedReportPage({
  params,
}: {
  params: Promise<{ id: string; report: string }>;
}) {
  const { id, report: slug } = await params;
  const route = reportRouteBySlug(slug);
  if (!route) redirect(reportsHubHref(id));

  const managementHref = route.managementPath
    ? `/eventos/${encodeURIComponent(id)}${route.managementPath}`
    : '';

  let body: React.ReactNode;
  if (route.kind === 'benefits' && (route.focus === 'discounts' || route.focus === 'courtesy')) {
    body = (
      <ReportBenefitsPanel
        eventId={id}
        focus={route.focus}
        title={route.title}
        managementPath={route.managementPath}
      />
    );
  } else if (route.kind === 'bridge' && !route.sectionIds?.length) {
    body = (
      <ReportBridgePanel
        title={route.title}
        description={route.description}
        managementHref={managementHref}
        managementLabel="Abrir área de gestão"
      />
    );
  } else if (route.kind === 'bridge' && route.sectionIds?.includes('scientific')) {
    body = (
      <>
        <ReportBridgePanel
          title={route.title}
          description={route.description}
          managementHref={managementHref}
          managementLabel="Abrir avaliações científicas"
          pageHeading={false}
        />
        <PostEventReports
          key={`${id}-${slug}`}
          eventId={id}
          focus="scientific"
          pageTitle={route.title}
          managementPath={route.managementPath}
          csvSectionId="scientific"
        />
      </>
    );
  } else if (route.kind === 'bridge' && route.sectionIds?.includes('attendance')) {
    body = (
      <>
        <ReportBridgePanel
          title={route.title}
          description={route.description}
          managementHref={managementHref}
          managementLabel="Abrir controle de acesso"
          pageHeading={false}
        />
        <PostEventReports
          key={`${id}-${slug}`}
          eventId={id}
          focus="attendance"
          pageTitle={route.title}
          managementPath={route.managementPath}
          csvSectionId="attendance"
        />
      </>
    );
  } else {
    body = (
      <PostEventReports
        key={`${id}-${slug}`}
        eventId={id}
        focus={route.focus}
        pageTitle={route.title}
        managementPath={route.managementPath}
        csvSectionId={route.sectionIds?.[0]}
        csvSectionIds={route.focus === 'registration' || route.focus === 'payment' ? route.sectionIds : undefined}
      />
    );
  }

  return (
    <EventWorkspace eventId={id} section="reports" reportSlug={slug}>
      {body}
    </EventWorkspace>
  );
}
