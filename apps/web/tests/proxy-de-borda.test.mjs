import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import {
  ConfiguracaoIlegivel,
  analisarNginx,
  conferirBordaHttps,
  conferirComposeDoSidecar,
  conferirSidecar,
} from '../../../scripts/validar-proxy-de-borda.mjs';

/**
 * O teste tem duas metades, e as duas são necessárias.
 *
 * A primeira exercita o analisador e cada conferência com fixture, inclusive
 * negativa: sem isso eu não saberia se a conferência reprova o que precisa
 * reprovar, só que ela aprova o arquivo de hoje — que é o verde falso clássico.
 *
 * A segunda roda contra os arquivos VERSIONADOS. É essa que transforma o
 * módulo em guarda: no dia em que alguém trocar `$remote_addr` de volta por
 * `$proxy_add_x_forwarded_for`, ou acrescentar um location que encaminhe para
 * a API sem os cabeçalhos, o CI reprova aqui.
 */

const BORDA = new URL('../../../infra/nginx/evolvia-https.conf', import.meta.url);
const SIDECAR = new URL('../../../infra/nginx/master-proxy-isolation.conf', import.meta.url);
const COMPOSE = new URL('../../../infra/compose/master-proxy-isolation.candidate.yml', import.meta.url);

const codigos = problemas => problemas.map(p => p.codigo).sort();

// ---------------------------------------------------------------------------
// Analisador — falha fechada
// ---------------------------------------------------------------------------

test('o analisador reconhece bloco, diretiva, comentário e literal', () => {
  const raiz = analisarNginx(`
    # comentário com ; e { e } dentro
    http {
      server {
        listen 443 ssl;
        add_header X "a; b { c }" always;
        location / { proxy_pass http://127.0.0.1:3000; }
      }
    }
  `);
  const http = raiz.blocos[0];
  assert.equal(http.nome, 'http');
  const server = http.blocos[0];
  assert.deepEqual(server.diretivas.find(d => d.nome === 'listen').argumentos, ['443', 'ssl']);
  assert.deepEqual(server.diretivas.find(d => d.nome === 'add_header').argumentos, ['X', 'a; b { c }', 'always']);
  assert.equal(server.blocos[0].nome, 'location');
  assert.deepEqual(server.blocos[0].argumentos, ['/']);
});

test('literal vazio é preservado como valor, não some como termo', () => {
  // `proxy_set_header Forwarded "";` é precisamente o caso: se o literal vazio
  // desaparecesse, a diretiva viraria `Forwarded` sem valor e a conferência
  // leria "ausente" onde está correto.
  const raiz = analisarNginx('server { location / { proxy_pass http://127.0.0.1:1; proxy_set_header Forwarded ""; } }');
  const header = raiz.blocos[0].blocos[0].diretivas.find(d => d.nome === 'proxy_set_header');
  assert.deepEqual(header.argumentos, ['Forwarded', '']);
});

test('o analisador RECUSA o que não entende, em vez de devolver árvore parcial', () => {
  for (const [fonte, motivo] of [
    ['server {', /bloco não fechado/u],
    ['server { }}', /\} sem bloco aberto/u],
    ['server { listen 443 }', /sem ponto e vírgula/u],
    ['listen 443', /sem ponto e vírgula/u],
    ['server { add_header X "aberta; }', /aspas não fechadas/u],
    ['{ listen 80; }', /bloco sem nome/u],
    ['', /ilegível/u],
    ['   ', /ilegível/u],
  ]) {
    assert.throws(() => analisarNginx(fonte), ConfiguracaoIlegivel, String(fonte));
    assert.throws(() => analisarNginx(fonte), motivo, String(fonte));
  }
  for (const fonte of [null, undefined, 7, {}]) {
    assert.throws(() => analisarNginx(fonte), ConfiguracaoIlegivel, String(fonte));
  }
});

// ---------------------------------------------------------------------------
// Borda — fixtures negativas
// ---------------------------------------------------------------------------

const bordaMinima = (headers) => `
server {
  listen 443 ssl;
  location /api/ {
    proxy_pass http://127.0.0.1:4000/;
${headers}
  }
}
`;
const CABECALHOS_BONS = [
  '    proxy_set_header X-Real-IP $remote_addr;',
  '    proxy_set_header X-Forwarded-For $remote_addr;',
  '    proxy_set_header X-Forwarded-Host $host;',
  '    proxy_set_header Forwarded "";',
  '    proxy_set_header X-Forwarded-Proto https;',
].join('\n');

test('borda correta não produz problema', () => {
  assert.deepEqual(conferirBordaHttps(bordaMinima(CABECALHOS_BONS)), []);
});

test('SEGURANÇA: a forma que acumula X-Forwarded-For é reprovada pelo nome', () => {
  // É a regressão exata que a #740 corrigiu. Se ela voltar, isto reprova.
  for (const forma of ['$proxy_add_x_forwarded_for', '$http_x_forwarded_for']) {
    const problemas = conferirBordaHttps(bordaMinima(
      CABECALHOS_BONS.replace('X-Forwarded-For $remote_addr', `X-Forwarded-For ${forma}`),
    ));
    assert.deepEqual(codigos(problemas), ['xff_acumulado'], forma);
    assert.match(problemas[0].detalhe, /preserva o valor do cliente/u);
  }
});

test('cada cabeçalho ausente é reprovado individualmente', () => {
  for (const [cabecalho, linha] of [
    ['X-Real-IP', '    proxy_set_header X-Real-IP $remote_addr;'],
    ['X-Forwarded-For', '    proxy_set_header X-Forwarded-For $remote_addr;'],
    ['X-Forwarded-Host', '    proxy_set_header X-Forwarded-Host $host;'],
    ['Forwarded', '    proxy_set_header Forwarded "";'],
    ['X-Forwarded-Proto', '    proxy_set_header X-Forwarded-Proto https;'],
  ]) {
    const problemas = conferirBordaHttps(bordaMinima(CABECALHOS_BONS.replace(linha + '\n', '').replace(linha, '')));
    assert.deepEqual(codigos(problemas), ['cabecalho_ausente'], cabecalho);
    assert.match(problemas[0].detalhe, new RegExp(cabecalho, 'u'));
  }
});

test('nome de cabeçalho é reconhecido sem caso, e a forma acumulada não escapa por caixa', () => {
  // Esta asserção existe porque o mutante que torna a comparação sensível a
  // caixa SOBREVIVEU à primeira versão da suíte: eu afirmava no comentário do
  // módulo que o nome é comparado sem caso, e nada provava isso. Com
  // comparação exata o guarda ainda falha fechado (acusaria "ausente"), mas
  // perderia o diagnóstico certo — e a diferença importa para quem lê o CI.
  const minusculo = CABECALHOS_BONS
    .replace('X-Forwarded-For $remote_addr', 'x-forwarded-for $proxy_add_x_forwarded_for');
  assert.deepEqual(codigos(conferirBordaHttps(bordaMinima(minusculo))), ['xff_acumulado']);
  const misto = CABECALHOS_BONS.replace('X-Real-IP $remote_addr', 'X-REAL-ip $remote_addr');
  assert.deepEqual(conferirBordaHttps(bordaMinima(misto)), []);
});

test('valor divergente e proto vindo do cliente são reprovados', () => {
  const trocado = conferirBordaHttps(bordaMinima(
    CABECALHOS_BONS.replace('X-Real-IP $remote_addr', 'X-Real-IP $http_x_real_ip'),
  ));
  assert.deepEqual(codigos(trocado), ['cabecalho_divergente']);
  const proto = conferirBordaHttps(bordaMinima(
    CABECALHOS_BONS.replace('X-Forwarded-Proto https', 'X-Forwarded-Proto $http_x_forwarded_proto'),
  ));
  assert.deepEqual(codigos(proto), ['proto_do_cliente']);
});

test('location NOVO que encaminha para a API sem cabeçalhos é pego', () => {
  // O caso que a política da API não pode defender: rota acrescentada depois.
  // A fixture é montada explicitamente, e não por substituição de texto: a
  // primeira versão deste teste trocou a chave errada, desbalanceou o arquivo
  // e o analisador recusou — o que foi a resposta certa dele, e um teste que
  // não provava o que eu queria.
  const fonte = `
server {
  listen 443 ssl;
  location /api/ {
    proxy_pass http://127.0.0.1:4000/;
${CABECALHOS_BONS}
  }
  location /novo/ {
    proxy_pass http://127.0.0.1:4000/;
  }
}
`;
  const problemas = conferirBordaHttps(fonte);
  assert.equal(problemas.length, 5, 'os cinco cabeçalhos do location novo');
  assert.ok(problemas.every(p => p.onde.includes('/novo/')));
  assert.deepEqual(codigos(problemas), Array(5).fill('cabecalho_ausente'));
});

test('location sem proxy_pass fica fora do alcance; e recorte vazio é problema', () => {
  const semEncaminhamento = `
server {
  listen 443 ssl;
  location ^~ /.well-known/acme-challenge/ { root /var/www/certbot; try_files $uri =404; }
  location / { return 301 https://exemplo$request_uri; }
}
`;
  assert.deepEqual(codigos(conferirBordaHttps(semEncaminhamento)), ['sem_encaminhamento']);
  assert.deepEqual(codigos(conferirBordaHttps('http { }')), ['sem_server']);
  // Upstream externo não é nossa aplicação e não entra na conferência.
  const externo = bordaMinima(CABECALHOS_BONS).replace('http://127.0.0.1:4000/', 'http://exemplo.invalido/');
  assert.deepEqual(codigos(conferirBordaHttps(externo)), ['sem_encaminhamento']);
});

// ---------------------------------------------------------------------------
// Sidecar
// ---------------------------------------------------------------------------

const sidecarMinimo = (listen, headers) => `
http {
  server {
    listen ${listen};
    location / {
      proxy_pass $backend$request_uri;
${headers}
    }
  }
}
`;
const SIDECAR_BONS = [
  '      proxy_set_header X-Forwarded-For $http_x_forwarded_for;',
  '      proxy_set_header X-Forwarded-Host "";',
  '      proxy_set_header X-Real-IP "";',
  '      proxy_set_header Forwarded "";',
].join('\n');

test('sidecar correto não produz problema', () => {
  assert.deepEqual(conferirSidecar(sidecarMinimo('unix:/run/evolvia-proxy/api.sock', SIDECAR_BONS)), []);
});

test('SEGURANÇA: listen TCP no sidecar desfaz o isolamento e é reprovado', () => {
  for (const listen of ['4000', '0.0.0.0:4000', '[::]:4000', '127.0.0.1:4000']) {
    assert.deepEqual(
      codigos(conferirSidecar(sidecarMinimo(listen, SIDECAR_BONS))),
      ['listen_tcp'], listen,
    );
  }
});

test('SEGURANÇA: sidecar que APENDA X-Forwarded-For quebra o salto único', () => {
  const problemas = conferirSidecar(sidecarMinimo(
    'unix:/run/evolvia-proxy/api.sock',
    SIDECAR_BONS.replace('$http_x_forwarded_for', '$proxy_add_x_forwarded_for'),
  ));
  assert.deepEqual(codigos(problemas), ['xff_do_sidecar']);
  assert.match(problemas[0].detalhe, /sem apendar o peer do socket/u);
});

test('sidecar que não limpa os demais cabeçalhos é reprovado', () => {
  for (const cabecalho of ['X-Real-IP', 'X-Forwarded-Host', 'Forwarded']) {
    const problemas = conferirSidecar(sidecarMinimo(
      'unix:/run/evolvia-proxy/api.sock',
      SIDECAR_BONS.replace(new RegExp(`${cabecalho} ""`, 'u'), `${cabecalho} $host`),
    ));
    assert.deepEqual(codigos(problemas), ['cabecalho_nao_limpo'], cabecalho);
  }
});

// ---------------------------------------------------------------------------
// Compose do sidecar
// ---------------------------------------------------------------------------

test('compose do sidecar: porta publicada e confiança opcional são reprovadas', (t) => {
  // O arquivo vive na #757, empilhada sobre esta branch. Quando ele não está
  // presente isto SALTA de forma declarada, em vez de passar calado: teste que
  // aprova por ausência do sujeito é a vacuidade que o resto da suíte combate.
  if (!existsSync(COMPOSE)) {
    t.skip('infra/compose/master-proxy-isolation.candidate.yml ausente nesta branch (#757)');
    return;
  }
  const base = readFileSync(COMPOSE, 'utf8');
  assert.deepEqual(conferirComposeDoSidecar(base), []);
  const comPorta = base.replace('    read_only: true', '    ports:\n      - "4000:4000"\n    read_only: true');
  assert.deepEqual(codigos(conferirComposeDoSidecar(comPorta)), ['sidecar_com_porta']);
  const semObrigatoria = base.replace(
    'EVOLVIA_TRUSTED_PROXY_IPS: ${EVOLVIA_MASTER_PROXY_IP:?exact sidecar IP required}',
    'EVOLVIA_TRUSTED_PROXY_IPS: ${EVOLVIA_MASTER_PROXY_IP:-}',
  );
  assert.deepEqual(codigos(conferirComposeDoSidecar(semObrigatoria)), ['confianca_opcional']);
});

test('compose ausente ou sem o serviço é reportado, não ignorado', () => {
  assert.deepEqual(codigos(conferirComposeDoSidecar('')), ['compose_vazio']);
  assert.deepEqual(codigos(conferirComposeDoSidecar('services:\n  api: {}\n')), ['sem_sidecar']);
});

// ---------------------------------------------------------------------------
// Os arquivos versionados — a metade que faz disto um guarda
// ---------------------------------------------------------------------------

test('ARQUIVO VERSIONADO: a borda HTTPS instalada passa sem problema', () => {
  const fonte = readFileSync(BORDA, 'utf8');
  const problemas = conferirBordaHttps(fonte);
  assert.deepEqual(problemas.map(String), [], 'a borda versionada regrediu');
  // E a conferência precisa ter tido alcance: duas rotas encaminham.
  assert.equal((fonte.match(/proxy_pass http:\/\/127\.0\.0\.1/gu) ?? []).length, 2);
});

test('ARQUIVO VERSIONADO: o sidecar, quando presente, passa sem problema', (t) => {
  if (!existsSync(SIDECAR)) {
    t.skip('infra/nginx/master-proxy-isolation.conf ausente nesta branch (#757)');
    return;
  }
  assert.deepEqual(conferirSidecar(readFileSync(SIDECAR, 'utf8')).map(String), []);
});
