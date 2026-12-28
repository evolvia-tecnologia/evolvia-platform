import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const compose = readFileSync(new URL('../../../docker-compose.yml', import.meta.url), 'utf8');
const deploy = readFileSync(new URL('../../../deploy.sh', import.meta.url), 'utf8');

test('a imagem web recebe a origem pública no build, não só em tempo de execução', () => {
  assert.match(dockerfile, /ARG EVOLVIA_PUBLIC_BASE_URL=/u);
  assert.match(dockerfile, /ENV EVOLVIA_PUBLIC_BASE_URL=\$EVOLVIA_PUBLIC_BASE_URL/u);
  assert.match(dockerfile, /ARG EVOLVIA_PUBLIC_INDEXING=/u);
  assert.match(dockerfile, /ENV EVOLVIA_PUBLIC_INDEXING=\$EVOLVIA_PUBLIC_INDEXING/u);
  assert.match(compose, /EVOLVIA_PUBLIC_BASE_URL: \$\{EVOLVIA_PUBLIC_BASE_URL:-http:\/\/localhost:3000\}/u);
  assert.match(compose, /args:\n(?:.*\n)*?\s+EVOLVIA_PUBLIC_BASE_URL:/u);
});

test('o deploy recusa homologação cujo canonical ainda aponta para localhost', () => {
  assert.match(deploy, /ensure_env_var "EVOLVIA_PUBLIC_BASE_URL" "https:\/\/\$\{HOMOLOGATION_DOMAIN\}"/u);
  assert.match(deploy, /rel=\\"canonical\\" href=\\"\$\{PUBLIC_ORIGIN\}/u);
  assert.match(deploy, /localhost:3000/u);
});
