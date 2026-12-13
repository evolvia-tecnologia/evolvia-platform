/** Preferências de expansão dos grupos do menu lateral do organizador. */

export const ORGANIZER_NAV_EXPANDED_KEY = 'evolvia.organizer-nav.expanded.v1';

export type ExpandedNavGroups = Record<string, boolean>;

export function readExpandedNavGroups(): ExpandedNavGroups {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ORGANIZER_NAV_EXPANDED_KEY);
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

export function writeExpandedNavGroups(groups: ExpandedNavGroups): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ORGANIZER_NAV_EXPANDED_KEY, JSON.stringify(groups));
  } catch {
    /* ignore quota / private mode */
  }
}
