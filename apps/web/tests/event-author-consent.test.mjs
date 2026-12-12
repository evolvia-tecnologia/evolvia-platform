/**
 * Apresentação do consentimento de autores (G6.8).
 *
 * Importa o `.ts` direto porque `test:unit` desta pasta já roda com
 * `--experimental-strip-types`; o módulo é puro e não tem sintaxe que o modo
 * só-remoção recuse. Evita o arranjo de transpilar em memória, que aqui não
 * acrescentaria nada além de superfície para errar.
 *
 * O que estes casos protegem: a tela não decide autorização — ela exibe o que a
 * API respondeu. Então o que pode dar errado aqui é esconder quem não
 * autorizou, mandar campo que o servidor recusa, ou mostrar "Invalid Date".
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MOTIVOS_DE_RECUSA,
  combinarAutores,
  corpoDaConcessao,
  corpoDaRevogacao,
  dataLegivel,
  instanteDoFormulario,
  rotuloDaProcedencia,
  rotuloDoMotivo,
} from '../lib/event-author-consent.ts';

test('todo motivo da política tem rótulo, e motivo novo não quebra a tela', () => {
  // Se a API ganhar um motivo e a tela não, o operador precisa ver o código em
  // vez de um rótulo vazio ou de um travessão que parece "sem problema".
  const daPolitica = [
    'sem_registro', 'outro_titular', 'outra_organizacao', 'outro_evento', 'outra_finalidade',
    'sem_instante_de_concessao', 'concessao_no_futuro', 'revogado', 'expirado',
    'email_ausente_ou_invalido', 'autoria_fora_do_escopo', 'registros_conflitantes',
    'endereco_compartilhado_bloqueado', 'procedencia_desconhecida',
  ];
  for (const motivo of daPolitica) {
    assert.equal(typeof MOTIVOS_DE_RECUSA[motivo], 'string', motivo);
    assert.ok(MOTIVOS_DE_RECUSA[motivo].length > 3, motivo);
  }
  assert.equal(Object.keys(MOTIVOS_DE_RECUSA).length, daPolitica.length, 'rótulo sobrando é rótulo morto');
  assert.equal(rotuloDoMotivo(null), 'Autorizado');
  assert.equal(rotuloDoMotivo(undefined), 'Autorizado');
  assert.equal(rotuloDoMotivo('motivo_que_ainda_nao_existe'), 'Recusado (motivo_que_ainda_nao_existe)');
});

test('procedência desconhecida aparece como não declarada, e não como vazio', () => {
  assert.equal(rotuloDaProcedencia('AUTHOR_PORTAL'), 'Portal do autor');
  assert.equal(rotuloDaProcedencia('OPERATOR'), 'Registrado por operador');
  assert.equal(rotuloDaProcedencia('IMPORT'), 'Importação');
  assert.equal(rotuloDaProcedencia(null), 'Não declarada');
  assert.equal(rotuloDaProcedencia(''), 'Não declarada');
  assert.equal(rotuloDaProcedencia('CARTA'), 'CARTA');
});

test('AUTOR SEM REGISTRO APARECE: a tela existe para mostrar quem NÃO autorizou', () => {
  const linhas = combinarAutores(
    [{ personId: 'p1', name: 'Ana' }, { personId: 'p2', name: 'Bruno' }],
    [{ personId: 'p1', name: 'Ana', source: 'OPERATOR', grantedAt: '2026-11-01T00:00:00.000Z', revokedAt: null, expiresAt: null, permitido: true, motivo: null }],
  );
  assert.equal(linhas.length, 2);
  const bruno = linhas.find(linha => linha.personId === 'p2');
  assert.equal(bruno.permitido, false);
  assert.equal(bruno.motivo, 'sem_registro');
  assert.equal(bruno.rotulo, 'Nunca registrou consentimento');
  assert.equal(bruno.temRegistro, false);
  assert.equal(bruno.procedencia, 'Não declarada');
});

test('registro de quem não está mais entre os autores continua visível, para poder revogar', () => {
  const linhas = combinarAutores(
    [{ personId: 'p1', name: 'Ana' }],
    [{ personId: 'p9', name: 'Antigo Autor', source: 'IMPORT', grantedAt: '2026-10-01T00:00:00.000Z', revokedAt: null, expiresAt: null, permitido: true, motivo: null }],
  );
  assert.deepEqual(linhas.map(linha => linha.personId).sort(), ['p1', 'p9']);
  const antigo = linhas.find(linha => linha.personId === 'p9');
  assert.equal(antigo.nome, 'Antigo Autor');
  assert.equal(antigo.temRegistro, true);
  assert.equal(antigo.permitido, true);
});

test('ordem é estável por nome e identificador, e nome ausente não vira vazio', () => {
  const linhas = combinarAutores(
    [{ personId: 'b', name: 'Ana' }, { personId: 'a', name: 'Ana' }, { personId: 'c', name: '   ' }],
    [],
  );
  assert.deepEqual(linhas.map(linha => linha.personId), ['a', 'b', 'c']);
  assert.equal(linhas[2].nome, 'Sem nome registrado');
  // Mesma entrada, duas chamadas: mesma ordem.
  const outra = combinarAutores(
    [{ personId: 'c', name: '   ' }, { personId: 'b', name: 'Ana' }, { personId: 'a', name: 'Ana' }],
    [],
  );
  assert.deepEqual(outra.map(linha => linha.personId), linhas.map(linha => linha.personId));
});

test('instante do formulário: vazio e inválido recusam, local vira ISO', () => {
  for (const vazio of ['', '   ', null, undefined, 'semana que vem']) {
    assert.equal(instanteDoFormulario(vazio), null, JSON.stringify(vazio));
  }
  const iso = instanteDoFormulario('2026-11-01T10:30');
  assert.equal(iso, new Date('2026-11-01T10:30').toISOString(), 'datetime-local é lido no fuso de quem está na tela');
  assert.match(iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('CORPO DA CONCESSÃO não carrega procedência nem grantedAt (r4795332944)', () => {
  const corpo = corpoDaConcessao({
    personId: ' p1 ', purpose: 'EVENT_BULK_AUTHORS', manifestedAt: '2026-11-01T10:00', reason: '  formulário em papel  ',
  });
  assert.deepEqual(Object.keys(corpo).sort(), ['manifestedAt', 'personId', 'purpose', 'reason']);
  assert.equal(corpo.personId, 'p1');
  assert.equal(corpo.reason, 'formulário em papel');
  // Procedência vem do fluxo autenticado no servidor; mandá-la daqui é recusado.
  assert.equal('source' in corpo, false);
  assert.equal('grantedAt' in corpo, false);
  const semOpcionais = corpoDaConcessao({ personId: 'p1', purpose: 'X', manifestedAt: '2026-11-01T10:00', reason: '   ' });
  assert.deepEqual(Object.keys(semOpcionais).sort(), ['manifestedAt', 'personId', 'purpose']);
  const comValidade = corpoDaConcessao({ personId: 'p1', purpose: 'X', manifestedAt: '2026-11-01T10:00', expiresAt: '2027-01-01T10:00' });
  assert.equal(comValidade.expiresAt, new Date('2027-01-01T10:00').toISOString());
});

test('CORPO recusa antes de chamar a API quando falta titular ou manifestação', () => {
  assert.throws(() => corpoDaConcessao({ personId: '  ', purpose: 'X', manifestedAt: '2026-11-01T10:00' }), /Escolha o titular/);
  assert.throws(() => corpoDaConcessao({ personId: 'p1', purpose: 'X', manifestedAt: '' }), /quando o titular manifestou/);
  assert.throws(() => corpoDaConcessao({ personId: 'p1', purpose: 'X', manifestedAt: 'ontem' }), /quando o titular manifestou/);
  assert.throws(() => corpoDaRevogacao({ personId: '', purpose: 'X' }), /Escolha o titular/);
  assert.deepEqual(corpoDaRevogacao({ personId: 'p1', purpose: 'X', reason: ' pediu ' }), { personId: 'p1', purpose: 'X', reason: 'pediu' });
  assert.equal('source' in corpoDaRevogacao({ personId: 'p1', purpose: 'X' }), false);
});

test('data ilegível nunca aparece como Invalid Date', () => {
  assert.equal(dataLegivel(null), '—');
  assert.equal(dataLegivel(undefined), '—');
  assert.equal(dataLegivel(''), '—');
  assert.equal(dataLegivel('lixo'), '—');
  assert.equal(dataLegivel('2026-11-01T00:00:00.000Z').includes('Invalid'), false);
});
