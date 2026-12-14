'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  buildOrganizerNav,
  groupContainsPath,
  type OrganizerNavGroup,
  type OrganizerNavItem,
} from '../lib/organizer-nav';
import {
  readExpandedNavGroups,
  writeExpandedNavGroups,
} from '../lib/organizer-nav-preferences';
import styles from './event-admin-dashboard.module.css';

type Props = {
  eventId: string;
  capabilities: readonly string[];
  format?: string | null;
  profileCode?: string | null;
  isShow: boolean;
  navigationTabIndex?: number;
  onNavigate?: () => void;
};

/** Pathname + query — necessário para destaque de /configuracao?step=… */
function itemActive(item: OrganizerNavItem, location: string): boolean {
  if (item.match) return item.match(location);
  const pathOnly = location.split('?')[0] ?? location;
  const hrefPath = item.href.split('?')[0] ?? item.href;
  return pathOnly === hrefPath || pathOnly.startsWith(`${hrefPath}/`);
}

export default function OrganizerSideNav({
  eventId,
  capabilities,
  format,
  profileCode,
  isShow,
  navigationTabIndex,
  onNavigate,
}: Props) {
  const pathname = usePathname() || '';
  const searchParams = useSearchParams();
  const location = useMemo(() => {
    const query = searchParams?.toString() ?? '';
    return query ? `${pathname}?${query}` : pathname;
  }, [pathname, searchParams]);
  const groups = useMemo(
    () => buildOrganizerNav({ eventId, capabilities, format, profileCode, isShow }),
    [eventId, capabilities, format, profileCode, isShow],
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [ready, setReady] = useState(false);
  const baseId = useId();

  useEffect(() => {
    const stored = readExpandedNavGroups(eventId);
    const next: Record<string, boolean> = { ...stored };
    for (const group of groups) {
      if (groupContainsPath(group, location)) next[group.id] = true;
      else if (next[group.id] === undefined) next[group.id] = group.id === 'gestao' || group.id === 'relatorios';
    }
    setExpanded(next);
    setReady(true);
  }, [groups, location, eventId]);

  function toggle(groupId: string) {
    setExpanded((current) => {
      const next = { ...current, [groupId]: !current[groupId] };
      writeExpandedNavGroups(next, eventId);
      return next;
    });
  }

  function navClass(active: boolean) {
    return `${styles.navItem} ${active ? styles.navItemActive : ''}`;
  }

  function renderLink(item: OrganizerNavItem, nested = false) {
    const active = itemActive(item, location);
    return (
      <Link
        key={item.id}
        className={`${navClass(active)} ${nested ? styles.navSubItem : ''}`}
        aria-current={active ? 'page' : undefined}
        href={item.href}
        tabIndex={navigationTabIndex}
        onClick={onNavigate}
      >
        {item.icon ? <span aria-hidden="true">{item.icon}</span> : <span aria-hidden="true" className={styles.navSubDot}>·</span>}
        <span>
          <strong>{item.label}</strong>
          {item.description ? <small>{item.description}</small> : null}
        </span>
      </Link>
    );
  }

  function renderGroup(group: OrganizerNavGroup) {
    const open = ready ? Boolean(expanded[group.id]) : groupContainsPath(group, location);
    const panelId = `${baseId}-${group.id}-panel`;
    const buttonId = `${baseId}-${group.id}-button`;
    const hasActive = groupContainsPath(group, location);
    return (
      <div key={group.id} className={styles.navTreeGroup} data-open={open ? 'true' : 'false'} data-active-branch={hasActive ? 'true' : undefined}>
        <button
          id={buttonId}
          type="button"
          className={styles.navGroupToggle}
          aria-expanded={open}
          aria-controls={panelId}
          tabIndex={navigationTabIndex}
          onClick={() => toggle(group.id)}
        >
          <span className={styles.navGroupLabel}>{group.label}</span>
          <span className={styles.navGroupChevron} aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
        <div id={panelId} role="region" aria-labelledby={buttonId} hidden={!open} className={styles.navTreePanel}>
          {group.hub ? renderLink(group.hub, false) : null}
          {group.items.map((item) => renderLink(item, Boolean(group.hub) || !item.icon))}
        </div>
      </div>
    );
  }

  return (
    <nav className={styles.navigation} aria-label="Navegação do evento">
      {groups.map(renderGroup)}
    </nav>
  );
}
