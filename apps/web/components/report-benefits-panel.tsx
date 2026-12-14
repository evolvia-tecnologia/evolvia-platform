'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, api, getToken } from '../lib/api';
import { reportPaymentAmounts, type PostEventReport } from '../lib/post-event-report';
import styles from './post-event-reports.module.css';

type BenefitUseRow = {
  id: string;
  code: string;
  name: string;
  kind: string;
  maxUses: number;
  usedCount: number;
  remaining: number;
};

const money = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value / 100);
const count = (value: number) => new Intl.NumberFormat('pt-BR').format(value);

const KIND_LABEL: Record<string, string> = {
  COUPON: 'Cupom',
  INVITATION: 'Convite',
  COURTESY: 'Cortesia',
};

export default function ReportBenefitsPanel({
  eventId,
  focus,
  title,
  managementPath,
}: {
  eventId: string;
  focus: 'discounts' | 'courtesy';
  title: string;
  managementPath?: string;
}) {
  const router = useRouter();
  const [report, setReport] = useState<PostEventReport | null>(null);
  const [benefits, setBenefits] = useState<BenefitUseRow[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    if (!getToken()) { router.replace('/login'); return () => { active = false; }; }
    Promise.all([
      api<PostEventReport>(`/events/${encodeURIComponent(eventId)}/registration-form/post-event-report`).catch(() => null),
      api<{ benefits: BenefitUseRow[] }>(`/events/${encodeURIComponent(eventId)}/registration-benefits/uses`).catch(() => null),
    ]).then(([nextReport, uses]) => {
      if (!active) return;
      setReport(nextReport);
      setBenefits(uses?.benefits ?? null);
      if (!nextReport && !uses) setError('Não foi possível carregar os dados deste relatório.');
      setLoading(false);
    });
    return () => { active = false; };
  }, [eventId, router]);

  if (loading) {
    return <section className={styles.panel} aria-busy="true"><h1>{title}</h1><p>Carregando indicadores reais deste evento…</p></section>;
  }
  if (error) {
    return <section className={styles.panel}><h1>{title}</h1><p className={styles.error} role="alert">{error}</p></section>;
  }

  const kindFilter = focus === 'courtesy' ? 'COURTESY' : 'COUPON';
  const rows = (benefits ?? []).filter((row) => focus === 'courtesy' ? row.kind === 'COURTESY' : row.kind === 'COUPON' || row.kind === 'INVITATION');
  const payment = report?.payment;
  const amounts = payment ? reportPaymentAmounts(payment) : [];

  return (
    <section className={styles.panel} aria-labelledby="report-benefits-title">
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>RELATÓRIOS DO EVENTO</span>
          <h1 id="report-benefits-title">{title}</h1>
          <p>Somente dados reais deste evento. A gestão de códigos permanece no módulo de benefícios.</p>
        </div>
        {managementPath ? (
          <div className={styles.actions}>
            <Link className={styles.secondary} href={`/eventos/${encodeURIComponent(eventId)}${managementPath}`}>
              Abrir gestão de benefícios
            </Link>
          </div>
        ) : null}
      </header>

      {focus === 'discounts' && payment ? (
        <div className={styles.metrics}>
          {amounts.filter((row) => /desconto|isent|recebido|tabela|nominal/i.test(row.label)).map(({ label, cents }) => (
            <article className={styles.metric} key={label}>
              <span>{label}</span>
              <strong>{cents == null ? 'Indisponível' : money(cents)}</strong>
            </article>
          ))}
          <article className={styles.metric}>
            <span>Isentas</span>
            <strong>{count(payment.exempt)}</strong>
          </article>
        </div>
      ) : null}

      {focus === 'discounts' && !payment ? (
        <p className={styles.notice}>Não há recorte financeiro agregado neste evento. Os usos de cupons abaixo vêm do catálogo de benefícios, quando disponível.</p>
      ) : null}

      <section className={styles.card}>
        <h2>{focus === 'courtesy' ? 'Cortesias cadastradas' : 'Cupons e convites'}</h2>
        {!benefits ? (
          <p className={styles.help}>Não foi possível consultar o uso dos benefícios. Use a gestão de benefícios se tiver permissão.</p>
        ) : rows.length === 0 ? (
          <p className={styles.notice}>
            {focus === 'courtesy'
              ? 'Nenhuma cortesia cadastrada neste evento.'
              : 'Nenhum cupom ou convite cadastrado neste evento.'}
          </p>
        ) : (
          <div className={styles.scroll}>
            <table className={styles.table}>
              <caption>{KIND_LABEL[kindFilter] ?? 'Benefícios'}</caption>
              <thead>
                <tr>
                  <th scope="col">Código</th>
                  <th scope="col">Nome</th>
                  <th scope="col">Tipo</th>
                  <th scope="col">Usos</th>
                  <th scope="col">Restantes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">{row.code}</th>
                    <td>{row.name}</td>
                    <td>{KIND_LABEL[row.kind] ?? row.kind}</td>
                    <td>{count(row.usedCount)}</td>
                    <td>{count(row.remaining)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
