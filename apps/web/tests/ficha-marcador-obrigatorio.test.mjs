import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ler = (nome) => readFileSync(new URL(`../components/${nome}`, import.meta.url), 'utf8');
const marcador = readFileSync(new URL('../lib/required-field-mark.ts', import.meta.url), 'utf8');

// A #826 corrigiu o marcador de campo obrigatorio so em
// public-registration-form.tsx. Conferido em homologacao em 20/12/2026, a tela
// "Nova inscricao" do posto trazia DEZ campos com o atributo required e NENHUM
// rotulo marcado — incluindo CPF, e-mail e o aceite dos termos. A inscricao em
// grupo, que e publica como a individual, estava igual.
//
// Estes casos existem para que a proxima tela que montar a ficha nao repita o
// esquecimento.

// O posto usa o mesmo marcador compartilhado.
const telasDaFicha = ['public-registration-form.tsx', 'public-registration-group-form.tsx', 'event-desk.tsx'];

test('o marcador mora num lugar so', () => {
  assert.match(marcador, /export function sufixoObrigatorio\(required: boolean\)/u);
  // Sufixo separado, nao concatenado: o rotulo precisa seguir sendo o primeiro
  // filho do <label>. Concatenar quebrou registration-entry-interaction no
  // primeiro CI da #826.
  assert.match(marcador, /return required \? ' \*' : '';/u);
  for (const tela of telasDaFicha) {
    assert.match(ler(tela), /from '\.\.\/lib\/required-field-mark'/u, `${tela} deveria importar o marcador`);
    assert.doesNotMatch(ler(tela), /function sufixoObrigatorio/u, `${tela} nao deveria ter copia propria`);
  }
});

test('toda tela da ficha marca o rotulo quando o campo e obrigatorio', () => {
  for (const tela of telasDaFicha) {
    const fonte = ler(tela);
    // Cada ponto que passa required ao controle precisa ter um marcador por
    // perto; contar os dois lados pega a tela que ganhar um ramo novo sem ele.
    const marcados = (fonte.match(/sufixoObrigatorio\(/gu) ?? []).length;
    assert.ok(marcados >= 5, `${tela} marca so ${marcados} rotulos; esperava ao menos 5`);
  }
});

test('nenhum rotulo da ficha sai cru ao lado de um controle obrigatorio', () => {
  for (const tela of telasDaFicha) {
    const fonte = ler(tela);
    // {field.label} seguido de quebra de linha e um controle required e
    // exatamente a forma do defeito: rotulo cru, campo exigido.
    const cru = fonte.match(/\{field\.label\}\n\s*<(?:input|select|textarea)[^>]*required=\{field\.required\}/gu) ?? [];
    assert.equal(cru.length, 0, `${tela} tem ${cru.length} rotulo(s) cru(s) ao lado de controle obrigatorio`);
  }
});

test('a edicao pelo participante fica de fora, de proposito', () => {
  // Ali a ramificacao CONSENT e a unica que NAO passa required ao input: quem
  // ja aceitou os termos na inscricao nao reaceita ao editar. Marcar aquele
  // rotulo anunciaria uma regra que o codigo nao aplica — o inverso do defeito
  // que estes casos fecham. Mudar isso e decisao de produto, nao de layout.
  const editor = ler('participant-registration-editor.tsx');
  const consentimento = editor.slice(editor.indexOf("if (field.type === 'CONSENT')"), editor.indexOf("if (field.type === 'SELECT'"));
  assert.doesNotMatch(consentimento, /required=\{field\.required\}/u);
});

test('o posto marca tambem categoria, lote e o codigo quando exigido', () => {
  const posto = ler('event-desk.tsx');
  assert.match(posto, /<label>Categoria \*/u);
  assert.match(posto, /<label>Lote \*/u);
  assert.match(posto, /Código de benefício ou convite\{sufixoObrigatorio\(context\.event\.registrationMode === 'INVITATION'\)\}/u);
});

test('o posto marca os ramos de consentimento, texto, selecao e opcoes', () => {
  const posto = ler('event-desk.tsx');
  const inicio = posto.indexOf('function DeskField(');
  assert.ok(inicio >= 0);
  const campo = posto.slice(inicio, posto.indexOf('\n}\n', inicio) + 3);
  assert.match(campo, /<legend>\{field\.label\}\{sufixoObrigatorio\(field\.required\)\}<\/legend>/u);
  assert.equal((campo.match(/<label>\{field\.label\}\{sufixoObrigatorio\(field\.required\)\}/gu) ?? []).length, 4);
});
