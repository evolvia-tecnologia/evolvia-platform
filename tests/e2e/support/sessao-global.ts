import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Diretorio privado da sessao compartilhada por esta execucao.
 *
 * O Playwright troca de worker depois de uma falha, entao a sessao nao pode
 * ficar so na memoria do worker. mkdtemp cria o diretorio com acesso restrito
 * ao usuario atual, fora dos artefatos da suite, e o teardown o remove.
 */
export default function prepararSessaoGlobal(): () => void {
  const diretorio = mkdtempSync(join(tmpdir(), 'evolvia-e2e-sessao-'));
  process.env.EVOLVIA_E2E_SESSAO_DIR = diretorio;
  return () => {
    rmSync(diretorio, { recursive: true, force: true });
  };
}
