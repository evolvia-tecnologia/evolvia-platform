/**
 * Rotas dedicadas de Relatórios (EVO-UX-REVITALIZATION-02).
 * Mapeiam apenas recortes já existentes em post-event-report-options /
 * event-report-links — sem inventar agregados.
 */

export type ReportRouteKind = 'aggregate' | 'module' | 'exports';

export type ReportRouteDef = {
  slug: string;
  title: string;
  description: string;
  kind: ReportRouteKind;
  /** ID de postEventReportOptions quando kind=aggregate */
  sectionId?: string;
  /** Caminho absoluto sob /eventos/:id quando kind=module */
  modulePath?: string;
  /** Capacidade/gate de menu (além do DTO do relatório) */
  requires?: 'payment' | 'scientific' | 'attendance' | 'communication' | 'certificate' | 'exhibitor' | 'show';
};

/** Ordem canônica do Founder — só itens com fonte real. */
export const REPORT_ROUTE_DEFS: readonly ReportRouteDef[] = [
  {
    slug: 'visao-geral',
    title: 'Visão consolidada',
    description: 'Resumo e indicadores disponíveis deste evento.',
    kind: 'aggregate',
    sectionId: 'all',
  },
  {
    slug: 'inscricoes',
    title: 'Inscrições e participantes',
    description: 'Categorias, situações e perfil agregado das inscrições.',
    kind: 'aggregate',
    sectionId: 'registration',
  },
  {
    slug: 'cientifico',
    title: 'Trabalhos científicos',
    description: 'Situação agregada dos trabalhos registrados.',
    kind: 'aggregate',
    sectionId: 'scientific',
    requires: 'scientific',
  },
  {
    slug: 'financeiro',
    title: 'Financeiro',
    description: 'Pagamentos e valores agregados do checkout.',
    kind: 'aggregate',
    sectionId: 'payment',
    requires: 'payment',
  },
  {
    slug: 'cupons',
    title: 'Cupons e descontos',
    description: 'Gestão de cupons e convites do evento.',
    kind: 'module',
    modulePath: '/painel/inscricoes/beneficios',
  },
  {
    slug: 'avaliacoes-cientificas',
    title: 'Avaliações científicas',
    description: 'Pareceres e decisões no módulo científico.',
    kind: 'module',
    modulePath: '/cientifico/avaliacao',
    requires: 'scientific',
  },
  {
    slug: 'avaliacoes-satisfacao',
    title: 'Avaliações de satisfação',
    description: 'Respostas coletadas na avaliação do evento.',
    kind: 'module',
    modulePath: '/painel/avaliacao',
  },
  {
    slug: 'credenciamento',
    title: 'Credenciamento e presença',
    description: 'Primeiro credenciamento por dia e horário.',
    kind: 'aggregate',
    sectionId: 'attendance',
    requires: 'attendance',
  },
  {
    slug: 'credenciais',
    title: 'Credenciais e impressões',
    description: 'Emissões e impressões registradas no credenciamento.',
    kind: 'aggregate',
    sectionId: 'attendance',
    requires: 'attendance',
  },
  {
    slug: 'controle-acesso',
    title: 'Controle de acesso',
    description: 'Relatórios e token da portaria (acessos e catracas).',
    kind: 'module',
    modulePath: '/painel/show',
    requires: 'show',
  },
  {
    slug: 'comunicacao',
    title: 'Comunicação',
    description: 'Mensagens e histórico no módulo de comunicação.',
    kind: 'module',
    modulePath: '/painel/comunicacao',
    requires: 'communication',
  },
  {
    slug: 'certificados',
    title: 'Certificados',
    description: 'Emissões e elegibilidade na gestão de certificados.',
    kind: 'module',
    modulePath: '/painel/certificados',
    requires: 'certificate',
  },
  {
    slug: 'expositores',
    title: 'Expositores e patrocinadores',
    description: 'Empresas, credenciais e exportações do expositor.',
    kind: 'module',
    modulePath: '/painel/expositores',
    requires: 'exhibitor',
  },
  {
    slug: 'exportacoes',
    title: 'Exportações',
    description: 'Exportar CSV do relatório selecionado ou de todos os agregados.',
    kind: 'exports',
    sectionId: 'all',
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
