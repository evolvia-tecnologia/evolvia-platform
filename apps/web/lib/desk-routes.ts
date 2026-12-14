export type DeskMode =
  | 'search'
  | 'reader'
  | 'register'
  | 'settings'
  | 'labels'
  | 'report'
  | 'print'
  | 'raffle'
  | 'kiosk'
  | 'kit'
  | 'kit-report';

export const DESK_MODE_SLUGS: Record<string, DeskMode> = {
  busca: 'search',
  leitor: 'reader',
  etiquetas: 'labels',
  relatorio: 'report',
  impressao: 'print',
  sorteio: 'raffle',
  totens: 'kiosk',
  kit: 'kit',
  'relatorio-kits': 'kit-report',
  'nova-inscricao': 'register',
  configuracao: 'settings',
};

export const DESK_MODE_TO_SLUG: Partial<Record<DeskMode, string>> = {
  search: 'busca',
  reader: 'leitor',
  labels: 'etiquetas',
  report: 'relatorio',
  print: 'impressao',
  raffle: 'sorteio',
  kiosk: 'totens',
  kit: 'kit',
  'kit-report': 'relatorio-kits',
  register: 'nova-inscricao',
  settings: 'configuracao',
};

export function deskModeFromSlug(slug?: string | null): DeskMode | undefined {
  if (!slug) return undefined;
  return DESK_MODE_SLUGS[slug];
}

export function deskHref(eventId: string, mode: DeskMode): string {
  const slug = DESK_MODE_TO_SLUG[mode];
  if (!slug) return `/eventos/${encodeURIComponent(eventId)}/painel/check-in/busca`;
  return `/eventos/${encodeURIComponent(eventId)}/painel/check-in/${slug}`;
}

/** Compatibilidade com hashes antigos. */
export const DESK_HASH_MODE: Record<string, DeskMode> = {
  '#leitor': 'reader',
  '#celular': 'search',
  '#etiquetas': 'labels',
  '#relatorio': 'report',
  '#impressao': 'print',
  '#sorteio': 'raffle',
  '#configuracao': 'settings',
  '#nova-inscricao': 'register',
  '#totens': 'kiosk',
  '#kit': 'kit',
  '#relatorio-kits': 'kit-report',
};
