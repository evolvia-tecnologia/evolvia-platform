import { redirect } from 'next/navigation';
import { reportsHubHref } from '../../../../../lib/report-routes';

/** Compatibilidade: /painel/relatorios → visão consolidada dedicada. */
export default async function RelatoriosRedirectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(reportsHubHref(id));
}
