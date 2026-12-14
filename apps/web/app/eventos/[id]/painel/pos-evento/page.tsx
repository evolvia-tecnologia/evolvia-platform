import { redirect } from 'next/navigation';
import { reportsHubHref } from '../../../../../lib/report-routes';

/** Compatibilidade segura: /painel/pos-evento → hub de relatórios. */
export default async function PosEventoRedirectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(reportsHubHref(id));
}
