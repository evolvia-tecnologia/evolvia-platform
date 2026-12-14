/**
 * Árvore hierárquica do painel do organizador (EVO-UX-REVITALIZATION-02).
 * Reutiliza rotas e gates já existentes — menu ≠ autorização.
 */

import {
  showsCertificateNavigation,
  showsCommunicationNavigation,
  showsExhibitorNavigation,
  showsPaymentNavigation,
  showsScientificProgramNavigation,
  showsScientificWorksNavigation,
  showsTransmissionNavigation,
} from './event-flow';
import { REPORT_ROUTE_DEFS, reportHref } from './report-routes';

export type OrganizerNavItem = {
  id: string;
  label: string;
  description?: string;
  href: string;
  match?: (pathname: string) => boolean;
  icon?: string;
};

export type OrganizerNavGroup = {
  id: string;
  label: string;
  /** Item principal opcional (abre o hub do grupo) */
  hub?: OrganizerNavItem;
  items: OrganizerNavItem[];
};

export type OrganizerNavContext = {
  eventId: string;
  capabilities: readonly string[];
  format?: string | null;
  profileCode?: string | null;
  isShow: boolean;
};

function base(eventId: string, path: string): string {
  return `/eventos/${encodeURIComponent(eventId)}${path}`;
}

function pathEnds(pathname: string, suffix: string): boolean {
  return pathname.includes(suffix);
}

/** Path do wizard de configuração do evento (não o posto /check-in/configuracao). */
function isEventConfigPath(pathname: string): boolean {
  const pathOnly = pathname.split('?')[0] ?? pathname;
  return /\/eventos\/[^/]+\/configuracao(?:\/|$)/u.test(pathOnly);
}

export function buildOrganizerNav(ctx: OrganizerNavContext): OrganizerNavGroup[] {
  const { eventId, capabilities, isShow } = ctx;
  const hasPayment = showsPaymentNavigation(capabilities);
  const hasCommunication = showsCommunicationNavigation(capabilities);
  const hasWorks = showsScientificWorksNavigation(capabilities);
  const hasProgram = showsScientificProgramNavigation(ctx.profileCode, capabilities);
  const hasTransmission = showsTransmissionNavigation(ctx.format);
  const hasCertificate = showsCertificateNavigation(capabilities);
  const hasExhibitors = showsExhibitorNavigation(capabilities);
  const hasAttendance = capabilities.includes('credential') || capabilities.includes('access_control');
  const hasScientific = hasWorks || hasProgram;

  const groups: OrganizerNavGroup[] = [];

  groups.push({
    id: 'gestao',
    label: 'Gestão operacional',
    items: [
      {
        id: 'overview',
        label: 'Visão geral',
        href: base(eventId, '/painel'),
        match: (p) => /\/painel\/?$/u.test(p.replace(/\?.*$/u, '')),
        icon: '⌂',
      },
      {
        id: 'foundation',
        label: 'Configurações do evento',
        href: base(eventId, '/configuracao?review=foundation'),
        match: (p) => isEventConfigPath(p) && !p.includes('step='),
        icon: '⚙',
      },
      {
        id: 'foundation-identity',
        label: 'Informações e datas',
        href: base(eventId, '/configuracao?review=foundation&step=identity'),
        match: (p) => isEventConfigPath(p) && p.includes('step=identity'),
      },
      {
        id: 'foundation-location',
        label: 'Localização e formato',
        href: base(eventId, '/configuracao?review=foundation&step=location'),
        match: (p) => isEventConfigPath(p) && (p.includes('step=location') || p.includes('step=format')),
      },
      {
        id: 'permissions',
        label: 'Equipe e permissões',
        href: base(eventId, '/painel/permissoes'),
        match: (p) => pathEnds(p, '/painel/permissoes'),
        icon: '⚿',
      },
    ],
  });

  const divulgacaoItems: OrganizerNavItem[] = [
    {
      id: 'publication',
      label: 'Divulgação',
      description: 'Página pública e publicação',
      href: base(eventId, '/painel/divulgacao'),
      match: (p) => pathEnds(p, '/painel/divulgacao') && !pathEnds(p, '/preview'),
      icon: '◫',
    },
  ];
  if (hasCommunication) {
    divulgacaoItems.push(
      {
        id: 'communication',
        label: 'Comunicação',
        description: 'Mensagens e rascunhos',
        href: base(eventId, '/painel/comunicacao'),
        match: (p) => /\/painel\/comunicacao(?:\/|$)/u.test(p) && !pathEnds(p, '/consentimento-autores'),
        icon: '✉',
      },
      {
        id: 'consent',
        label: 'Consentimento de autores',
        description: 'Base para comunicação científica',
        href: base(eventId, '/painel/comunicacao/consentimento-autores'),
        match: (p) => pathEnds(p, '/consentimento-autores'),
      },
    );
  }
  groups.push({ id: 'divulgacao', label: 'Divulgação e relacionamento', items: divulgacaoItems });

  const salesLabel = isShow ? 'Ingressos e vendas' : 'Inscrições e vendas';
  groups.push({
    id: 'vendas',
    label: salesLabel,
    items: [
      {
        id: 'commercial',
        label: 'Categorias e lotes',
        description: isShow ? 'Quem pode comprar' : 'Quem pode se inscrever',
        href: base(eventId, '/painel/inscricoes/categorias-lotes'),
        match: (p) => pathEnds(p, '/categorias-lotes'),
        icon: '▦',
      },
      {
        id: 'form',
        label: 'Ficha de inscrição',
        description: 'Dados pedidos ao participante',
        href: base(eventId, '/painel/inscricoes/ficha'),
        match: (p) => pathEnds(p, '/inscricoes/ficha'),
        icon: '▤',
      },
      {
        id: 'benefits',
        label: 'Cupons e convites',
        description: 'Benefícios comerciais',
        href: base(eventId, '/painel/inscricoes/beneficios'),
        match: (p) => pathEnds(p, '/beneficios'),
        icon: '%',
      },
      {
        id: 'registrations',
        label: isShow ? 'Ingressos vendidos' : 'Inscrições recebidas',
        description: 'Participantes, situação e presença',
        href: base(eventId, '/painel/inscricoes'),
        match: (p) => /\/painel\/inscricoes\/?$/u.test(p.replace(/\?.*$/u, '')),
        icon: '☷',
      },
      {
        id: 'people',
        label: 'Pessoas do evento',
        description: 'Lista e exportação da ficha',
        href: base(eventId, '/painel/pessoas'),
        match: (p) => pathEnds(p, '/painel/pessoas'),
      },
      {
        id: 'evaluation',
        label: 'Avaliações',
        href: base(eventId, '/painel/avaliacao'),
        match: (p) => pathEnds(p, '/painel/avaliacao'),
      },
      {
        id: 'activity-limits',
        label: 'Limite de atividades',
        href: base(eventId, '/painel/limite-atividades'),
        match: (p) => pathEnds(p, '/painel/limite-atividades'),
      },
      {
        id: 'activity-queue',
        label: 'Fila de atividades',
        href: base(eventId, '/painel/fila-atividades'),
        match: (p) => pathEnds(p, '/painel/fila-atividades'),
      },
    ],
  });

  if (hasWorks) {
    groups.push({
      id: 'cientifico',
      label: 'Científico',
      items: [
        {
          id: 'works',
          label: 'Trabalhos científicos',
          href: base(eventId, '/cientifico/trabalhos'),
          match: (p) => /\/cientifico\/trabalhos(?:\/|$)/u.test(p),
          icon: '◇',
        },
        {
          id: 'submissions',
          label: 'Submissão e regras',
          href: base(eventId, '/cientifico/submissoes'),
          match: (p) => /\/cientifico\/submissoes(?:\/|$)/u.test(p),
        },
        {
          id: 'reviews',
          label: 'Avaliação e decisão',
          href: base(eventId, '/cientifico/avaliacao'),
          match: (p) => /\/cientifico\/avaliacao(?:\/|$)/u.test(p),
        },
        {
          id: 'ranking',
          label: 'Classificação',
          href: base(eventId, '/cientifico/classificacao'),
          match: (p) => /\/cientifico\/classificacao(?:\/|$)/u.test(p),
        },
      ],
    });
  }
  if (hasProgram) {
    groups.push({
      id: 'programacao',
      label: 'Programação',
      items: [
        {
          id: 'program',
          label: 'Programação científica',
          href: base(eventId, '/cientifico/grade'),
          match: (p) => /\/cientifico\/grade(?:\/|$)/u.test(p),
          icon: '▦',
        },
        {
          id: 'structure',
          label: 'Grade científica',
          href: base(eventId, '/cientifico/estrutura'),
          match: (p) => /\/cientifico\/estrutura(?:\/|$)/u.test(p),
        },
        {
          id: 'speakers',
          label: 'Palestrantes',
          href: base(eventId, '/cientifico/palestrantes'),
          match: (p) => /\/cientifico\/palestrantes(?:\/|$)/u.test(p),
        },
        {
          id: 'schedule',
          label: 'Locais, dias e horários',
          href: base(eventId, '/cientifico/programacao'),
          match: (p) => /\/cientifico\/programacao(?:\/|$)/u.test(p),
        },
      ],
    });
  }

  if (hasPayment) {
    groups.push({
      id: 'financeiro',
      label: 'Financeiro',
      items: [
        {
          id: 'financial',
          label: 'Responsável financeiro',
          description: 'Quem responde pela venda',
          href: base(eventId, '/painel/financeiro'),
          match: (p) => /\/painel\/financeiro(?:\/|$)/u.test(p),
          icon: 'R$',
        },
        {
          id: 'readings',
          label: 'Contas do evento',
          description: 'Somas do evento, sem pessoas',
          href: base(eventId, '/painel/leituras'),
          match: (p) => pathEnds(p, '/painel/leituras'),
          icon: '☰',
        },
        {
          id: 'refunds',
          label: 'Reembolsos',
          description: 'Regra e pedidos no ambiente de testes',
          href: base(eventId, '/painel/reembolsos'),
          match: (p) => pathEnds(p, '/painel/reembolsos'),
          icon: '↺',
        },
      ],
    });
  }

  const operationItems: OrganizerNavItem[] = [
    {
      id: 'check-in',
      label: 'Credenciamento',
      description: 'Busca e operação do posto',
      href: base(eventId, '/painel/check-in/busca'),
      match: (p) => {
        const pathOnly = p.replace(/\?.*$/u, '');
        return /\/painel\/check-in\/?$/u.test(pathOnly) || /\/painel\/check-in\/busca(?:\/|$)/u.test(pathOnly);
      },
      icon: '▣',
    },
    {
      id: 'desk-reader',
      label: 'Leitor de QR',
      href: base(eventId, '/painel/check-in/leitor'),
      match: (p) => /\/painel\/check-in\/leitor(?:\/|$)/u.test(p),
    },
    {
      id: 'desk-labels',
      label: 'Etiquetas e posto',
      href: base(eventId, '/painel/check-in/etiquetas'),
      match: (p) => /\/painel\/check-in\/(?:etiquetas|configuracao)(?:\/|$)/u.test(p),
    },
    {
      id: 'desk-report',
      label: 'Relatório do posto',
      href: base(eventId, '/painel/check-in/relatorio'),
      match: (p) => /\/painel\/check-in\/relatorio(?:\/|$)/u.test(p) && !p.includes('relatorio-kits'),
    },
    {
      id: 'desk-print',
      label: 'Impressão',
      href: base(eventId, '/painel/check-in/impressao'),
      match: (p) => /\/painel\/check-in\/impressao(?:\/|$)/u.test(p),
    },
    {
      id: 'desk-kiosk',
      label: 'Totens',
      href: base(eventId, '/painel/check-in/totens'),
      match: (p) => /\/painel\/check-in\/totens(?:\/|$)/u.test(p),
    },
    {
      id: 'desk-raffle',
      label: 'Sorteio',
      href: base(eventId, '/painel/check-in/sorteio'),
      match: (p) => /\/painel\/check-in\/sorteio(?:\/|$)/u.test(p),
    },
  ];
  if (capabilities.includes('registration')) {
    operationItems.push({
      id: 'desk-register',
      label: 'Nova inscrição',
      href: base(eventId, '/painel/check-in/nova-inscricao'),
      match: (p) => /\/painel\/check-in\/nova-inscricao(?:\/|$)/u.test(p),
    });
  }
  if (capabilities.includes('material_delivery')) {
    operationItems.push(
      {
        id: 'desk-kit',
        label: 'Kits',
        href: base(eventId, '/painel/check-in/kit'),
        match: (p) => /\/painel\/check-in\/kit(?:\/|$)/u.test(p) && !p.includes('relatorio-kits'),
      },
      {
        id: 'desk-kit-report',
        label: 'Relatório de kits',
        href: base(eventId, '/painel/check-in/relatorio-kits'),
        match: (p) => /\/painel\/check-in\/relatorio-kits(?:\/|$)/u.test(p),
      },
    );
  }
  if (isShow) {
    operationItems.push({
      id: 'show',
      label: 'Acessos e catracas',
      description: 'Relatórios e token da portaria',
      href: base(eventId, '/painel/show'),
      match: (p) => pathEnds(p, '/painel/show'),
      icon: '▣',
    });
  }
  if (hasTransmission) {
    operationItems.push({
      id: 'transmission',
      label: 'Transmissão',
      description: 'Link para quem está inscrito',
      href: base(eventId, '/painel/transmissao'),
      match: (p) => pathEnds(p, '/painel/transmissao'),
      icon: '▷',
    });
  }
  if (hasCertificate) {
    operationItems.push({
      id: 'certificates',
      label: 'Certificados',
      description: 'Participação, sem taxa',
      href: base(eventId, '/painel/certificados'),
      match: (p) => pathEnds(p, '/painel/certificados'),
      icon: '✎',
    });
  }
  groups.push({ id: 'operacao', label: 'Operação do evento', items: operationItems });

  if (hasExhibitors) {
    groups.push({
      id: 'expositores',
      label: 'Expositor e serviços',
      items: [
        {
          id: 'exhibitors',
          label: 'Expositor e serviços',
          description: 'Empresas, cotas, formulários e pedidos',
          href: base(eventId, '/painel/expositores'),
          match: (p) => pathEnds(p, '/painel/expositores'),
          icon: '▦',
        },
        {
          id: 'caex',
          label: 'CAEX',
          description: 'Credenciamento de expositor e prestador',
          href: base(eventId, '/painel/caex'),
          match: (p) => pathEnds(p, '/painel/caex'),
          icon: '▣',
        },
      ],
    });
  }

  const reportItems: OrganizerNavItem[] = REPORT_ROUTE_DEFS
    .filter((def) => {
      if (!def.requires) return true;
      if (def.requires === 'payment') return hasPayment;
      if (def.requires === 'scientific') return hasScientific;
      if (def.requires === 'attendance') return hasAttendance;
      if (def.requires === 'communication') return hasCommunication;
      if (def.requires === 'certificate') return hasCertificate;
      if (def.requires === 'exhibitor') return hasExhibitors;
      if (def.requires === 'show') return isShow;
      return true;
    })
    .map((def) => ({
      id: `report-${def.slug}`,
      label: def.title,
      href: reportHref(eventId, def.slug),
      match: (p: string) => p.includes(`/painel/relatorios/${def.slug}`),
    }));

  groups.push({
    id: 'relatorios',
    label: 'Relatórios',
    hub: {
      id: 'reports-hub',
      label: 'Visão consolidada',
      description: 'Indicadores, recortes e exportações',
      href: reportHref(eventId, 'visao-geral'),
      // Destaque aria-current fica no item de submenu com o mesmo destino.
      match: () => false,
      icon: '▥',
    },
    items: reportItems,
  });

  const configItems: OrganizerNavItem[] = [
    {
      id: 'integrations',
      label: 'Integrações',
      description: 'Catálogo por objetivo, inclusive fiscal',
      href: base(eventId, '/painel/integracoes'),
      match: (p) => pathEnds(p, '/painel/integracoes'),
      icon: '⬡',
    },
  ];
  if (hasPayment) {
    configItems.push({
      id: 'nfse',
      label: 'Homologação fiscal',
      description: 'Ambiente de testes do recibo',
      href: base(eventId, '/painel/nfse-sandbox'),
      match: (p) => pathEnds(p, '/painel/nfse-sandbox'),
      icon: 'NF',
    });
  }
  groups.push({ id: 'config', label: 'Configurações e integrações', items: configItems });

  return groups;
}

export function groupContainsPath(group: OrganizerNavGroup, pathname: string): boolean {
  if (group.hub?.match?.(pathname)) return true;
  if (group.items.some((item) => item.match?.(pathname))) return true;
  // Expande Planejamento nas rotas filhas científicas mesmo quando o hub não é o ativo.
  if (group.id === 'cientifico') {
    return /\/cientifico\/(trabalhos|submissoes|avaliacao|classificacao)(?:\/|$)/u.test(pathname);
  }
  if (group.id === 'programacao') {
    return /\/cientifico\/(grade|estrutura|palestrantes|programacao)(?:\/|$)/u.test(pathname);
  }
  if (group.id === 'operacao') {
    return /\/painel\/check-in(?:\/|$)/u.test(pathname);
  }
  if (group.id === 'relatorios') {
    return /\/painel\/(relatorios|pos-evento)(?:\/|$)/u.test(pathname);
  }
  return false;
}
