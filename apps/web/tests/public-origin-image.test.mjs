import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const dockerfile = read('../Dockerfile');
const apiDockerfile = read('../../api/Dockerfile');
const compose = read('../../../docker-compose.yml');
const workflow = read('../../../.github/workflows/validacao-v02.yml');
const entrypoint = fileURLToPath(new URL('../public-origin-entrypoint.sh', import.meta.url));
const HOMOLOGACAO = 'https://homologacao.evolviatecnologia.com';

function resolve(project, base) {
  const env = { PATH: process.env.PATH };
  if (project !== undefined) env.EVOLVIA_COMPOSE_PROJECT = project;
  if (base !== undefined) env.EVOLVIA_PUBLIC_BASE_URL = base;
  return execFileSync('sh', [entrypoint, 'sh', '-c', 'printf %s "${EVOLVIA_PUBLIC_BASE_URL:-}"'], { env, encoding: 'utf8' });
}

test('o projeto de homologação recebe a origem pública quando o padrão local chega', () => {
  for (const base of [undefined, '', 'http://localhost:3000', 'http://localhost:3000/']) {
    assert.equal(resolve('evolvia-staging', base), HOMOLOGACAO);
  }
});

test('origem configurada e demais projetos permanecem como estão', () => {
  assert.equal(resolve('evolvia-staging', 'https://eventos.example.test'), 'https://eventos.example.test');
  assert.equal(resolve('evolvia-ci-1', 'http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.equal(resolve('evolvia-platform', 'http://localhost:3000'), 'http://localhost:3000');
  assert.equal(resolve(undefined, undefined), '');
});

test('a imagem web recebe a origem pública no build e na execução', () => {
  for (const name of ['EVOLVIA_PUBLIC_BASE_URL', 'EVOLVIA_PUBLIC_INDEXING', 'EVOLVIA_COMPOSE_PROJECT']) {
    assert.match(dockerfile, new RegExp(`^ARG ${name}=`, 'mu'));
    assert.ok(dockerfile.includes(`ENV ${name}=$${name}`), name);
    assert.ok(compose.includes(`        ${name}: \${`), name);
  }
  assert.ok(dockerfile.includes('RUN sh ./public-origin-entrypoint.sh npm run build'));
  assert.ok(dockerfile.includes('ENTRYPOINT ["sh", "/app/public-origin-entrypoint.sh"]'));
  assert.equal(compose.match(/^ {6}EVOLVIA_COMPOSE_PROJECT: \$\{COMPOSE_PROJECT_NAME:-\}$/gmu)?.length, 2);
});

test('API e Web resolvem a origem pública da mesma forma', () => {
  assert.equal(read('../../api/public-origin-entrypoint.sh'), read('../public-origin-entrypoint.sh'));
  assert.ok(apiDockerfile.includes('COPY public-origin-entrypoint.sh ./public-origin-entrypoint.sh'));
  assert.ok(apiDockerfile.includes('ENTRYPOINT ["sh", "/app/public-origin-entrypoint.sh"]'));
});

test('a publicação de homologação confere a origem pública servida', () => {
  assert.ok(workflow.includes('Origem pública comprovada em ${caminho}.'));
  assert.ok(workflow.includes('Origem pública divergente'));
});

test('termos e comprovantes da inscrição ficam em volumes persistentes', () => {
  assert.ok(compose.includes('EVOLVIA_TERMS_ROOT: /app/data/registration-terms'));
  assert.ok(compose.includes('- evolvia_registration_terms_data:/app/data/registration-terms'));
  assert.ok(compose.includes('EVOLVIA_CATEGORY_PROOF_ROOT: /app/data/registration-category-proofs'));
  assert.ok(compose.includes('- evolvia_registration_proofs_data:/app/data/registration-category-proofs'));
  assert.match(compose, /^  evolvia_registration_terms_data:$/mu);
  assert.match(compose, /^  evolvia_registration_proofs_data:$/mu);
});

test('a conferência do CI consulta o catálogo depois do fluxo funcional', () => {
  const fluxo = workflow.indexOf('- name: Executar o fluxo funcional');
  const conferencia = workflow.indexOf('- name: Conferir origem pública e volumes da inscrição');
  assert.ok(fluxo > 0 && conferencia > fluxo);
});
