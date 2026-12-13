'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useContext, useMemo } from 'react';
import {
  showsCertificateNavigation,
  showsCommunicationNavigation,
  showsEntertainmentNavigation,
  showsExhibitorNavigation,
  showsPaymentNavigation,
  showsScientificNavigation,
} from '../lib/event-flow';
import { REPORT_ROUTE_DEFS, reportHref } from '../lib/report-routes';
import { EventCapabilityContext } from './event-workspace';
import styles from './scientific-works-nav.module.css';

export default function ReportsSubnav({
  eventId,
  profileCode,
  eventType,
}: {
  eventId: string;
  profileCode?: string | null;
  eventType?: string | null;
}) {
  const pathname = usePathname() || '';
  const { capabilities, profileCode: ctxProfile } = useContext(EventCapabilityContext);
  const profile = profileCode ?? ctxProfile;
  const isShow = showsEntertainmentNavigation(profile, eventType);
  const hasPayment = showsPaymentNavigation(capabilities);
  const hasScientific = showsScientificNavigation(profile, capabilities);
  const hasCommunication = showsCommunicationNavigation(capabilities);
  const hasCertificate = showsCertificateNavigation(capabilities);
  const hasExhibitors = showsExhibitorNavigation(capabilities);
  const hasAttendance = capabilities.includes('credential') || capabilities.includes('access_control');

  const items = useMemo(() => REPORT_ROUTE_DEFS.filter((def) => {
    if (!def.requires) return true;
    if (def.requires === 'payment') return hasPayment;
    if (def.requires === 'scientific') return hasScientific;
    if (def.requires === 'attendance') return hasAttendance;
    if (def.requires === 'communication') return hasCommunication;
    if (def.requires === 'certificate') return hasCertificate;
    if (def.requires === 'exhibitor') return hasExhibitors;
    if (def.requires === 'show') return isShow;
    return true;
  }), [hasPayment, hasScientific, hasAttendance, hasCommunication, hasCertificate, hasExhibitors, isShow]);

  return (
    <nav className={styles.nav} aria-label="Relatórios do evento">
      <div className={styles.group}>
        <p className={styles.groupLabel}>Recortes e módulos</p>
        <ul className={styles.list}>
          {items.map((item) => {
            const href = item.kind === 'module'
              ? `/eventos/${encodeURIComponent(eventId)}${item.modulePath}`
              : reportHref(eventId, item.slug);
            const active = item.kind !== 'module' && pathname.includes(`/painel/relatorios/${item.slug}`);
            return (
              <li key={item.slug}>
                <Link
                  className={active ? styles.linkActive : styles.link}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                >
                  {item.title}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
