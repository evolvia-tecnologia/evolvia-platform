import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Consentimento e seguranca do PDF de termos — CL-05.
 *
 *     EVOLVIA_E2E_MODO=inventario npx playwright test --grep @consentimento
 *
 * Limitacao declarada, e importante: registration-terms-document.policy.ts
 * importa BadRequestException de @nestjs/common, que nao resolve de dentro de
 * tests/e2e. Entao este spec NAO chama validateRegistrationTermsPdf; ele le o
 * arquivo-fonte, extrai as constantes e os padroes de verdade e os exercita.
 *
 * Isso basta para o que a CL-05 pede verificar — limite de nome, tamanho,
 * assinatura e recursos bloqueados sao exatamente constantes e expressoes — e
 * nao basta para autorizacao, tenant e persistencia de aceite, que dependem de
 * banco e de requisicao. Aqueles continuam marcados como pendentes de ambiente.
 *
 * A diferenca entre "exercito o padrao real extraido do fonte" e "exercito a
 * funcao" esta registrada de proposito: a primeira nao cobre a ordem das
 * checagens dentro da funcao nem os caminhos de erro do wrapper.
 */

const FONTE = fileURLToPath(new URL('../../../apps/api/src/registration-terms-document.policy.ts', import.meta.url));

async function fonte(): Promise<string> {
  return readFile(FONTE, 'utf8');
}

/** Extrai um literal de expressao regular pelo nome da constante. */
function extrairRegex(texto: string, nome: string): RegExp {
  const m = new RegExp(`const\\s+${nome}\\s*=\\s*/((?:[^/\\\\\\n]|\\\\.)+)/([a-z]*)`, 'u').exec(texto);
  if (!m) throw new Error(`Nao achei a constante ${nome} em ${FONTE}`);
  return new RegExp(m[1], m[2]);
}

/**
 * Carrega registrationTermsFileName do fonte e a executa de verdade. A funcao
 * so depende de `invalid`, trocado aqui por um lancamento simples; se a
 * assinatura mudar, falha explicitamente em vez de medir uma copia da regra.
 */
function carregarNomeArquivo(texto: string): (valor: string) => string {
  const assinatura = 'export function registrationTermsFileName(value: string): string {';
  const inicio = texto.indexOf(assinatura);
  const fim = inicio < 0 ? -1 : texto.indexOf('\n}\n', inicio);
  if (inicio < 0 || fim < 0) throw new Error('Nao achei registrationTermsFileName com a assinatura esperada.');
  const corpo = texto.slice(inicio + assinatura.length, fim);
  const recusar = (mensagem: string) => { throw new Error(mensagem); };
  return new Function('invalid', `return function registrationTermsFileName(value) {${corpo}\n};`)(recusar);
}

test.describe('Consentimento: PDF de termos @consentimento @gate-consentimento', () => {
  test('o fonte da politica esta no lugar esperado', async () => {
    // Ancora: sem ela, tudo abaixo mede o vazio.
    const texto = await fonte();
    expect(texto, 'arquivo vazio ou caminho errado').toContain('validateRegistrationTermsPdf');
    expect(texto).toContain('registrationTermsFileName');
    expect(texto).toContain('checksumSha256');
  });

  test('o aceite guarda hash SHA-256 do arquivo', async () => {
    const texto = await fonte();
    // Versao e hash sao o que torna o aceite auditavel: sem hash, nao da para
    // provar DEPOIS qual documento a pessoa aceitou.
    expect(texto).toMatch(/createHash\(\s*'sha256'\s*\)/u);
    expect(texto).toMatch(/checksumSha256:\s*createHash/u);
  });

  test('tamanho maximo e 5 MB, e o limite vale tambem apos descompressao', async () => {
    const texto = await fonte();
    const m = /const\s+MAX_BYTES\s*=\s*(\d+)\s*\*\s*(\d+)\s*\*\s*(\d+)/u.exec(texto);
    expect(m, 'MAX_BYTES precisa existir').not.toBeNull();
    const bytes = Number(m![1]) * Number(m![2]) * Number(m![3]);
    expect(bytes).toBe(5 * 1024 * 1024);
    // Bomba de descompressao: o orcamento precisa ser decrementado a cada filtro.
    expect(texto, 'o limite precisa valer para o conteudo descomprimido')
      .toMatch(/budget\.remaining\s*-=\s*body\.length/u);
    expect(texto).toMatch(/maxOutputLength:\s*budget\.remaining/u);
  });

  test('assinatura do arquivo e verificada, nao a extensao', async () => {
    const texto = await fonte();
    // %PDF- nos primeiros 5 bytes: extensao nao decide nada.
    expect(texto).toMatch(/subarray\(0,\s*5\)\.toString\('latin1'\)\s*!==\s*'%PDF-'/u);
    // HTML disfarcado de PDF e recusado explicitamente.
    expect(texto).toMatch(/<!doctype\|<html\|<script/iu);
  });

  test('recursos ativos de PDF sao bloqueados', async () => {
    const bloqueados = extrairRegex(await fonte(), 'BLOCKED_PDF_FEATURES');
    // Cada um destes e um vetor real de execucao ou de exfiltracao.
    for (const recurso of [
      '/JavaScript', '/JS', '/Launch', '/SubmitForm', '/ImportData',
      '/EmbeddedFile', '/RichMedia', '/OpenAction', '/XFA', '/GoToR', '/Rendition',
    ]) {
      expect(bloqueados.test(`1 0 obj << ${recurso} 2 0 R >>`), `${recurso} precisa ser bloqueado`).toBe(true);
    }
    // Um PDF simples e passivo nao casa.
    expect(bloqueados.test('1 0 obj << /Type /Page /Contents 4 0 R >>')).toBe(false);
  });

  test('PDF com senha e recusado', async () => {
    const texto = await fonte();
    expect(texto).toMatch(/\/\\\/Encrypt\\b\/u\.test\(ascii\)/u);
  });

  test('o nome do arquivo recusa travessia de caminho e extensao errada', async () => {
    const nomeArquivo = carregarNomeArquivo(await fonte());
    const aceita = (valor: string) => {
      try { nomeArquivo(valor); return true; } catch { return false; }
    };
    // Travessia: so o ultimo segmento sobrevive, e ele precisa casar.
    expect(aceita('../../etc/passwd'), 'travessia nao pode passar').toBe(false);
    expect(nomeArquivo('C:\\Windows\\System32\\termos.pdf'), 'o basename valido passa').toBe('termos.pdf');
    expect(aceita('termos.pdf.exe')).toBe(false);
    expect(aceita('termos.html')).toBe(false);
    expect(aceita('.pdf'), 'precisa comecar com letra ou numero').toBe(false);
    expect(aceita('termos de inscricao (2026).pdf')).toBe(true);
    // Caractere perigoso e removido antes do teste, nao aceito.
    expect(nomeArquivo('term<script>os.pdf')).toBe('termscriptos.pdf');
  });

  // ---- limite de fileName: decidido na #646 ------------------------------

  test('nome longo e aceito e encurtado para no maximo 75 caracteres', async () => {
    const nomeArquivo = carregarNomeArquivo(await fonte());
    for (const total of [75, 120, 200]) {
      const original = `a${'b'.repeat(total - 5)}.pdf`;
      const salvo = nomeArquivo(original);
      expect(salvo.length, `${total} caracteres viram no maximo 75`).toBeLessThanOrEqual(75);
      expect(salvo).toMatch(/^ab+\.pdf$/u);
    }
    // O encurtamento nao pode deixar espaco antes da extensao.
    expect(nomeArquivo(`a${'b'.repeat(69)} ${'c'.repeat(40)}.pdf`)).toBe(`a${'b'.repeat(69)}.pdf`);
  });
});
