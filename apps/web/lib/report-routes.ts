/**
 * Rotas dedicadas de Relatórios (EVO-UX-REVITALIZATION-03).
 * URL = fonte de verdade. Gestão operacional ≠ relatório.
 * Só inclui itens com fonte real (agregado post-event ou API de benefícios).
 */

export type ReportRouteKind =
  | 'aggregate'
  | 'benefits'
  | 'bridge'
  | 'exports';

/** Escopo de métricas/top cards e blocos renderizados. */
export type ReportFocus =
  | 'all'
  | 'registration'
  | 'fields'
  | 'scientific'
  | 'payment'
  | 'discounts'
  | 'courtesy'
  | 'attendance'
  | 'credentials'
  | 'visits'
  | 'sales'
  | 'exports'
  | 'bridge';

export type ReportRouteDef = {
  slug: string;
  title: string;
  description: string;
  kind: ReportRouteKind;
  focus: ReportFocus;
  /** IDs de postEventReportOptions quando kind=aggregate */
  sectionIds?: readonly string[];
  /** Destino de gestão (CTA secundário; a página permanece em /relatorios/…) */
  managementPath?: string;
  requires?: 'payment' | 'scientific' | 'attendance' | 'communication' | 'certificate' | 'exhibitor' | 'show';
  /** Guia EVA específico */
  evaGuide?: string;
};

export const REPORT_ROUTE_DEFS: readonly ReportRouteDef[] = [
  {
    slug: 'visao-geral',
    title: 'Visão consolidada',
    description: 'Resumo dos indicadores disponíveis neste evento.',
    kind: 'aggregate',
    focus: 'all',
    sectionIds: ['all'],
    evaGuide: 'reportsOverview',
  },
  {
    slug: 'inscricoes',
    title: 'Inscrições e participantes',
    description: 'Categorias e situações das inscrições.',
    kind: 'aggregate',
    focus: 'registration',
    sectionIds: ['registration', 'registration-status'],
    managementPath: '/painel/inscricoes',
    evaGuide: 'reportsRegistration',
  },
  {
    slug: 'perfil',
    title: 'Perfil dos participantes',
    description: 'Campos estatísticos habilitados na ficha.',
    kind: 'aggregate',
    focus: 'fields',
    sectionIds: ['fields'],
    evaGuide: 'reportsFields',
  },
  {
    slug: 'cientifico',
    title: 'Trabalhos científicos',
    description: 'Situação agregada dos trabalhos registrados.',
    kind: 'aggregate',
    focus: 'scientific',
    sectionIds: ['scientific'],
    requires: 'scientific',
    managementPath: '/cientifico/trabalhos',
    evaGuide: 'reportsScientific',
  },
  {
    slug: 'financeiro',
    title: 'Financeiro',
    description: 'Pagamentos e valores agregados do checkout.',
    kind: 'aggregate',
    focus: 'payment',
    sectionIds: ['payment', 'payment-category', 'sales'],
    requires: 'payment',
    managementPath: '/painel/financeiro',
    evaGuide: 'reportsFinancial',
  },
  {
    slug: 'cupons',
    title: 'Cupons e descontos',
    description: 'Descontos agregados e uso de cupons deste evento.',
    kind: 'benefits',
    focus: 'discounts',
    requires: 'payment',
    managementPath: '/painel/inscricoes/beneficios',
    evaGuide: 'reportsBenefits',
  },
  {
    slug: 'cortesias',
    title: 'Cortesias',
    description: 'Benefícios do tipo cortesia e usos registrados.',
    kind: 'benefits',
    focus: 'courtesy',
    managementPath: '/painel/inscricoes/beneficios',
    evaGuide: 'reportsBenefits',
  },
  {
    slug: 'avaliacoes-cientificas',
    title: 'Avaliações científicas',
    description: 'Indicadores científicos e acesso à gestão de pareceres.',
    kind: 'bridge',
    focus: 'bridge',
    requires: 'scientific',
    sectionIds: ['scientific'],
    managementPath: '/cientifico/avaliacao',
    evaGuide: 'reportsScientific',
  },
  {
    slug: 'avaliacoes-satisfacao',
    title: 'Avaliações de satisfação',
    description: 'Acesso às respostas coletadas na avaliação do evento.',
    kind: 'bridge',
    focus: 'bridge',
    managementPath: '/painel/avaliacao',
    evaGuide: 'reports',
  },
  {
    slug: 'credenciamento',
    title: 'Credenciamento e presença',
    description: 'Primeiro credenciamento por dia e horário.',
    kind: 'aggregate',
    focus: 'attendance',
    sectionIds: ['attendance', 'attendance-day', 'attendance-hour'],
    requires: 'attendance',
    managementPath: '/painel/check-in/busca',
    evaGuide: 'reportsAttendance',
  },
  {
    slug: 'credenciais',
    title: 'Credenciais e impressões',
    description: 'Emissões e impressões confirmadas.',
    kind: 'aggregate',
    focus: 'credentials',
    sectionIds: ['credentials'],
    requires: 'attendance',
    managementPath: '/painel/check-in/impressao',
    evaGuide: 'reportsCredentials',
  },
  {
    slug: 'controle-acesso',
    title: 'Controle de acesso',
    description: 'Indicadores de presença e acesso à operação de catracas.',
    kind: 'bridge',
    focus: 'bridge',
    requires: 'show',
    sectionIds: ['attendance'],
    managementPath: '/painel/show',
    evaGuide: 'reportsAttendance',
  },
  {
    slug: 'visitas',
    title: 'Visitas e divulgação',
    description: 'Aberturas agregadas da página pública.',
    kind: 'aggregate',
    focus: 'visits',
    sectionIds: ['visits'],
    managementPath: '/painel/divulgacao',
    evaGuide: 'reportsVisits',
  },
  {
    slug: 'comunicacao',
    title: 'Comunicação',
    description: 'Acesso ao histórico e às mensagens do evento.',
    kind: 'bridge',
    focus: 'bridge',
    requires: 'communication',
    managementPath: '/painel/comunicacao',
    evaGuide: 'reports',
  },
  {
    slug: 'certificados',
    title: 'Certificados',
    description: 'Acesso à gestão de emissões e elegibilidade.',
    kind: 'bridge',
    focus: 'bridge',
    requires: 'certificate',
    managementPath: '/painel/certificados',
    evaGuide: 'reports',
  },
  {
    slug: 'expositores',
    title: 'Expositores e patrocinadores',
    description: 'Acesso aos cadastros e à exportação do expositor.',
    kind: 'bridge',
    focus: 'bridge',
    requires: 'exhibitor',
    managementPath: '/painel/expositores',
    evaGuide: 'reports',
  },
  {
    slug: 'exportacoes',
    title: 'Exportações',
    description: 'Exportar CSV dos agregados disponíveis neste evento.',
    kind: 'exports',
    focus: 'exports',
    sectionIds: ['all'],
    evaGuide: 'reportsExports',
  },
] as const;

export function reportRouteBySlug(slug: string): ReportRouteDef | undefined {
  return REPORT_ROUTE_DEFS.find((item) => item.slug === slug);
}

export function reportHref(eventId: string, slug: string): string {
  return `/eventos/${encodeURIComponent(eventId)}/painel/relatorios/${slug}`;
}

export function reportsHubHref(eventId: string): string {
  return reportHref(eventId, 'visao-geral');
}

/** Mapeia sectionId do catálogo legado → slug canônico (navegação). */
export function slugForReportSection(sectionId: string): string | null {
  if (sectionId === 'all') return 'visao-geral';
  if (sectionId === 'registration' || sectionId === 'registration-status') return 'inscricoes';
  if (sectionId === 'fields' || sectionId.startsWith('field:')) return 'perfil';
  if (sectionId === 'scientific') return 'cientifico';
  if (sectionId === 'payment' || sectionId === 'payment-category' || sectionId === 'sales') return 'financeiro';
  if (sectionId === 'attendance' || sectionId === 'attendance-day' || sectionId === 'attendance-hour') return 'credenciamento';
  if (sectionId === 'credentials') return 'credenciais';
  if (sectionId === 'visits') return 'visitas';
  return null;
}
