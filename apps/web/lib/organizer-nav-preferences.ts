/** Preferências de expansão dos grupos do menu lateral do organizador. */

export const ORGANIZER_NAV_EXPANDED_KEY = 'evolvia.organizer-nav.expanded.v2';

export type ExpandedNavGroups = Record<string, boolean>;

function storageKey(eventId?: string | null): string {
  let userPart = 'anon';
  try {
    const raw = localStorage.getItem('evolvia_user');
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: string; email?: string };
      userPart = String(parsed.id || parsed.email || 'anon').slice(0, 80);
    }
  } catch {
    userPart = 'anon';
  }
  const eventPart = eventId ? String(eventId).slice(0, 80) : 'global';
  return `${ORGANIZER_NAV_EXPANDED_KEY}:${userPart}:${eventPart}`;
}

export function readExpandedNavGroups(eventId?: string | null): ExpandedNavGroups {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(storageKey(eventId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ExpandedNavGroups = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeExpandedNavGroups(groups: ExpandedNavGroups, eventId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(storageKey(eventId), JSON.stringify(groups));
  } catch {
    /* ignore quota / private mode */
  }
}
