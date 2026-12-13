'use client';

import Link from 'next/link';
import styles from './post-event-reports.module.css';

/**
 * Mantém o organizador no contexto de Relatórios quando não há agregado dedicado.
 * Não redireciona para a gestão; oferece CTA explícito.
 */
export default function ReportBridgePanel({
  title,
  description,
  managementHref,
  managementLabel,
  children,
}: {
  title: string;
  description: string;
  managementHref: string;
  managementLabel: string;
  children?: React.ReactNode;
}) {
  return (
    <section className={styles.panel} aria-labelledby="report-bridge-title">
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>RELATÓRIOS DO EVENTO</span>
          <h1 id="report-bridge-title">{title}</h1>
          <p>{description}</p>
        </div>
        <div className={styles.actions}>
          <Link className={styles.button} href={managementHref}>{managementLabel}</Link>
        </div>
      </header>
      <p className={styles.notice}>
        Esta página permanece em Relatórios. A gestão operacional abre em outra área, sem misturar configuração e indicadores.
      </p>
      {children}
    </section>
  );
}
