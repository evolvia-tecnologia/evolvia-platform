/**
 * Ensaio automatizado de atribuicao de origem do proxy Master (#757).
 *
 * O QUE ELE FECHA
 * ---------------
 * O ensaio Docker descartavel do Work (run 47138803330) aprovou topologia,
 * socket privado, rede interna, readiness, recriacao e rollback, e deixou
 * explicitamente de fora tres coisas: "a atribuicao do cliente pelo proxy do
 * host, o limite por clientes distintos e a jornada Master autenticada".
 * Este script fecha as duas primeiras, sem intervencao manual.
 *
 * COMO, SEM BORDA DE HOST
 * -----------------------
 * A borda do host sobrescreve `X-Forwarded-For` com `$remote_addr`. Num
 * descartavel sem a borda, quem faz esse papel e o proprio ensaio: ele envia
 * `X-Forwarded-For` AO SOCKET DO SIDECAR, que e exatamente o que a borda
 * enviaria. E manda os mesmos cabecalhos pela PORTA PUBLICADA, onde o peer NAO
 * e confiavel — e ali o `X-Forwarded-For` tem de ser ignorado.
 *
 * Esse par e o ponto: a mesma requisicao, pelo caminho confiavel, distingue
 * dois clientes; pelo caminho nao confiavel, colapsa num. Se colapsar nos dois,
 * a confianca nao pegou. Se distinguir nos dois, a API aceita cabecalho de quem
 * nao devia — e essa e a falsificacao que a politica existe para impedir.
 *
 * O QUE SE LE, E O QUE NAO SE PUBLICA
 * -----------------------------------
 * `masterRateLimitOrigin` usa so o IP resolvido pelo Express, com o peer do
 * socket como reserva, e nunca texto de cabecalho. Esse valor vira o `keyHash`
 * da dimensao ORIGIN no limitador. Entao a origem que a API REALMENTE usou esta
 * no banco.
 *
 * Este script NUNCA imprime o `keyHash` nem endereco de cliente. Imprime a
 * CONTAGEM de origens distintas. Motivo em #757 issuecomment-7377567012: o
 * digest e sha256 simples sobre prefixo publico mais IP, sem chave e sem sal, e
 * sobre 32 bits e reversivel — ~43 min para todo o IPv4 num nucleo. Prefixo de
 * hash divulgaria o IP, que o documento da #757 proibe.
 *
 * A REGRA DE APROVACAO NAO ESTA AQUI
 * ----------------------------------
 * Esta em `ensaio-proxy-origem.policy.mjs`, que e puro e tem teste proprio em
 * `apps/web/tests/ensaio-proxy-origem.test.mjs`, com seis mutantes mortos.
 * Separado de proposito: um erro meu na comparacao faria o ensaio aprovar
 * topologia errada, e isso viraria evidencia publicada.
 *
 * CORRECOES APOS REVISAO DA #763
 * ------------------------------
 * Dois defeitos reais foram apontados e corrigidos, e os dois estao marcados
 * no corpo com o numero do fio: `r4790820930` (provisionar() recusa um segundo
 * proprietario, o que abortaria a segunda sondagem) e `r4790820880` (sondagem
 * que falha antes do limitador deixaria a fase aprovar sem ter medido). Um
 * terceiro achado, `r4790814037`, nao procede: espalhar undefined em objeto
 * literal e legal em JavaScript e nao lanca.
 *
 * LIMITES QUE EU DECLARO
 * ----------------------
 * 1. NAO EXECUTADO POR MIM. O ambiente em que escrevo tem cliente Docker mas
 *    nao tem daemon. Verifiquei com `node --check` e com o teste do nucleo
 *    puro. Cada saida e evidencia a conferir, nao resultado previsto.
 * 2. CONFIRMADO, e nao mais suposicao minha. O prefixo e `platform/master`,
 *    lido no decorador `@Controller('platform/master')` de
 *    `apps/api/src/platform-master.controller.ts` (blob 5506c699 em b383db0b),
 *    com `@Post('enrollment/challenge')` no metodo: o caminho completo e
 *    `/platform/master/enrollment/challenge`, exatamente o default de `--base`.
 *    A guarda continua valendo: prefixo errado nao grava origem nenhuma e a
 *    fase ABORTA com o HTTP observado, entao caminho errado nunca aprova em
 *    silencio.
 * 3. E1b (identidade efetiva do peer) exige recriar a API entre duas rodadas,
 *    porque `configureTrustedProxy` roda em `bootstrap()`. Nao oriento docker
 *    daqui: use `--e1b=sem-confianca` e depois `--e1b=com-confianca`, e o
 *    script compara sem imprimir hash.
 * 4. E7 (jornada Master pelo socket): a alteracao minima foi autorizada e esta
 *    feita. `ci-master-enrollment.mjs` passou a ler `EVOLVIA_MASTER_API_BASE`,
 *    com o literal anterior como default byte a byte — o CI nao muda de
 *    comportamento. O ensaio aponta essa base para um encaminhador TCP->unix
 *    na frente do socket, porque `fetch` do Node nao fala socket Unix.
 *    ESCOPO DECLARADO: isso cobre as chamadas que aquele script faz a API. O
 *    salto web->API e decidido por `EVOLVIA_API_INTERNAL_URL` no Compose, e
 *    atravessar o socket tambem nele e mudanca de ambiente do ensaio, nao de
 *    arquivo. E7 completo exige as duas; a parte que era de codigo esta feita.
 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CABECALHOS_FORJADOS, CLIENTE_A, CLIENTE_B,
  avaliarEnsaio, avaliarIdentidadeDoPeer, relatar,
} from './ensaio-proxy-origem.policy.mjs';

const argumento = (nome, padrao) => {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado === undefined ? padrao : achado.slice(nome.length + 3);
};

const project = process.env.COMPOSE_PROJECT_NAME;
// Mesma guarda de `ci-master-enrollment.mjs`, e pela mesma razao: este ensaio
// escreve no banco e zera uma tabela. Fora do descartavel do CI, nao roda.
assert.ok(
  process.env.GITHUB_ACTIONS === 'true' && process.env.EVOLVIA_CI_MODE === '1'
  && process.env.EVOLVIA_AMBIENTE === 'ci' && /^evolvia-ci-\d+$/.test(project ?? ''),
  'Exige banco descartavel do CI: GITHUB_ACTIONS, EVOLVIA_CI_MODE=1, EVOLVIA_AMBIENTE=ci e COMPOSE_PROJECT_NAME evolvia-ci-<n>',
);

const BASE = argumento('base', 'platform/master').replace(/^\/+|\/+$/gu, '');
const SOCKET = `${process.env.EVOLVIA_MASTER_PROXY_SOCKET_DIR ?? '/run/evolvia-proxy'}/api.sock`;
const PORTA = argumento('porta', 'http://127.0.0.1:4000');
const MARCADOR = argumento('marcador', '/tmp/ensaio-proxy-origem-e1b.json');

function sql(statement) {
  const run = spawnSync('docker', ['compose', '--env-file', '.env.ci', '-p', project, 'exec', '-T',
    'postgres', 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'evolvia_ci', '-d', 'evolvia_ci'],
  { input: statement, encoding: 'utf8' });
  assert.equal(run.status, 0, `PostgreSQL descartavel: ${run.stderr ?? ''}`);
  return run.stdout.trim();
}

// O nome fisico da tabela e PERGUNTADO, nunca suposto: o modelo Prisma e
// passwordRecoveryRateLimitBucket, mas pode haver @@map, e eu nao li
// schema.prisma (112 KB) para afirmar.
const TABELA = sql(`SELECT table_name FROM information_schema.tables
  WHERE table_schema='public' AND table_name ILIKE '%rate%limit%' LIMIT 1;`);
assert.ok(TABELA, 'tabela de rate limit nao encontrada no banco descartavel');

const zerar = () => sql(`DELETE FROM "${TABELA}";`);
const origensDistintas = () => Number(sql(
  `SELECT count(DISTINCT "keyHash") FROM "${TABELA}" WHERE "dimension"='ORIGIN';`,
));
/**
 * Quantas vezes o limitador REALMENTE gravou origem.
 *
 * Existe por achado de revisao (r4790820880): se a segunda sondagem falhasse
 * antes do limitador — 401, 502, rota errada —, a fase que espera UMA origem
 * passaria sem ter medido duas requisicoes. Contar escritas e comparar com o
 * numero de sondagens fecha essa passagem vazia.
 */
const escritasDeOrigem = () => Number(sql(
  `SELECT coalesce(sum("requestCount"), 0) FROM "${TABELA}" WHERE "dimension"='ORIGIN';`,
));
// O valor sai do banco apenas para a comparacao do E1b, e nunca e impresso.
const unicaOrigem = () => {
  const linhas = sql(`SELECT DISTINCT "keyHash" FROM "${TABELA}" WHERE "dimension"='ORIGIN';`)
    .split('\n').filter(Boolean);
  assert.equal(linhas.length, 1, `E1b exige exatamente uma origem gravada, e ha ${linhas.length}`);
  return linhas[0];
};

async function postJson({ caminho, corpo, cabecalhos, viaSocket }) {
  const dados = JSON.stringify(corpo);
  const comuns = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(dados), ...cabecalhos };
  if (!viaSocket) {
    const res = await fetch(`${PORTA}${caminho}`, { method: 'POST', headers: comuns, body: dados });
    return { status: res.status, corpo: await res.text() };
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { socketPath: SOCKET, path: caminho, method: 'POST', headers: { Host: 'localhost', ...comuns } },
      (res) => {
        let texto = '';
        res.on('data', (p) => { texto += p; });
        res.on('end', () => resolve({ status: res.statusCode, corpo: texto }));
      },
    );
    req.on('error', reject);
    req.end(dados);
  });
}

/**
 * Um titular por sondagem, de proposito.
 *
 * Os limites do limitador sao ORIGIN=5 e IDENTITY=3 por janela de 15 min. Com
 * o mesmo titular, a quarta sondagem cairia pela dimensao IDENTITY e o ensaio
 * pareceria falhar sem ter falhado. Titular novo por sondagem tira a dimensao
 * IDENTITY do experimento: qualquer diferenca de contagem e so de ORIGIN.
 *
 * A identidade e inserida direto, como as fixtures de `tests-postgres` fazem,
 * e com papel DELEGADO. Achado de revisao (r4790820930): `provisionar()` recusa
 * um segundo proprietario — "Ja existe proprietario Master ativo. Nomear outro
 * e prerrogativa do proprietario principal, pela area, nao por script" — entao
 * a primeira versao deste script abortaria na segunda sondagem, e abortaria ja
 * na primeira se `ci-master-enrollment.mjs` tivesse rodado antes no mesmo banco.
 *
 * DELEGADO em vez de OWNER NAO enfraquece guarda nenhuma: a guarda de
 * `provisionar()` existe para decidir quem se torna PROPRIETARIO, e aqui nenhum
 * proprietario e criado. O que a rota de inscricao exige e identidade Master
 * ATIVA — `exigirIdentidade` seguido de `status !== 'ACTIVE'` —, sem papel
 * especifico. A invariante de um unico OWNER ativo fica intacta.
 */
async function titularProvisionado() {
  const identidade = randomUUID();
  const email = `origem-${identidade}@evolvia-ci.local`;
  const senha = `${randomBytes(24).toString('hex')}Aa!`;
  const registro = await postJson({ caminho: '/auth/register', corpo: { email, name: 'Sonda de origem', password: senha }, viaSocket: false });
  assert.equal(registro.status, 201, `registro: ${registro.corpo}`);
  const conta = JSON.parse(registro.corpo);
  const token = createHmac('sha256', process.env.JWT_SECRET).update(`email-verification:${conta.user.id}`).digest('hex');
  const confirmacao = await postJson({ caminho: '/auth/email-verification/confirm', corpo: { token }, viaSocket: false });
  assert.equal(confirmacao.status, 201, `confirmacao: ${confirmacao.corpo}`);
  const idDaIdentidade = `c${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  sql(`INSERT INTO "PlatformMasterIdentity" ("id", "userId", "role", "status", "provisionedByNote")
       SELECT '${idDaIdentidade}', u."id", 'DELEGADO', 'ACTIVE', 'Sonda de origem do ensaio #757'
         FROM "User" u WHERE u."email" = '${email}';`);
  return conta.token;
}

/**
 * Uma sondagem: pedido VALIDO com segredo que nao casa com janela nenhuma.
 *
 * Passa o ValidationPipe (`finalidade` em BOOTSTRAP/RECOVERY e `segredo` em
 * [A-Za-z0-9_-]{43,128}), chega ao servico, o limitador grava a linha ORIGIN —
 * e so depois a busca da janela recusa. A recusa e esperada: o que se mede e a
 * linha gravada, nao a resposta. Por isso nenhuma janela real e consumida.
 */
async function sondar({ cliente, forjar = false, viaSocket }) {
  const autorizacao = await titularProvisionado();
  const cabecalhos = {
    Authorization: `Bearer ${autorizacao}`,
    'X-Forwarded-For': cliente,
    ...(forjar ? CABECALHOS_FORJADOS : {}),
  };
  const resposta = await postJson({
    caminho: `/${BASE}/enrollment/challenge`,
    corpo: { finalidade: 'BOOTSTRAP', segredo: randomBytes(32).toString('base64url') },
    cabecalhos,
    viaSocket,
  });
  // 2xx seria surpresa (segredo aleatorio nao casa janela), mas nao invalida a
  // medicao: a linha ORIGIN ja foi gravada antes da busca da janela.
  return resposta.status;
}

/**
 * Zera a tabela, roda as sondagens da fase e devolve so a contagem.
 *
 * Confere que CADA sondagem gravou origem antes de devolver: sondagem que
 * falhou antes do limitador nao conta como medida, e fase com menos escritas
 * que sondagens aborta em vez de produzir veredito.
 */
async function fase(sondagens) {
  zerar();
  for (let i = 0; i < sondagens.length; i += 1) {
    const antes = escritasDeOrigem();
    const status = await sondar(sondagens[i]);
    const depois = escritasDeOrigem();
    assert.ok(
      depois > antes,
      `A sondagem ${i + 1} nao gravou origem (HTTP ${status}). Ela nao chegou ao limitador: `
      + 'confira --base, a autenticacao e o gate de ambiente. Fase sem medicao nao vira veredito.',
    );
  }
  const escritas = escritasDeOrigem();
  assert.equal(escritas, sondagens.length,
    `Escritas de origem (${escritas}) diferem das sondagens (${sondagens.length}).`);
  return { distintas: origensDistintas(), requisicoes: sondagens.length };
}

const e1b = argumento('e1b', null);
if (e1b !== null) {
  assert.ok(['sem-confianca', 'com-confianca'].includes(e1b), '--e1b aceita sem-confianca ou com-confianca');
  zerar();
  await sondar({ cliente: CLIENTE_A, viaSocket: true });
  const valor = unicaOrigem();
  if (e1b === 'sem-confianca') {
    writeFileSync(MARCADOR, JSON.stringify({ semConfianca: valor }), { mode: 0o600 });
    console.log('E1b rodada A registrada. Agora configure EVOLVIA_TRUSTED_PROXY_IPS com o IP exato');
    console.log('do sidecar, recrie a API e rode de novo com --e1b=com-confianca.');
    process.exit(0);
  }
  assert.ok(existsSync(MARCADOR), 'rode primeiro com --e1b=sem-confianca');
  const { semConfianca } = JSON.parse(readFileSync(MARCADOR, 'utf8'));
  const veredito = avaliarIdentidadeDoPeer({ semConfianca, comConfianca: valor });
  console.log(`${veredito.aprovado ? 'APROVADO' : 'REPROVADO'}  E1b: ${veredito.motivo}`);
  process.exit(veredito.aprovado ? 0 : 1);
}

const observacoes = {
  // Pelo peer confiavel: dois clientes, duas origens.
  socket_dois_clientes: await fase([
    { cliente: CLIENTE_A, viaSocket: true },
    { cliente: CLIENTE_B, viaSocket: true },
  ]),
  // Mesmo cliente, uma limpa e uma com Forwarded, X-Real-IP e X-Forwarded-Host
  // forjados: a origem nao pode mudar.
  socket_forja: await fase([
    { cliente: CLIENTE_A, viaSocket: true },
    { cliente: CLIENTE_A, forjar: true, viaSocket: true },
  ]),
  // Pela porta publicada, peer nao confiavel: X-Forwarded-For ignorado, uma origem.
  porta_dois_clientes: await fase([
    { cliente: CLIENTE_A, viaSocket: false },
    { cliente: CLIENTE_B, viaSocket: false },
  ]),
};

const veredito = avaliarEnsaio(observacoes);
console.log(relatar(veredito));
console.log('Nenhum keyHash e nenhum endereco de cliente foi impresso, por decisao da #757.');
process.exit(veredito.aprovado ? 0 : 1);
