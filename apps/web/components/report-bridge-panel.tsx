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
  /** Quando false, usa h2 para não duplicar o h1 da página agregada. */
  pageHeading = true,
}: {
  title: string;
  description: string;
  managementHref: string;
  managementLabel: string;
  children?: React.ReactNode;
  pageHeading?: boolean;
}) {
  return (
    <section className={styles.panel} aria-labelledby={pageHeading ? 'report-bridge-title' : undefined}>
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>RELATÓRIOS DO EVENTO</span>
          {pageHeading ? <h1 id="report-bridge-title">{title}</h1> : null}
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
