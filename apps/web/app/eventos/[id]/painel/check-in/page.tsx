import { redirect } from 'next/navigation';

export default async function CheckInPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/eventos/${encodeURIComponent(id)}/painel/check-in/busca`);
}
