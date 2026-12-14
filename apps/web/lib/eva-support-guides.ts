import type { EvaHelpQuestion } from '../components/scientific-eva-help';

export type EvaSupportGuideId =
  | 'participant'
  | 'registration'
  | 'kiosk'
  | 'desk'
  | 'deskReader'
  | 'deskLabels'
  | 'deskPrint'
  | 'registrations'
  | 'help'
  | 'invitation'
  | 'access'
  | 'financial'
  | 'exhibitor'
  | 'overview'
  | 'communication'
  | 'exhibitorCentral'
  | 'caex'
  | 'reports'
  | 'reportsOverview'
  | 'reportsRegistration'
  | 'reportsFinancial'
  | 'reportsAttendance'
  | 'reportsCredentials'
  | 'reportsScientific'
  | 'reportsBenefits'
  | 'reportsVisits'
  | 'reportsExports'
  | 'reportsFields';

type EvaSupportGuide = {
  context: string;
  intro: string;
  questions: EvaHelpQuestion[];
};

const keptHere = 'A resposta fica nesta tela. A EVA não copia documento, senha, protocolo, pagamento ou lista de pessoas para outro lugar.';

export const EVA_SUPPORT_GUIDES: Record<EvaSupportGuideId, EvaSupportGuide> = {
  participant: {
    context: 'Área do participante',
    intro: 'Posso explicar como entrar, acompanhar a inscrição, usar a credencial e enviar um trabalho, sem olhar os dados de outra pessoa.',
    questions: [
      { question: 'Como entro na minha inscrição?', answer: 'Na conta, abra o evento. Sem a conta, use o código da inscrição e o mesmo documento informado na ficha. A senha da conta não é pedida nesta conversa.' },
      { question: 'Onde fica a credencial?', answer: 'Depois da inscrição confirmada, o QR aparece nesta área. Ele vale só para este evento e deve ser mostrado à equipe ou ao totem.' },
      { question: 'Posso corrigir um trabalho?', answer: 'Se o evento científico permitir correção, o botão fica no próprio trabalho. A versão anterior e os pareceres dela permanecem. A nova versão volta para submissão.' },
      { question: 'Você vê meu documento ou pagamento?', answer: keptHere },
    ],
  },
  registration: {
    context: 'Inscrição pública',
    intro: 'Posso orientar a reserva, o protocolo e o pagamento. O valor final é calculado no servidor, não nesta conversa.',
    questions: [
      { question: 'Como reservo uma vaga?', answer: 'Escolha categoria e lote, preencha a ficha deste evento e confirme. Reenviar o formulário não cria outra reserva.' },
      { question: 'Onde eu pago?', answer: 'Se a vaga for paga, o botão abre o checkout seguro. A EVA não pede cartão, senha nem dados do pagador.' },
      { question: 'Para que serve o protocolo?', answer: 'Ele identifica a sua reserva neste evento. Guarde-o para acompanhar a inscrição. A EVA não repete o protocolo de outra pessoa.' },
      { question: 'Você guarda o que eu digitei?', answer: keptHere },
    ],
  },
  kiosk: {
    context: 'Totem de autoatendimento',
    intro: 'Posso explicar como imprimir a etiqueta neste totem. A identificação continua no teclado ou no leitor, não nesta conversa.',
    questions: [
      { question: 'Como imprimo a etiqueta?', answer: 'Use somente a forma ligada neste evento: CPF, e-mail, número de inscrição ou QR. Se a inscrição for encontrada, a etiqueta aparece para impressão.' },
      { question: 'E se eu errar o dado?', answer: 'Apague e tente de novo. A EVA não completa documento, e-mail ou código por você.' },
      { question: 'Meus dados saem da plataforma?', answer: keptHere },
    ],
  },
  desk: {
    context: 'Posto do operador',
    intro: 'Posso orientar busca, leitor, inscrição no posto e totem. Não consulto a lista de pessoas e não repito documento ou pagamento.',
    questions: [
      { question: 'Como encontro uma inscrição?', answer: 'Use Buscar com os dados que o posto pede, ou o Leitor para a credencial. O resultado fica na tela do posto, não nesta ajuda.' },
      { question: 'Como ligo o totem?', answer: 'Quem organiza e tem permissão de credencial escolhe CPF, e-mail, QR ou número de inscrição e salva. O link do totem tem validade e abre só o autoatendimento deste evento.' },
      { question: 'Você mostra o documento do participante?', answer: keptHere },
    ],
  },
  registrations: {
    context: 'Inscrições recebidas',
    intro: 'Posso explicar os filtros desta lista. Não exporto nomes, protocolos ou pagamentos e não abro a ficha de ninguém.',
    questions: [
      { question: 'Como filtro a lista?', answer: 'Escolha a situação ou busque o protocolo exato. Atualizar recarrega a página atual, sem criar outro arquivo.' },
      { question: 'O que as situações significam?', answer: 'Confirmada já tem vaga. Aguardando pagamento ainda depende do checkout. Expirada e cancelada não entram no evento.' },
      { question: 'Você exporta esta lista?', answer: keptHere },
    ],
  },
  help: {
    context: 'Ajuda da plataforma',
    intro: 'Posso indicar o caminho geral de inscrição, credencial, programação e trabalhos. Não consulto um evento específico nem a conta de ninguém.',
    questions: [
      { question: 'Para quem é esta ajuda?', answer: 'Para qualquer pessoa: visitante, participante, convidado, operador ou organizador. O que cada um pode fazer depende do acesso da própria conta.' },
      { question: 'Você responde sobre o meu evento?', answer: 'Aqui, não. Abra a página do evento, a inscrição ou o painel correspondente. A EVA usa só o que essa tela já mostra para você.' },
      { question: 'Onde falo com a organização?', answer: 'Use o contato publicado na página do evento, quando existir. A EVA não inventa telefone, e-mail ou canal.' },
    ],
  },
  invitation: {
    context: 'Convite científico',
    intro: 'Posso explicar este convite. Não mostro a programação interna, outros convidados nem dados que não estejam nesta página.',
    questions: [
      { question: 'O que eu preciso fazer?', answer: 'Leia o convite e confirme ou recuse. A resposta fica registrada neste link. Não é necessário criar outra conta só para responder.' },
      { question: 'O link é seguro?', answer: 'Ele identifica só este convite. Não compartilhe o endereço se não quiser que outra pessoa responda no seu lugar.' },
      { question: 'Você revela dados do evento?', answer: keptHere },
    ],
  },
  access: {
    context: 'Escolha de área',
    intro: 'Posso ajudar a escolher entre participar e organizar. Não peço senha e não listo organizações ou inscrições além do que esta tela já mostrou.',
    questions: [
      { question: 'Qual área eu uso?', answer: 'Participante reúne inscrições, credencial e trabalhos. Organizador cria e opera eventos. A mesma conta pode ter as duas funções.' },
      { question: 'Não apareceu minha organização?', answer: 'Se a consulta falhou, tente de novo nesta tela. A EVA não cria organização nem altera o vínculo por conta própria.' },
      { question: 'Você pede minha senha?', answer: keptHere },
    ],
  },
  financial: {
    context: 'Responsável financeiro',
    intro: 'Posso explicar quem responde pela venda deste evento. Não leio CPF, CNPJ nem documento fiscal e não emito nota.',
    questions: [
      { question: 'O que eu confirmo aqui?', answer: 'A pessoa física ou jurídica da organização que vende a inscrição deste evento. A confirmação usa a versão já cadastrada dos dados da organização.' },
      { question: 'Você repete o documento?', answer: keptHere },
      { question: 'Esta tela emite nota?', answer: 'Não. Ela guarda o responsável. A emissão fiscal depende de integração e homologação próprias, em outra etapa.' },
    ],
  },
  exhibitor: {
    context: 'Área da empresa expositora',
    intro: 'Posso orientar dados cadastrais, representantes, formulários, pagamentos e downloads desta empresa. Não mostro outra empresa e não peço senha compartilhada.',
    questions: [
      { question: 'Como a empresa entra?', answer: 'Com a conta Evolvia do e-mail que a organização cadastrou, depois de confirmar esse e-mail. Representante entra com a conta do próprio e-mail cadastrado.' },
      { question: 'Onde envio credencial e pedido?', answer: 'Na aba Formulários. O prazo e a cota vêm da organização. Fora do prazo, o formulário continua visível e não aceita novo envio.' },
      { question: 'Esta área emite boleto?', answer: 'Não. Os valores solicitados aparecem em Pagamentos. A confirmação fica com a organização. Não peça cartão nem senha nesta conversa.' },
      { question: 'Você mostra o documento de outra empresa?', answer: keptHere },
    ],
  },
  overview: {
    context: 'Visão geral do evento',
    intro: 'Posso indicar o que esta visão geral organiza. Não publico o evento, não abro inscrição e não leio a lista de participantes.',
    questions: [
      { question: 'Por onde eu começo?', answer: 'Use os cartões desta tela para divulgação, inscrições, credenciamento e os recursos que o evento já tem ligados. O menu lateral repete esses caminhos.' },
      { question: 'Esta tela publica o evento?', answer: 'Não. A visão geral só orienta. A página pública e a abertura das inscrições continuam em etapas próprias, com confirmação.' },
      { question: 'Você mostra quem está inscrito?', answer: keptHere },
    ],
  },
  communication: {
    context: 'Mensagens do evento',
    intro: 'Posso indicar onde o rascunho é guardado e quando o envio existe. Não leio destinatários e não disparo mensagem.',
    questions: [
      { question: 'Onde eu salvo o rascunho?', answer: 'Na aba Escrever, o botão Salvar rascunho fica abaixo da mensagem. Ele só libera quando o assunto está preenchido e ainda há alteração não gravada. A lista do que já foi guardado fica na aba Rascunhos.' },
      { question: 'Quando o envio fica disponível?', answer: 'Nesta tela, o envio não está disponível. O aviso no topo diz que SMTP, destinatários e disparo em lote estão em preparação. Não há botão de enviar. Salvar rascunho não envia e-mail.' },
      { question: 'Posso abrir outro rascunho?', answer: 'Se houver alteração não salva, use Salvar rascunho ou Novo rascunho antes. Novo rascunho pede confirmação para descartar o que ainda não foi gravado. A versão já salva permanece na aba Rascunhos.' },
      { question: 'Você envia esta mensagem para alguém?', answer: keptHere },
    ],
  },
  exhibitorCentral: {
    context: 'Central do expositor',
    intro: 'Posso orientar empresas, cotas, credenciais, formulários e pedidos deste evento. Não mostro o documento de uma empresa e não entro na conta dela.',
    questions: [
      { question: 'O que eu cadastro aqui?', answer: 'A empresa expositora ou prestadora, a cota de crachás e os formulários que ela vai preencher. A empresa entra depois com a própria conta.' },
      { question: 'A cota impede um crachá a mais?', answer: 'Sim. A cota desta tela limita o que a empresa pode pedir. O credenciamento no CAEX não aumenta a cota sozinho.' },
      { question: 'Você abre a senha da empresa?', answer: keptHere },
    ],
  },
  caex: {
    context: 'CAEX',
    intro: 'Posso explicar o atendimento de expositor e prestador. Não imprimo crachá daqui e não mostro documento completo.',
    questions: [
      { question: 'Para que serve o CAEX?', answer: 'Para localizar a empresa, conferir credenciais e registrar atendimento deste evento. A ficha da empresa continua na central do expositor.' },
      { question: 'Como acho uma empresa?', answer: 'Use a busca e o tipo de credencial desta tela. O resultado fica na lista, não nesta conversa.' },
      { question: 'Você revela o documento do crachá?', answer: keptHere },
    ],
  },
  reports: {
    context: 'Relatórios do evento',
    intro: 'Posso explicar o que estes números representam. Não exporto nomes, protocolos ou pagamentos por esta conversa.',
    questions: [
      { question: 'Os números são a lista de pessoas?', answer: 'Não. São contagens e valores agregados deste evento. A exportação disponível na tela segue o relatório selecionado, sem abrir ficha individual aqui.' },
      { question: 'O valor recebido é o caixa do evento?', answer: 'Não. Ele mostra pagamentos confirmados no checkout. Não inclui caixa presencial, estorno nem nota fiscal.' },
      { question: 'Você envia este relatório para fora?', answer: keptHere },
    ],
  },
  reportsOverview: {
    context: 'Visão consolidada',
    intro: 'Posso orientar a leitura do resumo. Não misturo gestão operacional com estes indicadores.',
    questions: [
      { question: 'Por onde começo?', answer: 'Use os atalhos desta página ou o menu Relatórios para abrir um recorte específico. Cada URL mostra só o assunto escolhido.' },
      { question: 'Posso exportar daqui?', answer: 'Sim. Os botões de exportação desta tela seguem o recorte consolidado disponível.' },
      { question: 'Você abre fichas individuais?', answer: keptHere },
    ],
  },
  reportsRegistration: {
    context: 'Relatório de inscrições',
    intro: 'Posso explicar categorias e situações. Não altero inscrições por esta conversa.',
    questions: [
      { question: 'Confirmadas incluem pendentes?', answer: 'Não. Situações pendentes, expiradas e canceladas aparecem no recorte de situação; os demais usam confirmadas.' },
      { question: 'Onde gerencio inscritos?', answer: 'Use o atalho para a gestão de inscrições. Esta página permanece em Relatórios.' },
      { question: 'Você lista nomes aqui?', answer: keptHere },
    ],
  },
  reportsFinancial: {
    context: 'Relatório financeiro',
    intro: 'Posso explicar valores agregados do checkout. Não movo dinheiro nem emito nota.',
    questions: [
      { question: 'Recebido é caixa?', answer: 'Não. É pagamento confirmado no checkout, sem caixa presencial nem receita líquida automática.' },
      { question: 'Onde configuro o responsável?', answer: 'Na gestão financeira do evento. Relatório e configuração são áreas distintas.' },
      { question: 'Você revela compradores?', answer: keptHere },
    ],
  },
  reportsAttendance: {
    context: 'Relatório de credenciamento',
    intro: 'Posso explicar o primeiro credenciamento por dia e horário. Não registro presença daqui.',
    questions: [
      { question: 'É fluxo de entradas?', answer: 'Não. Cada inscrição conta uma vez no primeiro credenciamento.' },
      { question: 'Onde opero o posto?', answer: 'No credenciamento operacional. Esta página só apresenta indicadores.' },
      { question: 'Você imprime etiquetas daqui?', answer: keptHere },
    ],
  },
  reportsCredentials: {
    context: 'Relatório de credenciais',
    intro: 'Posso explicar emissões e impressões agregadas. Não emito credencial por esta conversa.',
    questions: [
      { question: 'Isto é o mesmo que presença?', answer: 'Não. Esta página destaca credenciais e impressões; presença fica no relatório de credenciamento.' },
      { question: 'Onde imprimo?', answer: 'Na área de impressão do credenciamento operacional.' },
      { question: 'Você mostra documentos?', answer: keptHere },
    ],
  },
  reportsScientific: {
    context: 'Relatório científico',
    intro: 'Posso explicar a situação agregada dos trabalhos. Não altero pareceres daqui.',
    questions: [
      { question: 'Aceite prova apresentação?', answer: 'Não. Situação registrada e planejamento não comprovam apresentação ou presença.' },
      { question: 'Onde avalio trabalhos?', answer: 'Na gestão científica. Relatório e avaliação são experiências distintas.' },
      { question: 'Você revela autores?', answer: keptHere },
    ],
  },
  reportsBenefits: {
    context: 'Relatório de benefícios',
    intro: 'Posso explicar cupons, convites ou cortesias com dados reais do evento. Não crio códigos daqui.',
    questions: [
      { question: 'De onde vêm estes números?', answer: 'Do relatório de pagamentos, quando houver, e do catálogo de benefícios com usos registrados.' },
      { question: 'Onde cadastro cupons?', answer: 'Na gestão de benefícios. Esta página só consulta.' },
      { question: 'Você revela quem usou o código?', answer: keptHere },
    ],
  },
  reportsVisits: {
    context: 'Relatório de visitas',
    intro: 'Posso explicar aberturas agregadas da página pública. Não identifico visitantes.',
    questions: [
      { question: 'É visitante único?', answer: 'Não. Cada abertura aceita soma um, sem perfil, IP ou origem.' },
      { question: 'Onde edito a divulgação?', answer: 'Na área de divulgação do evento.' },
      { question: 'Você rastreia pessoas?', answer: keptHere },
    ],
  },
  reportsExports: {
    context: 'Exportações de relatórios',
    intro: 'Posso orientar a exportação CSV do recorte disponível. Não invento colunas.',
    questions: [
      { question: 'O CSV segue os filtros?', answer: 'O recorte desta página e o filtro de dia, quando aplicável, seguem a exportação selecionada.' },
      { question: 'Posso exportar tudo?', answer: 'Sim, quando a ação de todos os agregados estiver disponível nesta tela.' },
      { question: 'Você envia o arquivo por e-mail?', answer: keptHere },
    ],
  },
  reportsFields: {
    context: 'Perfil dos participantes',
    intro: 'Posso explicar campos estatísticos da ficha. Não altero respostas daqui.',
    questions: [
      { question: 'Por que um campo não aparece?', answer: 'Só entram campos estatísticos habilitados na ficha deste evento.' },
      { question: 'Onde configuro a ficha?', answer: 'Na ficha de inscrição, fora desta página de relatório.' },
      { question: 'Você mostra respostas nominais?', answer: keptHere },
    ],
  },
  deskReader: {
    context: 'Leitor de QR',
    intro: 'Posso orientar a leitura no posto. Não invento presença.',
    questions: [
      { question: 'O que este modo faz?', answer: 'Lê o QR ou o código da etiqueta para localizar a inscrição neste evento.' },
      { question: 'E se a leitura falhar?', answer: 'Use a busca do posto. A autorização continua no servidor.' },
      { question: 'Você grava o documento completo?', answer: keptHere },
    ],
  },
  deskLabels: {
    context: 'Etiquetas do posto',
    intro: 'Posso orientar a lista de etiquetas. Não altero o layout fiscal ou financeiro.',
    questions: [
      { question: 'Quem aparece na lista?', answer: 'Inscrições confirmadas deste evento, conforme a consulta do posto.' },
      { question: 'A prévia ilegível imprime?', answer: 'Não. A plataforma bloqueia impressão quando a etiqueta não cabe.' },
      { question: 'Você copia a lista para fora?', answer: keptHere },
    ],
  },
  deskPrint: {
    context: 'Impressão do posto',
    intro: 'Posso orientar a impressão da lista. Não envio para impressoras externas daqui.',
    questions: [
      { question: 'Isto emite certificado?', answer: 'Não. É a lista operacional do posto deste evento.' },
      { question: 'Posso usar Ctrl+P?', answer: 'Use o fluxo da tela. Bloqueios de legibilidade continuam valendo.' },
      { question: 'Você mostra dados de outro evento?', answer: keptHere },
    ],
  },
};

/** Guia EVA do shell autenticado do evento (sem inventar capacidade nova). */
export function evaGuideForWorkspaceSection(section: string, reportSlug?: string | null, deskMode?: string | null): EvaSupportGuideId {
  if (section === 'reports') {
    return evaGuideForReportSlug(reportSlug);
  }
  if (section === 'check-in') {
    return evaGuideForDeskMode(deskMode);
  }
  switch (section) {
    case 'overview':
      return 'overview';
    case 'communication':
      return 'communication';
    case 'registrations':
      return 'registrations';
    case 'financial':
      return 'financial';
    case 'exhibitors':
      return 'exhibitorCentral';
    case 'caex':
      return 'caex';
    default:
      return 'overview';
  }
}

export function evaGuideForReportSlug(slug?: string | null): EvaSupportGuideId {
  switch (slug) {
    case 'visao-geral':
      return 'reportsOverview';
    case 'inscricoes':
      return 'reportsRegistration';
    case 'perfil':
      return 'reportsFields';
    case 'financeiro':
      return 'reportsFinancial';
    case 'cupons':
    case 'cortesias':
      return 'reportsBenefits';
    case 'cientifico':
    case 'avaliacoes-cientificas':
      return 'reportsScientific';
    case 'credenciamento':
    case 'controle-acesso':
      return 'reportsAttendance';
    case 'credenciais':
      return 'reportsCredentials';
    case 'visitas':
      return 'reportsVisits';
    case 'exportacoes':
      return 'reportsExports';
    default:
      return 'reports';
  }
}

export function evaGuideForDeskMode(mode?: string | null): EvaSupportGuideId {
  switch (mode) {
    case 'reader':
    case 'leitor':
      return 'deskReader';
    case 'labels':
    case 'etiquetas':
      return 'deskLabels';
    case 'print':
    case 'impressao':
      return 'deskPrint';
    case 'search':
    case 'busca':
    case 'kiosk':
    case 'totens':
    case 'report':
    case 'relatorio':
    case 'raffle':
    case 'sorteio':
    case 'register':
    case 'nova-inscricao':
    case 'kit':
    case 'kit-report':
    case 'relatorio-kits':
    case 'settings':
    case 'configuracao':
      return 'deskLabels';
    default:
      return 'desk';
  }
}
