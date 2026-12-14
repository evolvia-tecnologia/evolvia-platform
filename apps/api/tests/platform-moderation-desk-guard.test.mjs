import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { podeOperar } from '../src/platform-moderation-enforcement.ts';

const src = readFileSync(new URL('../src/event-desk.service.ts', import.meta.url), 'utf8');

// Evita esquecer o guard ao criar/editar uma rota do posto: o catálogo cobre
// os mutadores atuais e precisa ser atualizado quando novos forem adicionados.
const operacoes = [
  'checkInReservation', 'reverseCheckIn', 'badge',
  'deliverMaterial', 'reverseMaterial',
  'markDayPresence', 'reverseDayPresence', 'recordActivityAccess',
  'registrationTarget', 'registrationRecord', 'correctRegistration', 'draw',
];
function metodo(nome) {
  const inicio = src.indexOf(`  async ${nome}(`);
  assert.ok(inicio >= 0, `método ${nome} não encontrado`);
  const proximo = src.indexOf('\n  async ', inicio + 8);
  return src.slice(inicio, proximo < 0 ? src.length : proximo);
}

test('todas as operações mutáveis atuais do balcão verificam moderação antes de prosseguir', () => {
  for (const nome of operacoes) {
    assert.match(metodo(nome).slice(0, 470), /this\.requireBalcaoOperavel\(event\);/,
      `${nome} não verificou moderação da plataforma antes de operar`);
  }
  assert.equal((src.match(/this\.requireBalcaoOperavel\(event\);/g) || []).length,
    operacoes.length, 'atualize o catálogo e revise qualquer novo ponto de consumo');
});

test('a checagem de moderação nega estados desconhecidos sem vazar motivos', () => {
  assert.equal(podeOperar(null, 'acesso_operacional').permitido, true);
  for (const state of ['SUSPENSO', 'REMOVIDO', 'invalido']) {
    assert.equal(podeOperar({ state }, 'acesso_operacional').permitido, false);
  }
  assert.match(src, /private requireBalcaoOperavel\([\s\S]*?podeOperar\(event\.moderacao, 'acesso_operacional'\)/);
  assert.match(src, /throw new NotFoundException\('Evento não encontrado\.'\)/);
});

test('leituras do balcão permanecem disponíveis para investigação e auditoria', () => {
  for (const nome of ['context', 'search', 'report']) {
    assert.doesNotMatch(metodo(nome), /this\.requireBalcaoOperavel\(event\);/,
      `${nome} não pode ser bloqueado pela moderação: preservar evidências`);
  }
  const evento = src.slice(src.indexOf('  private async eventFor('), src.indexOf('  private requireCapability('));
  assert.match(evento, /authorization\.requireRole/);
  assert.match(evento, /platformEventModeration\.findUnique/);
  assert.ok(evento.indexOf('authorization.requireRole') < evento.indexOf('platformEventModeration.findUnique'),
    'a consulta de moderação deve acontecer após autorização do tenant');
});

// Escritas do balcão que entram em $transaction: o guard inicial NÃO basta
// (TOCTOU). Elas precisam revalidar DENTRO da tx com travarEvento — a trava
// FOR UPDATE em Event, compartilhada com aplicarPlano, só neste caminho RC.
const escritasComTx = [
  'checkInReservation', 'reverseCheckIn',
  'deliverMaterial', 'reverseMaterial',
  'markDayPresence', 'reverseDayPresence',
  'recordActivityAccess', 'correctRegistration', 'draw',
];

test('escritas do balcão revalidam moderação DENTRO da transação', () => {
  for (const nome of escritasComTx) {
    const corpo = metodo(nome);
    assert.match(corpo, /\$transaction/, `${nome} perdeu a transação`);
    assert.match(corpo, /await this\.revalidarBalcao\(tx, event\.id\)/,
      `${nome} não revalida moderação dentro da tx — TOCTOU reabre`);
  }
});

test('balcão e check-in pedem travarEvento; waitlist/agenda não', () => {
  assert.match(src, /revalidarModeracao\(tx, eventId, 'acesso_operacional', \{ travarEvento: true \}\)/,
    'revalidarBalcao perdeu a trava compartilhada com aplicarPlano');
  const record = readFileSync(new URL('../src/check-in-record.ts', import.meta.url), 'utf8');
  assert.match(record, /revalidarModeracao\(tx, scope\.eventId, 'acesso_operacional', \{ travarEvento: true \}\)/,
    'check-in-record é o ponto único de presença: precisa da trava sob RC');
  const print = readFileSync(new URL('../src/credential-print-confirmation.service.ts', import.meta.url), 'utf8');
  assert.match(print, /revalidarModeracao\(tx, eventId, 'acesso_operacional', \{ travarEvento: true \}\)/,
    'confirmação de impressão trava inscrição, não Event — precisa travarEvento');
  const waitlist = readFileSync(new URL('../src/activity-waitlist.service.ts', import.meta.url), 'utf8');
  assert.match(waitlist, /revalidarModeracao\(tx, eventId, 'nova_matricula_em_atividade'\)/);
  assert.doesNotMatch(waitlist, /travarEvento:\s*true/,
    'waitlist Serializable não pode FOR UPDATE global em Event');
  const agenda = readFileSync(new URL('../src/participant-agenda.service.ts', import.meta.url), 'utf8');
  assert.match(agenda, /revalidarModeracao\(tx, eventId, 'nova_matricula_em_atividade'\)/);
  assert.doesNotMatch(agenda, /travarEvento:\s*true/,
    'agenda Serializable não pode FOR UPDATE global em Event');
});

test('com travarEvento a trava precede a leitura na revalidação', () => {
  const enforcement = readFileSync(new URL('../src/platform-moderation-enforcement.ts', import.meta.url), 'utf8');
  assert.match(enforcement, /travarEventoParaModeracao/);
  assert.match(enforcement, /FOR UPDATE/);
  const revalidar = enforcement.slice(enforcement.indexOf('export async function revalidarModeracao('));
  assert.ok(
    revalidar.indexOf('if (opcoes.travarEvento)') < revalidar.indexOf('platformEventModeration.findUnique'),
    'a opção de trava tem de ser avaliada antes da leitura',
  );
  assert.ok(
    revalidar.indexOf('travarEventoParaModeracao') < revalidar.indexOf('platformEventModeration.findUnique'),
    'ler moderação antes da trava reabre o TOCTOU com o escritor',
  );
});
