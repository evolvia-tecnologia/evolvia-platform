'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api';
import styles from './nfse-sandbox-organizer.module.css';

type EmissionState =
  | 'NOT_AUTHORIZED'
  | 'AUTHORIZED'
  | 'SENDING'
  | 'UNKNOWN'
  | 'ISSUED'
  | 'FAILED'
  | string;

type ReceiptItem = {
  id: string;
  number: string;
  amountCents: number;
  paidAt: string;
  draftReady: boolean;
  prepared: boolean;
  emissionState: EmissionState | null;
  documentIssuanceAvailable: boolean;
};

type ReceiptPage = {
  environment: 'SANDBOX';
  transportAvailable: boolean;
  items: ReceiptItem[];
};

type Draft = {
  idempotencyKey: string;
  issuerId: string;
  recipientId: string;
  serviceCode: string;
  municipalityIbgeCode: string;
  amountCents: number;
  status: string;
  issueAuthorized: false;
};

type EmissionStatus = {
  environment: 'SANDBOX';
  state: EmissionState;
  prepared: boolean;
  attempts: number;
  lastTransitionAt: string | null;
  recoveryRequired: boolean;
  documentIssuanceAvailable: boolean;
};

type Preparation = {
  environment: 'SANDBOX';
  status: 'PREPARED';
  provider: string;
  preparedAt: string;
  idempotencyKey: string;
  issueAuthorized: false;
};

const stateLabel: Record<string, string> = {
  NOT_AUTHORIZED: 'Aguardando autorização',
  AUTHORIZED: 'Autorizada para envio',
  SENDING: 'Enviando ao provedor',
  UNKNOWN: 'Aguardando confirmação do provedor',
  ISSUED: 'Emitida no Sandbox',
  FAILED: 'Falha no Sandbox',
};

function money(cents: number) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function nextAction(item: ReceiptItem, status: EmissionStatus | null): string {
  if (!item.draftReady) return 'Criar prévia fiscal';
  if (!item.prepared && !(status?.prepared)) return 'Preparar Sandbox';
  const state = status?.state ?? item.emissionState ?? 'NOT_AUTHORIZED';
  if (state === 'NOT_AUTHORIZED') return 'Autorizar emissão Sandbox';
  if (state === 'AUTHORIZED' || (state === 'FAILED')) return 'Processar no Sandbox';
  if (status?.recoveryRequired || state === 'UNKNOWN' || state === 'SENDING') return 'Conciliar no Sandbox';
  if (state === 'ISSUED') return 'Emitida';
  return 'Atualizar situação';
}

export default function NfseSandboxOrganizer({ eventId, organizationId }: { eventId: string; organizationId: string }) {
  return <Panel key={`${eventId}:${organizationId}`} eventId={eventId} organizationId={organizationId} />;
}

function Panel({ eventId, organizationId }: { eventId: string; organizationId: string }) {
  const [page, setPage] = useState<ReceiptPage | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [status, setStatus] = useState<EmissionStatus | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [municipalityIbgeCode, setMunicipalityIbgeCode] = useState('');
  const [serviceCode, setServiceCode] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const processing = useRef(false);

  const selected = page?.items.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setNotice('');
    setPage(null);
    setStatus(null);
    api<ReceiptPage>(`/events/${encodeURIComponent(eventId)}/financial-responsibility/receipts`)
      .then((result) => {
        if (!active) return;
        if (result.environment !== 'SANDBOX' || !Array.isArray(result.items)) {
          throw new Error('Resposta inesperada da lista fiscal.');
        }
        setPage(result);
        setSelectedId((current) => {
          if (current && result.items.some((item) => item.id === current)) return current;
          return result.items[0]?.id ?? '';
        });
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar os recibos fiscais.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [eventId, refresh]);

  useEffect(() => {
    if (!selectedId || !page) {
      setStatus(null);
      setIdempotencyKey('');
      return;
    }
    let active = true;
    const item = page.items.find((row) => row.id === selectedId);
    if (!item?.draftReady) {
      setStatus(null);
      setIdempotencyKey('');
      return;
    }
    Promise.allSettled([
      api<Draft>(`/events/${encodeURIComponent(eventId)}/financial-responsibility/receipts/${encodeURIComponent(selectedId)}/nfse-draft`),
      api<EmissionStatus>(`/events/${encodeURIComponent(eventId)}/financial-responsibility/receipts/${encodeURIComponent(selectedId)}/nfse-sandbox/emission`),
    ]).then(([draftResult, emissionResult]) => {
      if (!active) return;
      if (draftResult.status === 'fulfilled') {
        setIdempotencyKey(draftResult.value.idempotencyKey);
        setMunicipalityIbgeCode(draftResult.value.municipalityIbgeCode);
        setServiceCode(draftResult.value.serviceCode);
        setRecipientId(draftResult.value.recipientId);
      }
      if (emissionResult.status === 'fulfilled') setStatus(emissionResult.value);
      else setStatus(null);
    });
    return () => { active = false; };
  }, [eventId, selectedId, page]);

  async function runStep(event: FormEvent) {
    event.preventDefault();
    if (!selected || busy || processing.current) return;
    processing.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const base = `/events/${encodeURIComponent(eventId)}/financial-responsibility/receipts/${encodeURIComponent(selected.id)}`;
    try {
      if (!selected.draftReady) {
        const municipality = municipalityIbgeCode.trim();
        const service = serviceCode.trim();
        const recipient = recipientId.trim();
        if (!/^\d{7}$/u.test(municipality) || !/^[A-Za-z0-9.\-]{1,20}$/u.test(service) || !/^[A-Za-z0-9_-]{1,128}$/u.test(recipient)) {
          throw new Error('Informe município IBGE (7 dígitos), código de serviço e identificador do tomador válidos.');
        }
        const draft = await api<Draft>(`${base}/nfse-draft`, {
          method: 'PUT',
          body: JSON.stringify({
            issuerId: organizationId,
            recipientId: recipient,
            serviceCode: service,
            municipalityIbgeCode: municipality,
          }),
        });
        setIdempotencyKey(draft.idempotencyKey);
        setNotice(`Prévia fiscal criada para o recibo ${selected.number}.`);
      } else if (!selected.prepared && !(status?.prepared)) {
        const preparation = await api<Preparation>(`${base}/nfse-sandbox/preparation`, { method: 'PUT' });
        if (preparation.environment !== 'SANDBOX' || preparation.status !== 'PREPARED' || !preparation.idempotencyKey) {
          throw new Error('Preparação Sandbox não confirmada.');
        }
        setIdempotencyKey(preparation.idempotencyKey);
        setNotice(`Sandbox preparado para o recibo ${selected.number}.`);
      } else {
        const state = status?.state ?? selected.emissionState ?? 'NOT_AUTHORIZED';
        if (state === 'NOT_AUTHORIZED') {
          if (!/^[a-f0-9]{64}$/u.test(idempotencyKey)) {
            throw new Error('Chave de idempotência ausente. Atualize a lista antes de autorizar.');
          }
          const authorized = await api<EmissionStatus>(`${base}/nfse-sandbox/emission/authorization`, {
            method: 'POST',
            body: JSON.stringify({
              confirmation: 'EMITIR_NFSE',
              environment: 'SANDBOX',
              provider: 'enotas',
              idempotencyKey,
            }),
          });
          setStatus(authorized);
          setNotice(`Emissão autorizada para o recibo ${selected.number}.`);
        } else if (state === 'AUTHORIZED' || state === 'FAILED') {
          const processed = await api<EmissionStatus>(`${base}/nfse-sandbox/emission/processing`, { method: 'POST' });
          setStatus(processed);
          setNotice(processed.state === 'ISSUED'
            ? `NFS-e Sandbox emitida para o recibo ${selected.number}.`
            : `Processamento registrado (${stateLabel[processed.state] ?? processed.state}).`);
        } else if (status?.recoveryRequired || state === 'UNKNOWN' || state === 'SENDING') {
          const reconciled = await api<EmissionStatus>(`${base}/nfse-sandbox/emission/reconciliation`, { method: 'POST' });
          setStatus(reconciled);
          setNotice(reconciled.state === 'ISSUED'
            ? `NFS-e Sandbox conciliada para o recibo ${selected.number}.`
            : `Conciliação atualizada (${stateLabel[reconciled.state] ?? reconciled.state}).`);
        } else if (state === 'ISSUED') {
          setNotice(`O recibo ${selected.number} já possui documento fiscal Sandbox.`);
        } else {
          throw new Error('Situação fiscal não permite nova ação. Atualize a lista.');
        }
      }
      setRefresh((current) => current + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 503) {
        setError('Homologação fiscal indisponível neste ambiente. Sem credenciais Sandbox a emissão permanece fechada.');
      } else {
        setError(reason instanceof Error ? reason.message : 'Não foi possível concluir a etapa fiscal.');
      }
    } finally {
      processing.current = false;
      setBusy(false);
    }
  }

  return <section className={styles.panel} aria-labelledby="nfse-sandbox-title" aria-busy={loading || busy}>
    <h1 id="nfse-sandbox-title">NFS-e Sandbox</h1>
    <p>
      Jornada de homologação fiscal para recibos pagos. Produção permanece desligada.
      Autorizar ou processar não gera obrigação tributária real sem ambiente e credenciais autorizados.
    </p>
    {loading && <p role="status">Carregando recibos fiscais…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {page && !page.transportAvailable && <p className={styles.note} role="status">
      Transporte Sandbox não configurado neste servidor. A lista permanece disponível; processamento e conciliação respondem indisponível até as credenciais autorizadas.
    </p>}
    <div className={styles.filters}>
      <button type="button" disabled={loading || busy} onClick={() => setRefresh((current) => current + 1)}>
        Atualizar recibos
      </button>
    </div>
    {page && page.items.length === 0 && !loading && <p role="status">Nenhum recibo pago elegível neste evento.</p>}
    {page && page.items.length > 0 && <>
      <table className={styles.table}>
        <caption>Recibos pagos elegíveis</caption>
        <thead>
          <tr>
            <th scope="col">Recibo</th>
            <th scope="col">Valor</th>
            <th scope="col">Pago em</th>
            <th scope="col">Situação fiscal</th>
          </tr>
        </thead>
        <tbody>
          {page.items.map((item) => {
            const label = item.documentIssuanceAvailable
              ? stateLabel.ISSUED
              : stateLabel[item.emissionState ?? ''] ?? (item.prepared ? 'Sandbox preparado' : item.draftReady ? 'Prévia pronta' : 'Sem prévia');
            return <tr key={item.id}>
              <th scope="row">
                <label>
                  <input
                    type="radio"
                    name="nfse-receipt"
                    checked={selectedId === item.id}
                    onChange={() => setSelectedId(item.id)}
                    disabled={busy}
                  />
                  {' '}{item.number}
                </label>
              </th>
              <td>{money(item.amountCents)}</td>
              <td>{new Date(item.paidAt).toLocaleString('pt-BR')}</td>
              <td>{label}</td>
            </tr>;
          })}
        </tbody>
      </table>

      {selected && <form className={styles.setup} onSubmit={(event) => void runStep(event)}>
        <h2>Etapa do recibo {selected.number}</h2>
        <p className={styles.note}>
          Situação atual: {status
            ? (stateLabel[status.state] ?? status.state)
            : (selected.documentIssuanceAvailable
              ? stateLabel.ISSUED
              : stateLabel[selected.emissionState ?? ''] ?? (selected.prepared ? 'Sandbox preparado' : selected.draftReady ? 'Prévia pronta' : 'Sem prévia'))}
          {status?.recoveryRequired ? ' · recuperação necessária' : ''}
        </p>
        {!selected.draftReady && <>
          <label>Município IBGE (7 dígitos)
            <input
              value={municipalityIbgeCode}
              onChange={(event) => setMunicipalityIbgeCode(event.target.value)}
              inputMode="numeric"
              autoComplete="off"
              required
              maxLength={7}
            />
          </label>
          <label>Código de serviço municipal
            <input
              value={serviceCode}
              onChange={(event) => setServiceCode(event.target.value)}
              autoComplete="off"
              required
              maxLength={20}
            />
          </label>
          <label>Identificador do tomador
            <input
              value={recipientId}
              onChange={(event) => setRecipientId(event.target.value)}
              autoComplete="off"
              required
              maxLength={128}
            />
          </label>
          <p className={styles.note}>O emissor é a organização do evento ({organizationId}).</p>
        </>}
        <div className={styles.actions}>
          <button
            type="submit"
            disabled={
              busy
              || selected.documentIssuanceAvailable
              || status?.state === 'ISSUED'
              // Sem transporte armado só a prévia é permitida; demais etapas falham fechado no servidor.
              || (Boolean(selected.draftReady) && page !== null && !page.transportAvailable)
            }
          >
            {busy ? 'Executando…' : nextAction(selected, status)}
          </button>
        </div>
      </form>}
    </>}
  </section>;
}
