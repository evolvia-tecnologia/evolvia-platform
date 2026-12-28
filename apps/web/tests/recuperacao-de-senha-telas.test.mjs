import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const login = readFileSync(new URL('../app/login/page.tsx', import.meta.url), 'utf8');
const pedido = readFileSync(new URL('../app/recuperar-senha/page.tsx', import.meta.url), 'utf8');
const redefinicao = readFileSync(new URL('../app/redefinir-senha/page.tsx', import.meta.url), 'utf8');
const protecao = readFileSync(new URL('../lib/public-auth-error.ts', import.meta.url), 'utf8');

// A-04 da auditoria de 17/12/2026: nao havia caminho nenhum para quem esquece a
// senha. O fluxo de dentro ja existia inteiro em apps/api/src/auth/ e foi
// ligado na PR anterior; faltavam as telas.

test('o login ainda NAO anuncia a recuperacao, e isso e proposital', () => {
  // auth-form-accessibility.test.mjs garante ausencia de CTA de recuperacao no
  // login "enquanto o fluxo seguro permanece inerte". A garantia esta certa: o
  // relay ainda nao aceita o kind password-recovery, entao anunciar o caminho
  // levaria o participante a uma tela que nao entrega e-mail nenhum. As paginas
  // abaixo existem para o link que chega por e-mail; o CTA entra quando o fluxo
  // funcionar de ponta a ponta em homologacao.
  assert.doesNotMatch(login, /href=["']\/(?:recuperar|recuperacao|esqueci)/iu);
});

test('a protecao de mensagem de erro e compartilhada, nao copiada', () => {
  // Mensagem de erro de autenticacao vai para a tela de quem esta sem acesso a
  // conta: tres copias da mesma guarda viram tres chances de divergir.
  assert.match(protecao, /export function toPublicAuthError/u);
  // O login mantem a copia local dele por enquanto: unificar exige mexer em
  // auth-form-accessibility.test.mjs, que afere a guarda dentro do arquivo do
  // login. Fica para PR propria, com justificativa.
  for (const [nome, arquivo] of [['pedido', pedido], ['redefinicao', redefinicao]]) {
    assert.match(arquivo, /from '\.\.\/\.\.\/lib\/public-auth-error'/u, `${nome} deveria importar a guarda`);
    assert.doesNotMatch(arquivo, /function toPublicAuthError/u, `${nome} nao deveria redefinir a guarda`);
  }
});

test('o pedido fala com a rota certa e nao inventa confirmacao', () => {
  assert.match(pedido, /'\/auth\/password-recovery'/u);
  assert.match(pedido, /method: 'POST'/u);
  // A resposta do servidor e uniforme de proposito: exista ou nao a conta, o
  // texto e o mesmo. A tela mostra o que o servidor disse em vez de afirmar
  // por conta propria que o e-mail foi enviado.
  assert.match(pedido, /setAviso\(resposta\.message\)/u);
});

test('a redefinicao le o token da URL e recusa link incompleto', () => {
  assert.match(redefinicao, /useSearchParams\(\)\.get\('token'\)/u);
  assert.match(redefinicao, /'\/auth\/password-reset'/u);
  assert.match(redefinicao, /if \(!token\)/u);
  // useSearchParams exige fronteira de Suspense em build estatico do Next.
  assert.match(redefinicao, /<Suspense/u);
});

test('a senha nova nunca viaja na URL', () => {
  // O token vem por query string porque e assim que link de e-mail funciona;
  // a senha, nao: ela vai no corpo do POST.
  assert.match(redefinicao, /body: JSON\.stringify\(\{ token, newPassword: senha \}\)/u);
  assert.doesNotMatch(redefinicao, /searchParams\.set\(\s*'(senha|password|newPassword)'/u);
  assert.doesNotMatch(redefinicao, /router\.push\([^)]*senha=\$\{/u);
});

test('as duas telas confirmam que o link vale uma vez so', () => {
  // E a propriedade que o participante precisa entender: pedir outro link
  // invalida o anterior, e o usado nao volta a funcionar.
  assert.match(pedido, /uma vez/u);
  assert.match(redefinicao, /uma vez/u);
});

test('a confirmação precisa estar preenchida e coincidir com a senha', () => {
  const bloco = redefinicao.match(/const erroDaConfirmacao = \(\(\) => \{([\s\S]*?)\}\)\(\);/u);
  assert.ok(bloco);
  const validar = new Function('senha', 'confirmacao', bloco[1]);
  assert.notEqual(validar('NovaSenha123!', ''), '');
  assert.notEqual(validar('NovaSenha123!', 'OutraSenha123!'), '');
  assert.equal(validar('NovaSenha123!', 'NovaSenha123!'), '');
  assert.match(redefinicao, /if \(erroDaSenha \|\| erroDaConfirmacao\) return;/u);
});
