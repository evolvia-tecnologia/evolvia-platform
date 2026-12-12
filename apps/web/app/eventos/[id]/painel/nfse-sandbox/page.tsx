'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import EventWorkspace from '../../../../../components/event-workspace';
import NfseSandboxOrganizer from '../../../../../components/nfse-sandbox-organizer';
import { api, getToken } from '../../../../../lib/api';

type FinancialScope = {
  event: { id: string; organizationId: string };
};

export default function EventNfseSandboxPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const router = useRouter();
  const [organizationId, setOrganizationId] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    if (!id) {
      setLoading(false);
      setError('Escolha um evento para abrir a NFS-e Sandbox.');
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    setOrganizationId('');
    api<FinancialScope>(`/events/${encodeURIComponent(id)}/financial-responsibility`)
      .then((result) => {
        if (!active || result.event.id !== id) return;
        setOrganizationId(result.event.organizationId);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível abrir a NFS-e Sandbox.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, router]);

  if (!id) return <p role="alert">Escolha um evento para abrir a NFS-e Sandbox.</p>;

  return <EventWorkspace eventId={id} section="financial" contentTag="div">
    <main id="main-content">
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Carregando contexto financeiro…</p>}
      {!loading && organizationId && <NfseSandboxOrganizer eventId={id} organizationId={organizationId} />}
    </main>
  </EventWorkspace>;
}
