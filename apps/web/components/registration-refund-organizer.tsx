'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import styles from './registration-refund.module.css';

type WindowCode = 'NONE' | 'DAYS_30' | 'DAYS_7' | 'DAYS_1' | 'ANYTIME';
type Policy = { window: WindowCode | null; message: string; pending: string | null; version: number | null };
type SandboxStatus = 'PROCESSING' | 'FAILED' | 'RECONCILED';
type Item = { id: string; protocol: string; reason: string; status: string; statusLabel: string; decisionNote: string | null; createdAt: string; preparedAmountCents?: number | null; sandboxPaymentIdentified?: boolean; sandboxProcessingStatus?: SandboxStatus | 'UNKNOWN' | null; canCheckSandboxRetry?: boolean; canRetrySandboxRefund?: boolean };
type RequestPage = { canProcessSandboxRefund?: boolean; items: Item[]; nextCursor: string | null };
type RequestFilter = '' | 'REQUESTED' | 'APPROVED' | 'REJECTED';

const OPTIONS: Array<[WindowCode, string]> = [
  ['NONE', 'Em nenhum momento'],
  ['DAYS_30', 'Até 30 dias antes do início'],
  ['DAYS_7', 'Até 7 dias antes do início'],
  ['DAYS_1', 'Até 1 dia antes do início'],
  ['ANYTIME', 'A qualquer momento'],
];

const sandboxLabels = {
  preparation: 'Preparar valor',
  'sandbox-payment-reference': 'Identificar cobrança de teste',
  'sandbox-processing': 'Processar estorno Pix no Sandbox',
};

function sandboxStep(item: Item): keyof typeof sandboxLabels {
  if (item.preparedAmountCents == null) return 'preparation';
  if (!item.sandboxPaymentIdentified) return 'sandbox-payment-reference';
  return 'sandbox-processing';
}

export default function RegistrationRefundOrganizer({ eventId }: { eventId: string }) {
  return <RefundPanel key={eventId} eventId={eventId} />;
}

function RefundPanel({ eventId }: { eventId: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [windowCode, setWindowCode] = useState<WindowCode>('NONE');
  const [listLoaded, setListLoaded] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('');
  const [refresh, setRefresh] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [canProcessSandbox, setCanProcessSandbox] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const processing = useRef(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setCanProcessSandbox(false);
    setItems([]);
    setNextCursor(null);
    const params = new URLSearchParams();
    if (requestFilter) params.set('status', requestFilter);
    const query = params.toString();
    setListLoaded(false);
    setPolicy(null);
    Promise.allSettled([
      api<Policy>(`/events/${encodeURIComponent(eventId)}/refunds/policy`),
      api<RequestPage>(`/events/${encodeURIComponent(eventId)}/refunds/requests${query ? `?${query}` : ''}`),
    ])
      .then(([policyResult, requestsResult]) => {
        if (!active) return;
        const messages: string[] = [];
        if (policyResult.status === 'fulfilled') {
          setPolicy(policyResult.value);
          setWindowCode(policyResult.value.window ?? 'NONE');
        } else {
          messages.push('Não foi possível carregar a regra de reembolso.');
        }
        if (requestsResult.status === 'fulfilled') {
          setItems(requestsResult.value.items);
          setCanProcessSandbox(requestsResult.value.canProcessSandboxRefund === true);
          setNextCursor(requestsResult.value.nextCursor);
          setListLoaded(true);
        } else {
          messages.push('Não foi possível carregar os pedidos de reembolso.');
        }
        setError(messages.join(' '));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [eventId, requestFilter, refresh]);

  async function loadMore() {
    if (!nextCursor || loading || saving || busyId) return;
    setSaving(true);
    setError('');
    try {
      const params = new URLSearchParams({ cursor: nextCursor });
      if (requestFilter) params.set('status', requestFilter);
      const page = await api<RequestPage>(`/events/${encodeURIComponent(eventId)}/refunds/requests?${params.toString()}`);
      setCanProcessSandbox(page.canProcessSandboxRefund === true);
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível carregar mais pedidos.');
    } finally {
      setSaving(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!policy || loading || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const next = await api<Policy>(`/events/${encodeURIComponent(eventId)}/refunds/policy`, {
        method: 'POST',
        body: JSON.stringify({ window: windowCode }),
      });
      setPolicy(next);
      setNotice('Regra de reembolso publicada. Compras anteriores mantêm a versão que aceitaram.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível publicar a regra.');
    } finally {
      setSaving(false);
    }
  }

  async function decide(item: Item, decision: 'APPROVE' | 'REJECT') {
    if (busyId) return;
    const note = (notes[item.id] ?? '').trim().replace(/\s+/gu, ' ');
    if (note.length < 10 || note.length > 500) {
      setError('A justificativa precisa ter entre 10 e 500 caracteres.');
      return;
    }
    setBusyId(item.id);
    setError('');
    setNotice('');
    try {
      const next = await api<Item>(`/events/${encodeURIComponent(eventId)}/refunds/requests/${encodeURIComponent(item.id)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      });
      setItems((current) => current.map((row) => row.id === item.id ? { ...row, status: next.status, statusLabel: next.statusLabel, decisionNote: next.decisionNote } : row));
      setNotice(decision === 'APPROVE' ? 'Pedido aprovado e aguardando processamento. O dinheiro não foi devolvido.' : 'Pedido recusado.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível analisar o pedido.');
    } finally {
      setBusyId('');
    }
  }

  async function checkSandboxRetry(item: Item) {
    if (!canProcessSandbox || busyId || processing.current || item.status !== 'APPROVED' ||
        item.sandboxProcessingStatus !== 'FAILED' || !item.canCheckSandboxRetry) return;
    processing.current = true;
    setBusyId(item.id);
    setError('');
    setNotice('');
    setItems(current => current.map(row => row.id === item.id ? { ...row, canRetrySandboxRefund: false } : row));
    try {
      const result = await api<{ requestId: string; environment: string; eligible: boolean }>(
        `/events/${encodeURIComponent(eventId)}/refunds/requests/${encodeURIComponent(item.id)}/sandbox-retry-eligibility`,
      );
      if (result.requestId !== item.id || result.environment !== 'SANDBOX' || typeof result.eligible !== 'boolean')
        throw new Error('Resposta de elegibilidade inesperada.');
      setItems(current => current.map(row => row.id === item.id ? { ...row, canRetrySandboxRefund: result.eligible } : row));
      setNotice(result.eligible ? 'Nova tentativa disponível; o servidor verificará novamente antes de executar.' : 'O provedor não permite nova tentativa para este pedido.');
    } catch {
      setError('Não foi possível confirmar a elegibilidade. Nenhuma nova tentativa foi autorizada.');
    } finally {
      processing.current = false;
      setBusyId('');
    }
  }

  async function advanceSandbox(item: Item) {
    if (!canProcessSandbox || busyId || processing.current || item.status !== 'APPROVED') return;
    if (item.sandboxProcessingStatus && !(item.sandboxProcessingStatus === 'FAILED' && item.canRetrySandboxRefund)) return;
    const step = sandboxStep(item);
    let amountCents = item.preparedAmountCents;
    if (step === 'preparation') {
      const value = (amounts[item.id] ?? '').trim();
      const parts = /^(\d{1,8})(?:[,.](\d{1,2}))?$/u.exec(value);
      amountCents = parts ? Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0')) : 0;
      if (amountCents < 1 || amountCents > 2147483647) {
        setError('Informe um valor positivo em reais com até duas casas decimais.');
        return;
      }
    }
    processing.current = true;
    setBusyId(item.id);
    setError('');
    setNotice('');
    try {
      const result = await api<{ id?: string; requestId?: string; amountCents?: number; moneyReturned: boolean; processingStatus?: string; environment?: string; sandboxRefundConfirmed?: boolean }>(
        `/events/${encodeURIComponent(eventId)}/refunds/requests/${encodeURIComponent(item.id)}/${step}`,
        { method: 'POST', ...(step === 'preparation' ? { body: JSON.stringify({ amountCents }) } : {}) },
      );
      let update: Partial<Item>;
      if ((step === 'sandbox-processing' ? result.requestId : result.id) !== item.id || result.moneyReturned !== false) throw new Error('Resposta inesperada. Recarregue os pedidos.');
      if (step === 'preparation' && result.amountCents === amountCents) update = { preparedAmountCents: amountCents };
      else if (step === 'sandbox-payment-reference' && result.processingStatus === 'SANDBOX_PAYMENT_IDENTIFIED') update = { sandboxPaymentIdentified: true };
      else if (step === 'sandbox-processing' && result.environment === 'SANDBOX' && result.amountCents === item.preparedAmountCents &&
        (result.processingStatus === 'PROCESSING' || result.processingStatus === 'FAILED' ||
          (result.processingStatus === 'RECONCILED' && result.sandboxRefundConfirmed === true))) {
        update = { sandboxProcessingStatus: result.processingStatus, canCheckSandboxRetry: false, canRetrySandboxRefund: false };
      }
      else throw new Error('Não foi possível confirmar a etapa. Recarregue os pedidos.');
      setItems(current => current.map(row => row.id === item.id ? { ...row, ...update } : row));
      setNotice(`Pedido ${item.protocol} atualizado.`);
    } catch (reason) {
      if (step === 'sandbox-processing') {
        setItems(current => current.map(row => row.id === item.id ? { ...row, sandboxProcessingStatus: 'UNKNOWN', canCheckSandboxRetry: false, canRetrySandboxRefund: false } : row));
        setError('O estado do processamento Pix não foi confirmado. Atualize os pedidos antes de tentar outra ação.');
      } else {
        setError(reason instanceof Error ? reason.message : 'Não foi possível concluir a etapa de homologação.');
      }
    } finally {
      processing.current = false;
      setBusyId('');
    }
  }

  return <section className={styles.panel} aria-labelledby="organizer-refund-title" aria-busy={loading || saving}>
    <h1 id="organizer-refund-title">Reembolsos</h1>
    <p>Publique a janela deste evento. Aprovar um pedido não devolve o dinheiro nem cancela a credencial: a situação fica como aprovado, aguardando processamento.</p>
    {loading && <p role="status">Carregando reembolsos…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <form onSubmit={(event) => void save(event)}>
      <div className={styles.filters}>
        <label>Janela de reembolso
          <select value={windowCode} onChange={(event) => setWindowCode(event.target.value as WindowCode)}>
            {OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button type="submit" disabled={!policy || loading || saving}>{saving ? 'Publicando…' : 'Publicar regra'}</button>
      </div>
    </form>
    {policy && <p className={styles.note}>{policy.message}</p>}
    <div className={styles.filters}>
      <label>Situação dos pedidos
        <select disabled={saving || Boolean(busyId)} value={requestFilter} onChange={(event) => setRequestFilter(event.target.value as RequestFilter)}>
          <option value="">Todas</option>
          <option value="REQUESTED">Em análise</option>
          <option value="APPROVED">Aprovado, aguardando processamento</option>
          <option value="REJECTED">Recusado</option>
        </select>
      </label>
      {listLoaded && <button type="button" disabled={loading || saving || Boolean(busyId)}
        onClick={() => setRefresh(current => current + 1)}>Atualizar pedidos</button>}
    </div>
    {listLoaded && !loading && items.length === 0 && <p role="status">Nenhum pedido de reembolso.</p>}
    {items.length > 0 && <table className={styles.table}>
      <caption>Pedidos de reembolso</caption>
      <thead>
        <tr>
          <th scope="col">Protocolo</th>
          <th scope="col">Motivo</th>
          <th scope="col">Situação</th>
          <th scope="col">Análise</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => <tr key={item.id}>
          <th scope="row">{item.protocol}</th>
          <td>{item.reason}</td>
          <td>{item.statusLabel}</td>
          <td>{item.status === 'REQUESTED' ? <form onSubmit={(event) => event.preventDefault()}>
            <label>Justificativa de {item.protocol}
              <textarea value={notes[item.id] ?? ''} onChange={(event) => setNotes((current) => ({ ...current, [item.id]: event.target.value }))} required minLength={10} maxLength={500} rows={2} />
            </label>
            <div className={styles.actions}>
              <button type="button" disabled={busyId === item.id} onClick={() => void decide(item, 'APPROVE')}>{busyId === item.id ? 'Salvando…' : 'Aprovar'}</button>
              <button type="button" disabled={busyId === item.id} onClick={() => void decide(item, 'REJECT')}>Recusar</button>
            </div>
          </form> : <p>{item.decisionNote}</p>}
            {canProcessSandbox && !loading && item.status === 'APPROVED' && <fieldset disabled={Boolean(busyId)}>
              <legend>Estorno Pix no Asaas Sandbox · {item.protocol}</legend>
              <p>Operação de homologação. Nenhum valor real será transferido.</p>
              {item.preparedAmountCents == null
                ? <label>Valor do estorno no Sandbox (R$)<input inputMode="decimal" value={amounts[item.id] ?? ''} onChange={event => setAmounts({ ...amounts, [item.id]: event.target.value })} /></label>
                : <p>Valor preparado: {(item.preparedAmountCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>}
              {item.sandboxProcessingStatus === 'RECONCILED' && <p>Estorno conciliado no Sandbox.</p>}
              {item.sandboxProcessingStatus === 'PROCESSING' && <p>Aguardando conciliação. Atualize os pedidos para consultar o estado.</p>}
              {item.sandboxProcessingStatus === 'UNKNOWN' && <p>Estado não confirmado. Atualize os pedidos para consultar.</p>}
              {item.sandboxProcessingStatus === 'FAILED' && <p>O Asaas Sandbox recusou o processamento.</p>}
              {item.sandboxProcessingStatus === 'FAILED' && item.canCheckSandboxRetry && !item.canRetrySandboxRefund &&
                <button type="button" onClick={() => void checkSandboxRetry(item)}>Verificar elegibilidade de nova tentativa</button>}
              {(!item.sandboxProcessingStatus || (item.sandboxProcessingStatus === 'FAILED' && item.canRetrySandboxRefund)) &&
                <button type="button" onClick={() => void advanceSandbox(item)}>
                  {item.sandboxProcessingStatus === 'FAILED' ? 'Tentar novamente no Sandbox' : sandboxLabels[sandboxStep(item)]}
                </button>}
            </fieldset>}
          </td>
        </tr>)}
      </tbody>
    </table>}
    {nextCursor && <button type="button" disabled={loading || saving || Boolean(busyId)} onClick={() => void loadMore()}>{saving ? 'Carregando…' : 'Carregar mais pedidos'}</button>}
  </section>;
}
