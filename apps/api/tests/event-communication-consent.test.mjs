/**
 * Autorização de comunicação com autores científicos (G6.8).
 *
 * Importa de `../dist/` porque é o padrão desta pasta e porque `npm run build`
 * roda antes de `test:unit` nos dois lugares em que ela executa: no job de
 * qualidade e dentro da imagem da API. O módulo não tem import de runtime,
 * então o que é testado aqui é a decisão inteira.
 *
 * O que estes casos protegem é uma recusa. Hoje o serviço responde "Autores
 * exigem base legal e consentimento de comunicação específicos antes do envio
 * em lote" e NÃO despacha. Trocar essa recusa por um controle só é ganho se o
 * controle negar nos mesmos casos — e mais alguns. Por isso a maior parte dos
 * casos abaixo é negativa.
 *
 * PROCEDÊNCIA PASSOU A SER OBRIGATÓRIA, e por isso a fábrica `registro()`
 * abaixo ganhou `source`. Não é teste adaptado para esconder regressão: é campo
 * NOVO que o módulo passou a exigir, na mesma rodada, porque consentimento que
 * ninguém consegue demonstrar como foi colhido não autoriza envio. A prova de
 * que a exigência é real está nos casos de `procedencia_desconhecida` e no
 * mutante M11; sem eles, acrescentar o campo à fábrica seria exatamente a
 * manobra que esta nota nega.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMMUNICATION_CONSENT_PURPOSES,
  COMMUNICATION_CONSENT_SOURCES,
  CONSENT_DENIAL_REASONS,
  CONSENT_LEDGER_KINDS,
  decideCommunicationConsent,
  decideConsentFromLedger,
  isCommunicationConsentPurpose,
  isCommunicationConsentSource,
  consentGrantRequest,
  consentRevokeRequest,
  projectConsentFromLedger,
  revalidateBeforeDispatch,
  selectAuthorizedAuthorRecipients,
} from '../dist/event-communication-consent.policy.js';

const AGORA = new Date('2026-12-04T12:00:00.000Z');
const ANTES = new Date('2026-12-01T00:00:00.000Z');
const DEPOIS = new Date('2026-12-31T00:00:00.000Z');
const FIM = 'EVENT_BULK_AUTHORS';

const ESCOPO = { organizationId: 'org-1', eventId: 'ev-1' };
const alvo = (personId = 'p-1') => ({ ...ESCOPO, personId });
const registro = (extra = {}) => ({
  organizationId: 'org-1', eventId: 'ev-1', personId: 'p-1',
  purpose: FIM, grantedAt: ANTES, revokedAt: null, expiresAt: null,
  source: 'AUTHOR_PORTAL', ...extra,
});
const entrada = (extra = {}) => ({
  organizationId: 'org-1', eventId: 'ev-1', personId: 'p-1',
  purpose: FIM, kind: 'GRANTED', source: 'AUTHOR_PORTAL', occurredAt: ANTES, ...extra,
});
const autoria = (extra = {}) => ({
  organizationId: 'org-1', eventId: 'ev-1', personId: 'p-1',
  nome: 'Autora Um', email: 'autora.um@exemplo.test', ...extra,
});

// --------------------------------------------------------- a regra central

test('AUSÊNCIA DE REGISTRO NEGA: autoria, e-mail e participação não autorizam', () => {
  // É a linha que separa consentimento de inferência. Se este caso cair, a
  // proteção virou decoração.
  for (const vazio of [null, undefined]) {
    const d = decideCommunicationConsent(vazio, alvo(), FIM, AGORA);
    assert.equal(d.permitido, false);
    assert.equal(d.motivo, 'sem_registro');
  }
});

test('registro completo e vigente autoriza', () => {
  assert.deepEqual(decideCommunicationConsent(registro(), alvo(), FIM, AGORA), { permitido: true, motivo: null });
});

// ------------------------------------------------- escopo e isolamento

test('ISOLAMENTO: consentimento de outra organização, outro evento ou outro titular nega', () => {
  const casos = [
    [{ organizationId: 'org-2' }, 'outra_organizacao'],
    [{ eventId: 'ev-2' }, 'outro_evento'],
    [{ personId: 'p-9' }, 'outro_titular'],
  ];
  for (const [mudanca, motivo] of casos) {
    const d = decideCommunicationConsent(registro(mudanca), alvo(), FIM, AGORA);
    assert.equal(d.permitido, false, JSON.stringify(mudanca));
    assert.equal(d.motivo, motivo);
  }
});

test('FINALIDADE: outra finalidade, e finalidade desconhecida, negam', () => {
  assert.equal(decideCommunicationConsent(registro({ purpose: 'OUTRA' }), alvo(), FIM, AGORA).motivo, 'outra_finalidade');
  // Finalidade que não está na lista nunca autoriza, nem com registro casando.
  assert.equal(decideCommunicationConsent(registro({ purpose: 'QUALQUER' }), alvo(), 'QUALQUER', AGORA).motivo, 'outra_finalidade');
  assert.equal(isCommunicationConsentPurpose('QUALQUER'), false);
  assert.equal(isCommunicationConsentPurpose(FIM), true);
  assert.deepEqual([...COMMUNICATION_CONSENT_PURPOSES], [FIM]);
});

// ------------------------------------------------- tempo e revogação

test('REGISTRO TEMPORAL: sem instante de concessão nega, e data no futuro não é consentimento', () => {
  assert.equal(decideCommunicationConsent(registro({ grantedAt: null }), alvo(), FIM, AGORA).motivo, 'sem_instante_de_concessao');
  assert.equal(decideCommunicationConsent(registro({ grantedAt: DEPOIS }), alvo(), FIM, AGORA).motivo, 'concessao_no_futuro');
});

test('REVOGAÇÃO: qualquer revogação registrada nega, inclusive datada no futuro', () => {
  assert.equal(decideCommunicationConsent(registro({ revokedAt: ANTES }), alvo(), FIM, AGORA).motivo, 'revogado');
  // Revogação futura já é vontade declarada. Na dúvida entre enviar e não
  // enviar, não enviar.
  assert.equal(decideCommunicationConsent(registro({ revokedAt: DEPOIS }), alvo(), FIM, AGORA).motivo, 'revogado');
});

test('EXPIRAÇÃO: vencido nega; ainda válido autoriza; borda exata nega', () => {
  assert.equal(decideCommunicationConsent(registro({ expiresAt: ANTES }), alvo(), FIM, AGORA).motivo, 'expirado');
  assert.equal(decideCommunicationConsent(registro({ expiresAt: DEPOIS }), alvo(), FIM, AGORA).permitido, true);
  // Vencer exatamente agora é vencido: o limite pertence ao lado que nega.
  assert.equal(decideCommunicationConsent(registro({ expiresAt: AGORA }), alvo(), FIM, AGORA).motivo, 'expirado');
});

test('DATA CORROMPIDA NEGA, em vez de virar comparação sempre falsa', () => {
  // `new Date('lixo')` é Invalid Date; toda comparação com ele é falsa. Se o
  // código comparasse direto, revokedAt podre leria como "não revogado" — ou
  // seja, dado corrompido AUTORIZARIA.
  assert.equal(decideCommunicationConsent(registro({ grantedAt: 'nao-e-data' }), alvo(), FIM, AGORA).motivo, 'sem_instante_de_concessao');
  assert.equal(decideCommunicationConsent(registro({ revokedAt: 'nao-e-data' }), alvo(), FIM, AGORA).motivo, 'revogado');
  assert.equal(decideCommunicationConsent(registro({ expiresAt: 'nao-e-data' }), alvo(), FIM, AGORA).motivo, 'expirado');
});

test('data em texto ISO vale tanto quanto Date', () => {
  assert.equal(decideCommunicationConsent(registro({ grantedAt: ANTES.toISOString() }), alvo(), FIM, AGORA).permitido, true);
});

// ------------------------------------------------- seleção em lote

test('seleciona só os autorizados, e conta cada recusa pelo motivo', () => {
  const autorias = [
    autoria({ personId: 'p-1', email: 'um@exemplo.test' }),
    autoria({ personId: 'p-2', email: 'dois@exemplo.test' }),
    autoria({ personId: 'p-3', email: 'tres@exemplo.test' }),
    autoria({ personId: 'p-4', email: 'quatro@exemplo.test' }),
  ];
  const consentimentos = [
    registro({ personId: 'p-1' }),
    registro({ personId: 'p-2', revokedAt: ANTES }),
    registro({ personId: 'p-3', purpose: 'OUTRA' }),
    // p-4 sem registro nenhum
  ];
  const r = selectAuthorizedAuthorRecipients(autorias, consentimentos, ESCOPO, FIM, AGORA);
  assert.deepEqual(r.recipients.map(c => c.email), ['um@exemplo.test']);
  assert.equal(r.excludedByReason.revogado, 1);
  assert.equal(r.excludedByReason.outra_finalidade, 1);
  assert.equal(r.excludedByReason.sem_registro, 1);
});

test('DEDUPLICAÇÃO pelo endereço canônico, com os titulares acumulados', () => {
  const autorias = [
    autoria({ personId: 'p-1', email: 'Mesma@Exemplo.Test', nome: 'Primeira' }),
    autoria({ personId: 'p-2', email: ' mesma@exemplo.test ', nome: 'Segunda' }),
  ];
  const r = selectAuthorizedAuthorRecipients(
    autorias, [registro({ personId: 'p-1' }), registro({ personId: 'p-2' })], ESCOPO, FIM, AGORA,
  );
  assert.equal(r.recipients.length, 1, 'o mesmo endereço em duas autorias virou dois envios');
  assert.equal(r.recipients[0].email, 'mesma@exemplo.test', 'o endereço não foi canonizado como o outbox indexa');
  assert.deepEqual([...r.recipients[0].personIds], ['p-1', 'p-2']);
  assert.equal(r.duplicates, 1);
});

test('endereço ausente, malformado ou com caractere de injeção é descartado', () => {
  const autorias = [
    autoria({ personId: 'p-1', email: null }),
    autoria({ personId: 'p-2', email: 'sem-arroba' }),
    autoria({ personId: 'p-3', email: 'a<b>@exemplo.test' }),
    autoria({ personId: 'p-4', email: 'quebra\nlinha@exemplo.test' }),
  ];
  const consentimentos = ['p-1', 'p-2', 'p-3', 'p-4'].map(personId => registro({ personId }));
  const r = selectAuthorizedAuthorRecipients(autorias, consentimentos, ESCOPO, FIM, AGORA);
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.email_ausente_ou_invalido, 4);
});

test('ISOLAMENTO na seleção: autoria de outro escopo é descartada, e registro de outro escopo não autoriza', () => {
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1', organizationId: 'org-2' }), autoria({ personId: 'p-2', eventId: 'ev-2' })],
    [registro({ personId: 'p-1', organizationId: 'org-2' }), registro({ personId: 'p-2', eventId: 'ev-2' })],
    ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.autoria_fora_do_escopo, 2);
});

test('registro de OUTRO evento não autoriza autoria DESTE evento', () => {
  // O caso que uma consulta mal escrita produziria: o índice por titular não
  // pode aceitar registro fora do escopo pedido.
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1' })], [registro({ personId: 'p-1', eventId: 'ev-2' })], ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.sem_registro, 1);
});

test('nome é higienizado e tem reserva quando vazio', () => {
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ nome: '<script>x</script> Maria ' }), autoria({ personId: 'p-2', nome: '   ', email: 'b@exemplo.test' })],
    [registro(), registro({ personId: 'p-2' })], ESCOPO, FIM, AGORA,
  );
  assert.ok(!r.recipients[0].name.includes('<'));
  assert.equal(r.recipients[1].name, 'Nome não informado');
});

test('toda chave de motivo existe, para contador nunca virar undefined++', () => {
  const r = selectAuthorizedAuthorRecipients([], [], ESCOPO, FIM, AGORA);
  for (const motivo of CONSENT_DENIAL_REASONS) assert.equal(r.excludedByReason[motivo], 0, motivo);
});

// ------------------------------------------------- revalidação no despacho

test('REVALIDAÇÃO: quem revogou entre a prévia e o despacho é descartado', () => {
  const destinatarios = [
    { name: 'Um', email: 'um@exemplo.test', personIds: ['p-1'] },
    { name: 'Dois', email: 'dois@exemplo.test', personIds: ['p-2'] },
  ];
  const agoraDoDespacho = [registro({ personId: 'p-1' }), registro({ personId: 'p-2', revokedAt: AGORA })];
  const r = revalidateBeforeDispatch(destinatarios, agoraDoDespacho, ESCOPO, FIM, AGORA);
  assert.deepEqual(r.manter.map(d => d.email), ['um@exemplo.test']);
  assert.deepEqual(r.descartar, [{ email: 'dois@exemplo.test', motivo: 'revogado' }]);
});

test('REVALIDAÇÃO conservadora: endereço compartilhado cai se UM dos titulares revogou', () => {
  // Sem isto, bastaria um co-autor ainda consentindo para a revogação do outro
  // não ter efeito no endereço que os dois compartilham.
  const r = revalidateBeforeDispatch(
    [{ name: 'Compartilhado', email: 'lab@exemplo.test', personIds: ['p-1', 'p-2'] }],
    [registro({ personId: 'p-1' }), registro({ personId: 'p-2', revokedAt: AGORA })],
    ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.manter, []);
  assert.equal(r.descartar[0].motivo, 'revogado');
});

test('REVALIDAÇÃO: destinatário sem titular nenhum cai, em vez de passar por ausência de revogação', () => {
  const r = revalidateBeforeDispatch(
    [{ name: 'Órfão', email: 'orfao@exemplo.test', personIds: [] }], [], ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.manter, []);
  assert.equal(r.descartar[0].motivo, 'sem_registro');
});

test('REVALIDAÇÃO: consentimento que expirou entre prévia e despacho cai', () => {
  const r = revalidateBeforeDispatch(
    [{ name: 'Um', email: 'um@exemplo.test', personIds: ['p-1'] }],
    [registro({ personId: 'p-1', expiresAt: ANTES })], ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.manter, []);
  assert.equal(r.descartar[0].motivo, 'expirado');
});

test('REVALIDAÇÃO não reaproveita consentimento de outro escopo', () => {
  const r = revalidateBeforeDispatch(
    [{ name: 'Um', email: 'um@exemplo.test', personIds: ['p-1'] }],
    [registro({ personId: 'p-1', organizationId: 'org-2' })], ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.manter, []);
  assert.equal(r.descartar[0].motivo, 'sem_registro');
});

// ---------------------------------------------------------------------------
// Achados da revisão da #764. Cada caso abaixo FALHAVA na primeira versão.
// ---------------------------------------------------------------------------

test('ACHADO 1: revogação ANTERIOR à seleção bloqueia o endereço compartilhado', () => {
  // O defeito: o titular revogado era descartado com `continue` e não entrava
  // na composição do destinatário. O destinatário nascia só com quem
  // consentia, e a revalidação depois o aprovava — então a mensagem chegava ao
  // endereço de quem havia revogado.
  const autorias = [
    autoria({ personId: 'p-1', email: 'lab@exemplo.test', nome: 'Consentiu' }),
    autoria({ personId: 'p-2', email: 'lab@exemplo.test', nome: 'Revogou' }),
  ];
  const consentimentos = [registro({ personId: 'p-1' }), registro({ personId: 'p-2', revokedAt: ANTES })];
  const r = selectAuthorizedAuthorRecipients(autorias, consentimentos, ESCOPO, FIM, AGORA);
  assert.deepEqual(r.recipients, [], 'o endereço compartilhado foi emitido apesar de uma revogação');
  assert.equal(r.excludedByReason.revogado, 1);
  // Quem consentiu também cai, e é contado pelo motivo certo: ele deu
  // consentimento, o endereço é que está bloqueado.
  assert.equal(r.excludedByReason.endereco_compartilhado_bloqueado, 1);
});

test('ACHADO 1: endereço compartilhado por quem NUNCA registrou também bloqueia', () => {
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1', email: 'lab@exemplo.test' }), autoria({ personId: 'p-2', email: 'lab@exemplo.test' })],
    [registro({ personId: 'p-1' })], ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.sem_registro, 1);
  assert.equal(r.excludedByReason.endereco_compartilhado_bloqueado, 1);
});

test('ACHADO 1: endereço compartilhado por DOIS que consentem continua saindo, uma vez', () => {
  // O conservadorismo não pode virar bloqueio geral: dois consentimentos no
  // mesmo endereço são um destinatário legítimo.
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1', email: 'lab@exemplo.test', nome: 'Primeira' }),
      autoria({ personId: 'p-2', email: 'LAB@exemplo.test', nome: 'Segunda' })],
    [registro({ personId: 'p-1' }), registro({ personId: 'p-2' })], ESCOPO, FIM, AGORA,
  );
  assert.equal(r.recipients.length, 1);
  assert.deepEqual([...r.recipients[0].personIds], ['p-1', 'p-2'], 'personIds tem de levar OS DOIS titulares');
  assert.equal(r.excludedByReason.endereco_compartilhado_bloqueado, 0);
});

test('ACHADO 1: a ordem das autorias não muda o bloqueio', () => {
  const consentimentos = [registro({ personId: 'p-1' }), registro({ personId: 'p-2', revokedAt: ANTES })];
  const consentePrimeiro = [
    autoria({ personId: 'p-1', email: 'lab@exemplo.test' }),
    autoria({ personId: 'p-2', email: 'lab@exemplo.test' }),
  ];
  const revogadoPrimeiro = [consentePrimeiro[1], consentePrimeiro[0]];
  for (const autorias of [consentePrimeiro, revogadoPrimeiro]) {
    assert.deepEqual(selectAuthorizedAuthorRecipients(autorias, consentimentos, ESCOPO, FIM, AGORA).recipients, []);
  }
});

test('ACHADO 1: seleção e despacho ENCADEADOS — revogação depois da seleção também cai', () => {
  const autorias = [
    autoria({ personId: 'p-1', email: 'lab@exemplo.test' }),
    autoria({ personId: 'p-2', email: 'lab@exemplo.test' }),
  ];
  const naSelecao = [registro({ personId: 'p-1' }), registro({ personId: 'p-2' })];
  const selecao = selectAuthorizedAuthorRecipients(autorias, naSelecao, ESCOPO, FIM, AGORA);
  assert.equal(selecao.recipients.length, 1, 'na seleção os dois consentiam');

  // p-2 revoga entre a seleção e o despacho.
  const noDespacho = [registro({ personId: 'p-1' }), registro({ personId: 'p-2', revokedAt: AGORA })];
  const revalidacao = revalidateBeforeDispatch(selecao.recipients, noDespacho, ESCOPO, FIM, AGORA);
  assert.deepEqual(revalidacao.manter, [], 'a revogação posterior não teve efeito');
  assert.equal(revalidacao.descartar[0].motivo, 'revogado');

  // E a prévia reconstruída já não oferece o endereço.
  const reconstruida = selectAuthorizedAuthorRecipients(autorias, noDespacho, ESCOPO, FIM, AGORA);
  assert.deepEqual(reconstruida.recipients, [], 'a prévia reconstruída ainda oferece o endereço revogado');
});

test('ACHADO 2: a autorização NÃO depende da ordem dos registros', () => {
  // O defeito: índice só por titular, com `set` sobrescrevendo. Um registro de
  // outra finalidade depois do aplicável apagava o aplicável.
  const aplicavel = registro({ personId: 'p-1' });
  const deOutraFinalidade = registro({ personId: 'p-1', purpose: 'OUTRA_COISA' });
  for (const consentimentos of [[aplicavel, deOutraFinalidade], [deOutraFinalidade, aplicavel]]) {
    const r = selectAuthorizedAuthorRecipients([autoria({ personId: 'p-1' })], consentimentos, ESCOPO, FIM, AGORA);
    assert.equal(r.recipients.length, 1, 'a ordem dos registros mudou a autorização');
  }
});

test('ACHADO 2: registro revogado NÃO pode ser encoberto por outro de outra finalidade', () => {
  // A direção perigosa: com índice por titular, a ordem podia esconder a
  // revogação da finalidade que importa.
  const revogadoDoFim = registro({ personId: 'p-1', revokedAt: ANTES });
  const outraValida = registro({ personId: 'p-1', purpose: 'OUTRA_COISA' });
  for (const consentimentos of [[revogadoDoFim, outraValida], [outraValida, revogadoDoFim]]) {
    const r = selectAuthorizedAuthorRecipients([autoria({ personId: 'p-1' })], consentimentos, ESCOPO, FIM, AGORA);
    assert.deepEqual(r.recipients, [], 'a revogação foi encoberta por registro de outra finalidade');
    assert.equal(r.excludedByReason.revogado, 1);
  }
});

test('ACHADO 2: registros DUPLICADOS para a mesma finalidade negam, em vez de escolher um', () => {
  // Dois registros para o mesmo titular e a mesma finalidade violam a
  // unicidade que o banco deve garantir. Escolher um deles faria a
  // autorização depender de qual linha o SELECT trouxe primeiro.
  const r = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1' })],
    [registro({ personId: 'p-1' }), registro({ personId: 'p-1', grantedAt: AGORA })],
    ESCOPO, FIM, AGORA,
  );
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.registros_conflitantes, 1);
});

test('ACHADO 2: titular com registro de OUTRA finalidade recusa por outra_finalidade, e sem nenhum por sem_registro', () => {
  // A recusa é a mesma; o motivo não, e é o motivo que o operador consegue
  // corrigir.
  const comOutra = selectAuthorizedAuthorRecipients(
    [autoria({ personId: 'p-1' })], [registro({ personId: 'p-1', purpose: 'OUTRA_COISA' })], ESCOPO, FIM, AGORA,
  );
  assert.equal(comOutra.excludedByReason.outra_finalidade, 1);
  assert.equal(comOutra.excludedByReason.sem_registro, 0);

  const semNada = selectAuthorizedAuthorRecipients([autoria({ personId: 'p-1' })], [], ESCOPO, FIM, AGORA);
  assert.equal(semNada.excludedByReason.sem_registro, 1);
  assert.equal(semNada.excludedByReason.outra_finalidade, 0);
});

test('ACHADO 2: a revalidação usa a MESMA indexação, e também não depende da ordem', () => {
  // As duas divergirem foi a causa do primeiro achado. Agora é uma função só.
  const destinatario = [{ name: 'Um', email: 'um@exemplo.test', personIds: ['p-1'] }];
  const revogado = registro({ personId: 'p-1', revokedAt: ANTES });
  const outra = registro({ personId: 'p-1', purpose: 'OUTRA_COISA' });
  for (const consentimentos of [[revogado, outra], [outra, revogado]]) {
    const r = revalidateBeforeDispatch(destinatario, consentimentos, ESCOPO, FIM, AGORA);
    assert.deepEqual(r.manter, []);
    assert.equal(r.descartar[0].motivo, 'revogado');
  }
  const duplicados = revalidateBeforeDispatch(
    destinatario, [registro({ personId: 'p-1' }), registro({ personId: 'p-1' })], ESCOPO, FIM, AGORA,
  );
  assert.equal(duplicados.descartar[0].motivo, 'registros_conflitantes');
});

// --------------------------------------------------- procedência (G6.8/P0.2)

test('CONTRATO: a lista de procedências é a mesma do CHECK da migration', () => {
  // Se esta igualdade cair, banco e política passam a discordar sobre o que é
  // procedência válida — e aí uma linha gravada pelo banco pode ser recusada
  // pela política, ou pior, o contrário.
  assert.deepEqual([...COMMUNICATION_CONSENT_SOURCES], ['AUTHOR_PORTAL', 'OPERATOR', 'IMPORT']);
  assert.ok(CONSENT_DENIAL_REASONS.includes('procedencia_desconhecida'));
  assert.equal(new Set(CONSENT_DENIAL_REASONS).size, CONSENT_DENIAL_REASONS.length);
});

test('PROCEDÊNCIA AUSENTE NEGA: consentimento que ninguém sabe como foi colhido não autoriza', () => {
  for (const ruim of [null, undefined, '', '   ', 'WHATSAPP', 'author_portal', 'OPERATOR ', 0, {}]) {
    const d = decideCommunicationConsent(registro({ source: ruim }), alvo(), FIM, AGORA);
    assert.equal(d.permitido, false, 'procedência ' + JSON.stringify(ruim));
    assert.equal(d.motivo, 'procedencia_desconhecida');
  }
});

test('as três procedências da lista autorizam, e só elas', () => {
  for (const boa of COMMUNICATION_CONSENT_SOURCES) {
    assert.deepEqual(decideCommunicationConsent(registro({ source: boa }), alvo(), FIM, AGORA), { permitido: true, motivo: null });
    assert.equal(isCommunicationConsentSource(boa), true);
  }
  assert.equal(isCommunicationConsentSource('IMPORTAÇÃO'), false);
  assert.equal(isCommunicationConsentSource(null), false);
});

test('SELEÇÃO: autoria cujo registro não tem procedência não gera destinatário', () => {
  const r = selectAuthorizedAuthorRecipients([autoria()], [registro({ source: null })], ESCOPO, FIM, AGORA);
  assert.deepEqual(r.recipients, []);
  assert.equal(r.excludedByReason.procedencia_desconhecida, 1);
});

test('REVALIDAÇÃO: procedência que desaparece entre a prévia e o despacho derruba o destinatário', () => {
  const prévia = selectAuthorizedAuthorRecipients([autoria()], [registro()], ESCOPO, FIM, AGORA);
  assert.equal(prévia.recipients.length, 1);
  const saída = revalidateBeforeDispatch(prévia.recipients, [registro({ source: 'TELEFONE' })], ESCOPO, FIM, AGORA);
  assert.deepEqual(saída.manter, []);
  assert.deepEqual(saída.descartar, [{ email: 'autora.um@exemplo.test', motivo: 'procedencia_desconhecida' }]);
});

// ------------------------------------------- razão append-only (G6.8/P0.2)

test('RAZÃO: concessão isolada autoriza, e a projeção usa o instante da entrada', () => {
  const p = projectConsentFromLedger([entrada()], alvo(), FIM);
  assert.equal(p.ambiguidade, null);
  assert.equal(p.consideradas, 1);
  assert.equal(p.registro.grantedAt.getTime(), ANTES.getTime());
  assert.equal(p.registro.revokedAt, null);
  assert.equal(p.registro.source, 'AUTHOR_PORTAL');
  assert.deepEqual(decideConsentFromLedger([entrada()], alvo(), FIM, AGORA), { permitido: true, motivo: null });
});

test('RAZÃO: revogação posterior nega, e o histórico PRESERVA a concessão anterior', () => {
  // É exatamente o que a tabela de estado vigente perde ao sobrescrever.
  const entradas = [
    entrada({ occurredAt: ANTES }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-02T00:00:00.000Z'), source: 'OPERATOR' }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.grantedAt.getTime(), ANTES.getTime(), 'concessão anterior preservada');
  assert.equal(p.registro.revokedAt.getTime(), new Date('2026-12-02T00:00:00.000Z').getTime());
  const d = decideConsentFromLedger(entradas, alvo(), FIM, AGORA);
  assert.equal(d.permitido, false);
  assert.equal(d.motivo, 'revogado', 'o motivo tem de ser revogado, não falta de concessão');
});

test('RAZÃO: reconcessão depois da revogação volta a autorizar, sem apagar nada', () => {
  const entradas = [
    entrada({ occurredAt: ANTES }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-02T00:00:00.000Z') }),
    entrada({ occurredAt: new Date('2026-12-03T00:00:00.000Z'), source: 'OPERATOR' }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.revokedAt, null);
  assert.equal(p.registro.grantedAt.getTime(), new Date('2026-12-03T00:00:00.000Z').getTime());
  assert.equal(p.registro.source, 'OPERATOR', 'a procedência vigente é a da última ação');
  assert.deepEqual(decideConsentFromLedger(entradas, alvo(), FIM, AGORA), { permitido: true, motivo: null });
});

test('RAZÃO: a ordem do array não decide — entradas embaralhadas dão a mesma resposta', () => {
  const a = entrada({ occurredAt: ANTES });
  const b = entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-02T00:00:00.000Z') });
  const c = entrada({ occurredAt: new Date('2026-12-03T00:00:00.000Z') });
  const esperado = decideConsentFromLedger([a, b, c], alvo(), FIM, AGORA);
  for (const ordem of [[c, b, a], [b, c, a], [c, a, b], [a, c, b]]) {
    assert.deepEqual(decideConsentFromLedger(ordem, alvo(), FIM, AGORA), esperado);
  }
  assert.deepEqual(esperado, { permitido: true, motivo: null });
});

test('EMPATE NO INSTANTE NEGA: concessão e revogação no mesmo instante não decidem', () => {
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const entradas = [entrada({ occurredAt: mesmo }), entrada({ kind: 'REVOKED', occurredAt: mesmo })];
  assert.equal(projectConsentFromLedger(entradas, alvo(), FIM).ambiguidade, 'empate_no_instante');
  const d = decideConsentFromLedger(entradas, alvo(), FIM, AGORA);
  assert.equal(d.permitido, false);
  assert.equal(d.motivo, 'registros_conflitantes');
});

test('duas entradas IGUAIS no mesmo instante não são empate', () => {
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const entradas = [entrada({ occurredAt: mesmo }), entrada({ occurredAt: mesmo })];
  assert.equal(projectConsentFromLedger(entradas, alvo(), FIM).ambiguidade, null);
  assert.deepEqual(decideConsentFromLedger(entradas, alvo(), FIM, AGORA), { permitido: true, motivo: null });
});

test('RAZÃO: instante ilegível nega, mesmo havendo concessão válida depois', () => {
  // A entrada podre pode ser justamente a revogação. Descartá-la como ruído
  // seria descartar revogação.
  for (const podre of ['ontem', '', null, undefined]) {
    const entradas = [entrada({ occurredAt: podre }), entrada({ occurredAt: ANTES })];
    const p = projectConsentFromLedger(entradas, alvo(), FIM);
    assert.equal(p.registro, null, 'instante ' + JSON.stringify(podre));
    assert.equal(p.ambiguidade, 'instante_invalido');
    assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'sem_instante_de_concessao');
  }
});

test('RAZÃO: tipo de entrada desconhecido nega em vez de ser ignorado', () => {
  for (const tipo of ['SUSPENDED', 'granted', '', null]) {
    const entradas = [entrada({ occurredAt: ANTES }), entrada({ kind: tipo, occurredAt: new Date('2026-12-02T00:00:00.000Z') })];
    assert.equal(projectConsentFromLedger(entradas, alvo(), FIM).ambiguidade, 'tipo_desconhecido', 'tipo ' + JSON.stringify(tipo));
    assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'registros_conflitantes');
  }
  assert.deepEqual([...CONSENT_LEDGER_KINDS], ['GRANTED', 'REVOKED']);
});

test('ISOLAMENTO NA RAZÃO: entrada de outra organização, evento, titular ou finalidade é ignorada', () => {
  const foras = [
    entrada({ organizationId: 'org-2' }), entrada({ eventId: 'ev-2' }),
    entrada({ personId: 'p-9' }), entrada({ purpose: 'OUTRA_COISA' }),
  ];
  const p = projectConsentFromLedger(foras, alvo(), FIM);
  assert.equal(p.consideradas, 0);
  assert.equal(p.ignoradas, 4);
  assert.equal(p.registro, null);
  assert.equal(decideConsentFromLedger(foras, alvo(), FIM, AGORA).motivo, 'sem_registro');
  assert.equal(decideConsentFromLedger([], alvo(), FIM, AGORA).motivo, 'sem_registro');
});

test('RAZÃO: validade vinda da concessão é respeitada, e validade podre não vira validade eterna', () => {
  const expirada = [entrada({ occurredAt: ANTES, expiresAt: new Date('2026-12-03T00:00:00.000Z') })];
  assert.equal(decideConsentFromLedger(expirada, alvo(), FIM, AGORA).motivo, 'expirado');
  const futura = [entrada({ occurredAt: ANTES, expiresAt: DEPOIS })];
  assert.deepEqual(decideConsentFromLedger(futura, alvo(), FIM, AGORA), { permitido: true, motivo: null });
  const podre = [entrada({ occurredAt: ANTES, expiresAt: 'semana que vem' })];
  assert.equal(decideConsentFromLedger(podre, alvo(), FIM, AGORA).motivo, 'expirado');
});

test('RAZÃO: revogação sem concessão anterior nega por revogado, não por falta de concessão', () => {
  const entradas = [entrada({ kind: 'REVOKED', occurredAt: ANTES })];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.grantedAt.getTime(), ANTES.getTime());
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'revogado');
});

test('RAZÃO: procedência inválida na entrada vigente nega, como no registro gravado', () => {
  const entradas = [entrada({ occurredAt: ANTES, source: 'LIGAÇÃO' })];
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'procedencia_desconhecida');
});

test('RAZÃO: finalidade fora da lista nega antes de olhar a razão', () => {
  assert.equal(decideConsentFromLedger([entrada({ purpose: 'QUALQUER' })], alvo(), 'QUALQUER', AGORA).motivo, 'outra_finalidade');
});

test('RAZÃO: concessão datada no futuro não autoriza, mesmo sendo a última entrada', () => {
  const entradas = [entrada({ occurredAt: DEPOIS })];
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'concessao_no_futuro');
});

// ------------------- empate por campo decisório divergente (r4794904940)

test('EMPATE: dois GRANTED no mesmo instante com validades diferentes negam, nas duas ordens', () => {
  // Achado r4794904940. Comparar só o tipo deixava `noUltimoInstante[0]`
  // escolher qual concessão valia — uma vigente, outra expirada — e a ordem do
  // array decidia entre permitido e expirado.
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const vigenteAinda = entrada({ occurredAt: mesmo, expiresAt: DEPOIS });
  const jaExpirada = entrada({ occurredAt: mesmo, expiresAt: new Date('2026-12-03T00:00:00.000Z') });
  for (const ordem of [[vigenteAinda, jaExpirada], [jaExpirada, vigenteAinda]]) {
    const p = projectConsentFromLedger(ordem, alvo(), FIM);
    assert.equal(p.registro, null);
    assert.equal(p.ambiguidade, 'empate_no_instante');
    const d = decideConsentFromLedger(ordem, alvo(), FIM, AGORA);
    assert.equal(d.permitido, false);
    assert.equal(d.motivo, 'registros_conflitantes');
  }
});

test('EMPATE: dois GRANTED no mesmo instante com procedências diferentes negam, nas duas ordens', () => {
  // Procedência decide: uma inválida nega por procedencia_desconhecida. Duas
  // válidas e diferentes também não podem ser desempatadas pela ordem.
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const pares = [
    [entrada({ occurredAt: mesmo, source: 'AUTHOR_PORTAL' }), entrada({ occurredAt: mesmo, source: 'IMPORT' })],
    [entrada({ occurredAt: mesmo, source: 'AUTHOR_PORTAL' }), entrada({ occurredAt: mesmo, source: 'TELEFONE' })],
    [entrada({ occurredAt: mesmo, source: 'AUTHOR_PORTAL' }), entrada({ occurredAt: mesmo, source: null })],
  ];
  for (const [a, b] of pares) {
    for (const ordem of [[a, b], [b, a]]) {
      assert.equal(projectConsentFromLedger(ordem, alvo(), FIM).ambiguidade, 'empate_no_instante',
        'procedências ' + String(a.source) + ' e ' + String(b.source));
      assert.equal(decideConsentFromLedger(ordem, alvo(), FIM, AGORA).motivo, 'registros_conflitantes');
    }
  }
});

test('EMPATE: duas revogações no mesmo instante com procedências diferentes negam', () => {
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const entradas = [
    entrada({ kind: 'REVOKED', occurredAt: mesmo, source: 'OPERATOR' }),
    entrada({ kind: 'REVOKED', occurredAt: mesmo, source: 'AUTHOR_PORTAL' }),
  ];
  assert.equal(projectConsentFromLedger(entradas, alvo(), FIM).ambiguidade, 'empate_no_instante');
});

test('duplicata EQUIVALENTE no mesmo instante passa, inclusive com a data escrita de outro jeito', () => {
  // O conservadorismo não pode virar bloqueio geral: linha repetida com os
  // mesmos campos decisórios é inofensiva numa razão append-only.
  const mesmo = new Date('2026-12-02T00:00:00.000Z');
  const casos = [
    [entrada({ occurredAt: mesmo, expiresAt: DEPOIS }), entrada({ occurredAt: mesmo, expiresAt: DEPOIS })],
    // Mesmo instante de validade, escrito como Date e como texto ISO.
    [entrada({ occurredAt: mesmo, expiresAt: DEPOIS }), entrada({ occurredAt: mesmo, expiresAt: DEPOIS.toISOString() })],
    // actorUserId e reason divergem: não decidem, logo não empatam.
    [entrada({ occurredAt: mesmo, actorUserId: 'u-1', reason: 'portal' }), entrada({ occurredAt: mesmo, actorUserId: 'u-2', reason: 'planilha' })],
  ];
  for (const [a, b] of casos) {
    for (const ordem of [[a, b], [b, a]]) {
      const p = projectConsentFromLedger(ordem, alvo(), FIM);
      assert.equal(p.ambiguidade, null, 'duplicata equivalente não é empate');
      assert.deepEqual(decideConsentFromLedger(ordem, alvo(), FIM, AGORA), { permitido: true, motivo: null });
    }
  }
});

test('empate no instante MAIS ANTIGO não atrapalha, porque só o último decide', () => {
  const antigo = new Date('2026-12-01T00:00:00.000Z');
  const entradas = [
    entrada({ occurredAt: antigo, expiresAt: DEPOIS }),
    entrada({ occurredAt: antigo, expiresAt: new Date('2026-12-02T00:00:00.000Z') }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-03T00:00:00.000Z') }),
  ];
  assert.equal(projectConsentFromLedger(entradas, alvo(), FIM).ambiguidade, null);
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'revogado');
});

// ------------------------------------- pedidos que entram pela borda (P0.2)
//
// A procedência NÃO vem do corpo, e esta é a correção do achado `r4795332944`:
// aceitá-la no corpo deixava a rota de operador gravar `AUTHOR_PORTAL`, isto é,
// registrar uma ação como se tivesse partido do titular. Ela passa a ser o
// terceiro argumento, decidido pelo fluxo autenticado.

const PROC = 'OPERATOR';
const pedidoBase = { personId: 'p-1', purpose: FIM };
// Concessão exige o instante da MANIFESTAÇÃO do titular (r4795332996 e
// r4795333034): sem ele, repetir o POST viraria reconcessão silenciosa.
const pedidoConcessao = { ...pedidoBase, manifestedAt: ANTES };

test('PEDIDO: procedência no CORPO é recusada, e não ignorada em silêncio', () => {
  // Cliente que manda `source` acredita que ele vale. Descobrir que não vale
  // por erro é melhor que descobrir por auditoria.
  for (const tentada of ['AUTHOR_PORTAL', 'OPERATOR', 'IMPORT', 'WHATSAPP', null]) {
    assert.throws(() => consentGrantRequest({ ...pedidoConcessao, source: tentada }, AGORA, PROC),
      /Procedência não é informada pelo cliente/, 'source=' + String(tentada));
    assert.throws(() => consentRevokeRequest({ ...pedidoBase, source: tentada }, PROC),
      /Procedência não é informada pelo cliente/);
  }
});

test('PEDIDO: procedência do fluxo fora da lista é recusada', () => {
  for (const ruim of ['PORTAL', '', null, undefined, 42]) {
    assert.throws(() => consentGrantRequest(pedidoConcessao, AGORA, ruim), /Procedência do consentimento não admitida/, String(ruim));
    assert.throws(() => consentRevokeRequest(pedidoBase, ruim), /Procedência do consentimento não admitida/);
  }
  for (const boa of COMMUNICATION_CONSENT_SOURCES) {
    assert.equal(consentGrantRequest(pedidoConcessao, AGORA, boa).source, boa);
    assert.equal(consentRevokeRequest(pedidoBase, boa).source, boa);
  }
});

test('PEDIDO: finalidade fora da lista é recusada na borda', () => {
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, purpose: 'QUALQUER' }, AGORA, PROC), /Finalidade/);
  assert.throws(() => consentGrantRequest({ personId: 'p-1', manifestedAt: ANTES }, AGORA, PROC), /Finalidade/);
  assert.throws(() => consentRevokeRequest({ ...pedidoBase, purpose: 'OUTRA' }, PROC), /Finalidade/);
});

test('PEDIDO: corpo que não é objeto e titular ausente são recusados', () => {
  for (const ruim of [null, undefined, 'texto', 42, [], [{ personId: 'p-1' }]]) {
    assert.throws(() => consentGrantRequest(ruim, AGORA, PROC), /Corpo da requisição inválido/, JSON.stringify(ruim) ?? 'undefined');
    assert.throws(() => consentRevokeRequest(ruim, PROC), /Corpo da requisição inválido/);
  }
  for (const vazio of [undefined, null, '', '   ', 42, {}, '\u0000\u0001']) {
    assert.throws(() => consentGrantRequest({ personId: vazio, purpose: FIM, manifestedAt: ANTES }, AGORA, PROC), /Titular é obrigatório/);
  }
  assert.throws(() => consentGrantRequest({ personId: 'p'.repeat(201), purpose: FIM, manifestedAt: ANTES }, AGORA, PROC), /Titular é obrigatório/);
});

test('PEDIDO: validade no passado ou ilegível é recusada; futura é aceita', () => {
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: ANTES }, AGORA, PROC), /posterior à manifestação/,
    'validade igual à manifestação é recusada pelo CHECK do banco antes de ser recusada por estar no passado');
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: AGORA }, AGORA, PROC), /deve ser futura/,
    'a borda pertence ao lado que recusa, como na decisão');
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: 'semana que vem' }, AGORA, PROC), /inválida/);
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: {} }, AGORA, PROC), /inválida/);
  assert.equal(consentGrantRequest({ ...pedidoConcessao, expiresAt: DEPOIS }, AGORA, PROC).expiresAt.getTime(), DEPOIS.getTime());
  assert.equal(consentGrantRequest({ ...pedidoConcessao, expiresAt: DEPOIS.toISOString() }, AGORA, PROC).expiresAt.getTime(), DEPOIS.getTime());
  for (const sem of [undefined, null, '']) {
    assert.equal(consentGrantRequest({ ...pedidoConcessao, expiresAt: sem }, AGORA, PROC).expiresAt, null);
  }
});

test('PEDIDO: motivo é limpo, limitado a 200 e opcional', () => {
  assert.equal(consentGrantRequest({ ...pedidoConcessao, reason: '  planilha de 2026\u0000  ' }, AGORA, PROC).reason, 'planilha de 2026');
  assert.equal(consentGrantRequest({ ...pedidoConcessao, reason: '   ' }, AGORA, PROC).reason, null);
  assert.equal(consentGrantRequest(pedidoConcessao, AGORA, PROC).reason, null);
  assert.equal(consentGrantRequest({ ...pedidoConcessao, reason: 'x'.repeat(200) }, AGORA, PROC).reason.length, 200);
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, reason: 'x'.repeat(201) }, AGORA, PROC), /excede 200/);
  assert.equal(consentRevokeRequest({ ...pedidoBase, reason: 'pedido do titular' }, PROC).reason, 'pedido do titular');
});

test('PEDIDO: o pedido válido não carrega campo que a borda não deva decidir', () => {
  // Quem concede não escolhe `grantedAt`, nem `revokedAt`, nem organização,
  // nem evento, nem procedência: isso vem do escopo autenticado e do relógio
  // do servidor.
  const pedido = consentGrantRequest({
    ...pedidoConcessao, grantedAt: ANTES, revokedAt: null,
    organizationId: 'org-9', eventId: 'ev-9', id: 'forjado',
  }, AGORA, PROC);
  assert.deepEqual(Object.keys(pedido).sort(), ['expiresAt', 'manifestedAt', 'personId', 'purpose', 'reason', 'source']);
  assert.equal(pedido.source, PROC);
});

// ------------- reconstruir tem de devolver a LINHA, não só a decisão (r4795333124)

test('RAZÃO: depois da revogação, a procedência e a validade reconstruídas são as DA CONCESSÃO', () => {
  // Antes, o reconstrutor devolvia a procedência da revogação e `expiresAt`
  // nulo. A decisão batia — `revogado` nos dois casos — e era justamente por
  // isso que o defeito passava: `divergente` comparava decisões, não dados.
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  const t1 = new Date('2026-12-02T00:00:00.000Z');
  const entradas = [
    entrada({ occurredAt: t0, source: 'AUTHOR_PORTAL', expiresAt: DEPOIS }),
    entrada({ kind: 'REVOKED', occurredAt: t1, source: 'OPERATOR' }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.source, 'AUTHOR_PORTAL', 'procedência é atributo do consentimento, não do ato de revogar');
  assert.equal(p.registro.expiresAt.getTime(), DEPOIS.getTime(), 'a validade concedida não desaparece na revogação');
  assert.equal(p.registro.grantedAt.getTime(), t0.getTime());
  assert.equal(p.registro.revokedAt.getTime(), t1.getTime());
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'revogado');
});

test('RAZÃO: revogações repetidas reconstroem a PRIMEIRA, como o serviço preserva', () => {
  const t0 = new Date('2026-12-01T00:00:00.000Z');
  const t1 = new Date('2026-12-02T00:00:00.000Z');
  const t2 = new Date('2026-12-03T00:00:00.000Z');
  const entradas = [
    entrada({ occurredAt: t0 }),
    entrada({ kind: 'REVOKED', occurredAt: t1 }),
    entrada({ kind: 'REVOKED', occurredAt: t2 }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.revokedAt.getTime(), t1.getTime(), 'a primeira revogação é a que vale juridicamente');
  assert.equal(p.registro.grantedAt.getTime(), t0.getTime());
});

test('RAZÃO: a revogação que conta é a posterior à concessão vigente', () => {
  // Revogação ANTIGA, de antes da reconcessão, não pode ser escolhida como
  // `revokedAt` da revogação atual.
  const entradas = [
    entrada({ occurredAt: new Date('2026-12-01T00:00:00.000Z') }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-02T00:00:00.000Z') }),
    entrada({ occurredAt: new Date('2026-12-03T00:00:00.000Z'), source: 'IMPORT', expiresAt: DEPOIS }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-04T00:00:00.000Z') }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.grantedAt.getTime(), new Date('2026-12-03T00:00:00.000Z').getTime());
  assert.equal(p.registro.revokedAt.getTime(), new Date('2026-12-04T00:00:00.000Z').getTime(),
    'a revogação de 02 é anterior à concessão vigente e não conta');
  assert.equal(p.registro.source, 'IMPORT');
  assert.equal(p.registro.expiresAt.getTime(), DEPOIS.getTime());
});

test('RAZÃO: validade podre na concessão sobrevive à revogação como podre, e nega', () => {
  const entradas = [
    entrada({ occurredAt: new Date('2026-12-01T00:00:00.000Z'), expiresAt: 'mês que vem' }),
    entrada({ kind: 'REVOKED', occurredAt: new Date('2026-12-02T00:00:00.000Z') }),
  ];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.expiresAt, 'mês que vem', 'validade podre não vira nula ao reconstruir');
  // Revogação decide antes de expiração na ordem da política.
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'revogado');
});

test('RAZÃO: revogação sem concessão anterior usa a procedência da revogação, por não haver outra', () => {
  const entradas = [entrada({ kind: 'REVOKED', occurredAt: ANTES, source: 'OPERATOR' })];
  const p = projectConsentFromLedger(entradas, alvo(), FIM);
  assert.equal(p.registro.source, 'OPERATOR');
  assert.equal(p.registro.expiresAt, null);
  assert.equal(decideConsentFromLedger(entradas, alvo(), FIM, AGORA).motivo, 'revogado');
});

test('PEDIDO: instante da manifestação é obrigatório e não pode ser futuro', () => {
  for (const sem of [undefined, null, '', 'ontem', {}, 0]) {
    assert.throws(() => consentGrantRequest({ ...pedidoBase, manifestedAt: sem }, AGORA, PROC),
      /manifestação do titular é obrigatório/, 'manifestedAt=' + JSON.stringify(sem));
  }
  assert.throws(() => consentGrantRequest({ ...pedidoBase, manifestedAt: DEPOIS }, AGORA, PROC), /não pode estar no futuro/);
  // O próprio instante atual vale: manifestar e registrar no mesmo momento é o
  // caso comum do portal.
  assert.equal(consentGrantRequest({ ...pedidoBase, manifestedAt: AGORA }, AGORA, PROC).manifestedAt.getTime(), AGORA.getTime());
  assert.equal(consentGrantRequest({ ...pedidoBase, manifestedAt: ANTES.toISOString() }, AGORA, PROC).manifestedAt.getTime(), ANTES.getTime());
  // Revogação NÃO exige manifestedAt: seu instante é forçado pelo servidor, e
  // revogação nunca deve ser recusada por detalhe de borda.
  assert.equal(consentRevokeRequest(pedidoBase, PROC).personId, 'p-1');
});

test('PEDIDO: validade tem de ser posterior à manifestação E futura', () => {
  const entre = new Date('2026-12-02T00:00:00.000Z'); // depois de ANTES, antes de AGORA
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: entre }, AGORA, PROC), /deve ser futura/,
    'posterior à manifestação mas já vencida não é consentimento curto: é registro sem efeito');
  assert.throws(() => consentGrantRequest({ ...pedidoConcessao, expiresAt: ANTES }, AGORA, PROC), /posterior à manifestação/);
  assert.equal(consentGrantRequest({ ...pedidoConcessao, expiresAt: DEPOIS }, AGORA, PROC).expiresAt.getTime(), DEPOIS.getTime());
});
