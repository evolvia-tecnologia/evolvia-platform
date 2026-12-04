import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { montarSql as provisionar } from './provisionar-proprietario-master.policy.mjs';
import { montarSql as abrirJanela } from './recuperar-acesso-master.policy.mjs';

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.COMPOSE_PROJECT_NAME, 'masterbucketsci');
assert.equal(process.env.EVOLVIA_CI_MODE, '1');
assert.equal(process.env.EVOLVIA_AMBIENTE, 'ci');
assert.equal(process.env.POSTGRES_DB, 'teste');
assert.equal(process.env.POSTGRES_USER, 'teste');

function sql(statement) {
  const result = spawnSync('docker', ['compose', 'exec', '-T', 'postgres',
    'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'teste', '-d', 'teste'],
  { input: statement, encoding: 'utf8' });
  assert.equal(result.status, 0, 'Operação exclusiva do PostgreSQL descartável');
  return result.stdout.trim();
}

async function post(path, body, { address, token } = {}) {
  const data = Buffer.from(JSON.stringify(body));
  const headers = { 'Content-Type': 'application/json', 'Content-Length': data.length };
  if (token) headers.Authorization = 'Bearer ' + token;
  const { status, payload } = await new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: 19080, path, method: 'POST', localAddress: address, headers }, (res) => {
      let response = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { response += part; });
      res.on('end', () => resolve({ status: res.statusCode, payload: response }));
      res.on('error', reject);
    });
    req.setTimeout(10000, () => req.destroy(new Error('Tempo excedido no runner')));
    req.on('error', reject);
    req.end(data);
  });
  assert.equal(status, 201, path);
  return JSON.parse(payload);
}

const count = 'SELECT count(*) FROM "PasswordRecoveryRateLimitBucket"';
assert.equal(sql(count), '0', 'O teste exige banco descartável sem buckets anteriores');

const identidade = randomUUID();
const email = 'master-' + identidade + '@evolvia-ci.local';
const conta = await post('/auth/register', {
  email, name: 'Proprietário CI', password: randomBytes(24).toString('hex') + 'Aa!',
});
const verificacao = createHmac('sha256', process.env.JWT_SECRET)
  .update('email-verification:' + conta.user.id).digest('hex');
await post('/auth/email-verification/confirm', { token: verificacao });
const nota = 'Ensaio descartável de origens legítimas';
sql(provisionar({ email, identidadeId: identidade, nota, correlacao: randomUUID() }));
const segredo = randomBytes(32).toString('base64url');
sql(abrirJanela({ finalidade: 'BOOTSTRAP', email, identidade, nota, correlacao: randomUUID(), minutos: 5, segredo }));
assert.equal(sql(count), '0', 'As fixtures não devem consumir o limitador do fluxo em prova');

const seconds = Number(sql('SELECT extract(epoch FROM clock_timestamp())::bigint % 900'));
if (seconds >= 875) await sleep((901 - seconds) * 1000);
const path = '/platform/master/enrollment/challenge';
const body = { finalidade: 'BOOTSTRAP', segredo };
for (const address of ['127.0.0.2', '127.0.0.3']) {
  const result = await post(path, body, { address, token: conta.token });
  assert.equal(typeof result.challenge, 'string');
}
const actual = JSON.parse(sql(`
  SELECT json_build_object(
    'origins', count(*) FILTER (WHERE dimension = 'ORIGIN'),
    'originHits', array_agg("requestCount" ORDER BY "requestCount") FILTER (WHERE dimension = 'ORIGIN'),
    'identities', count(*) FILTER (WHERE dimension = 'IDENTITY'),
    'identityHits', array_agg("requestCount" ORDER BY "requestCount") FILTER (WHERE dimension = 'IDENTITY'),
    'windows', count(DISTINCT "windowStartedAt")
  ) FROM "PasswordRecoveryRateLimitBucket";
`));
assert.deepEqual(actual, { origins: 1, originHits: [2], identities: 1, identityHits: [2], windows: 1 });
console.log('MASTER_BUCKETS_NO_TRUST origins=1 hits=2 identities=1 hits=2 windows=1');
