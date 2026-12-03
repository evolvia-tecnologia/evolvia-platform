/**
 * Guarda de regressão da proteção contra cabeçalho forjado na borda (#740/#757).
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * A confiança da API em encaminhamentos está correta e tem teste próprio
 * (`apps/api/tests/trusted-proxy-policy.test.mjs`): só IP exato, só o primeiro
 * salto, CIDR recusado, configuração vazia não confia em ninguém. Mas essa
 * política confia no peer imediato POR DESENHO — e é justamente isso que
 * transfere a proteção inteira para cinco linhas de `proxy_set_header` num
 * arquivo de configuração que teste nenhum lê.
 *
 * A #740 trocou, nesse arquivo:
 *
 *     proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   (antes)
 *     proxy_set_header X-Forwarded-For $remote_addr;                 (depois)
 *
 * A forma antiga APENDA o valor que o cliente mandou. Com o peer confiável, a
 * API passaria a aceitar como origem um endereço escolhido por quem fez a
 * requisição — e o limite por origem da Área Master deixaria de valer. Nada
 * hoje impede essa linha de voltar, nem impede um `location` novo que
 * encaminhe para a API sem nenhum dos cinco cabeçalhos. A política da API não
 * pode defender disso: ela confia na borda.
 *
 * Então a conferência é por máquina, sobre o arquivo versionado, e falha
 * fechada: configuração que este módulo não consegue analisar é problema, não
 * aprovação.
 *
 * O QUE ELE NÃO É. Não substitui `nginx -t`, não observa a topologia instalada
 * e não prova qual peer a API vê em execução. Essa prova é operacional, exige o
 * host, e continua pendente no fio de revisão.
 */

/** Problema encontrado. `onde` é humano; `codigo` é o que um teste prende. */
export class ProblemaDeBorda {
  constructor(codigo, onde, detalhe) {
    this.codigo = codigo;
    this.onde = onde;
    this.detalhe = detalhe;
  }
  toString() {
    return `[${this.codigo}] ${this.onde}: ${this.detalhe}`;
  }
}

export class ConfiguracaoIlegivel extends Error {
  constructor(motivo) {
    super(`Configuração Nginx ilegível: ${motivo}`);
    this.name = 'ConfiguracaoIlegivel';
  }
}

/**
 * Analisador mínimo de configuração Nginx.
 *
 * Não é um parser completo e não pretende ser: ele reconhece comentário,
 * literal entre aspas, diretiva terminada em `;` e bloco entre chaves — que é
 * o suficiente para as perguntas deste módulo. O que ele NÃO entende, ele
 * recusa: chave desbalanceada, aspas não fechadas e diretiva sem terminador
 * levantam `ConfiguracaoIlegivel`, em vez de devolver uma árvore parcial que
 * passaria calada.
 *
 * Devolve blocos no formato
 *   { nome, argumentos: [...], diretivas: [{ nome, argumentos }], blocos: [...] }
 */
export function analisarNginx(fonte) {
  if (typeof fonte !== 'string' || fonte.trim() === '') {
    throw new ConfiguracaoIlegivel('conteúdo vazio');
  }
  const raiz = { nome: '', argumentos: [], diretivas: [], blocos: [] };
  const pilha = [raiz];
  let i = 0;
  let termo = '';
  let termos = [];

  const fechaTermo = () => {
    if (termo !== '') {
      termos.push(termo);
      termo = '';
    }
  };

  while (i < fonte.length) {
    const c = fonte[i];
    if (c === '#') {
      // Comentário até o fim da linha. Não pode engolir `;` de outra linha.
      while (i < fonte.length && fonte[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const aspa = c;
      let literal = '';
      i += 1;
      while (i < fonte.length && fonte[i] !== aspa) {
        if (fonte[i] === '\\' && i + 1 < fonte.length) {
          literal += fonte[i + 1];
          i += 2;
          continue;
        }
        literal += fonte[i];
        i += 1;
      }
      if (i >= fonte.length) throw new ConfiguracaoIlegivel('aspas não fechadas');
      i += 1;
      // Marca o literal para que `""` não desapareça como termo vazio.
      termos.push({ literal });
      continue;
    }
    if (c === '{') {
      fechaTermo();
      if (termos.length === 0) throw new ConfiguracaoIlegivel('bloco sem nome');
      const [nome, ...argumentos] = termos.map(textoDoTermo);
      const bloco = { nome, argumentos, diretivas: [], blocos: [] };
      pilha[pilha.length - 1].blocos.push(bloco);
      pilha.push(bloco);
      termos = [];
      i += 1;
      continue;
    }
    if (c === '}') {
      fechaTermo();
      if (termos.length > 0) throw new ConfiguracaoIlegivel('diretiva sem ponto e vírgula antes de }');
      if (pilha.length === 1) throw new ConfiguracaoIlegivel('} sem bloco aberto');
      pilha.pop();
      i += 1;
      continue;
    }
    if (c === ';') {
      fechaTermo();
      if (termos.length > 0) {
        const [nome, ...argumentos] = termos.map(textoDoTermo);
        pilha[pilha.length - 1].diretivas.push({ nome, argumentos });
      }
      termos = [];
      i += 1;
      continue;
    }
    if (/\s/u.test(c)) {
      fechaTermo();
      i += 1;
      continue;
    }
    termo += c;
    i += 1;
  }
  fechaTermo();
  if (termos.length > 0) throw new ConfiguracaoIlegivel('diretiva sem ponto e vírgula no fim do arquivo');
  if (pilha.length !== 1) throw new ConfiguracaoIlegivel('bloco não fechado');
  return raiz;
}

function textoDoTermo(termo) {
  return typeof termo === 'string' ? termo : termo.literal;
}

/** Todos os blocos com um nome, em qualquer profundidade. */
function blocosChamados(bloco, nome, encontrados = []) {
  for (const filho of bloco.blocos) {
    if (filho.nome === nome) encontrados.push(filho);
    blocosChamados(filho, nome, encontrados);
  }
  return encontrados;
}

function diretivas(bloco, nome) {
  return bloco.diretivas.filter(d => d.nome === nome);
}

/** Valor de `proxy_set_header <cabecalho>`, ou null. Cabeçalho sem caso. */
function cabecalhoDefinido(bloco, cabecalho) {
  const alvo = cabecalho.toLowerCase();
  for (const d of diretivas(bloco, 'proxy_set_header')) {
    if ((d.argumentos[0] ?? '').toLowerCase() === alvo) {
      return d.argumentos.slice(1).join(' ');
    }
  }
  return null;
}

/**
 * Cabeçalhos que a borda tem de SOBRESCREVER, com o valor exigido.
 *
 * `X-Forwarded-For` é o que importa de verdade; os outros estão aqui porque,
 * se a borda os repassar, a aplicação passa a ver texto escolhido pelo
 * cliente em campos que ela trata como originados da infraestrutura.
 */
const CABECALHOS_DA_BORDA = [
  ['X-Forwarded-For', '$remote_addr'],
  ['X-Real-IP', '$remote_addr'],
  ['X-Forwarded-Host', '$host'],
  ['Forwarded', ''],
];

/** Formas que APENDAM ou REPASSEM o valor do cliente, por cabeçalho. */
const FORMAS_PROIBIDAS_NA_BORDA = ['$proxy_add_x_forwarded_for', '$http_x_forwarded_for'];

/**
 * Confere a configuração da borda HTTPS.
 *
 * Alcance: todo `location` que encaminhe para um upstream de loopback, em
 * qualquer `server`. Location sem `proxy_pass` (ACME, redirecionamento, 444)
 * não encaminha nada e fica fora.
 */
export function conferirBordaHttps(fonte, onde = 'infra/nginx/evolvia-https.conf') {
  const problemas = [];
  const raiz = analisarNginx(fonte);
  const servidores = blocosChamados(raiz, 'server');
  if (servidores.length === 0) {
    problemas.push(new ProblemaDeBorda('sem_server', onde, 'nenhum bloco server encontrado'));
    return problemas;
  }
  let encaminhamentos = 0;
  for (const servidor of servidores) {
    for (const location of blocosChamados(servidor, 'location')) {
      const destinos = diretivas(location, 'proxy_pass');
      if (destinos.length === 0) continue;
      const destino = destinos[0].argumentos.join(' ');
      if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/u.test(destino)) continue;
      encaminhamentos += 1;
      const rota = `${onde} location ${location.argumentos.join(' ')}`;

      for (const [cabecalho, exigido] of CABECALHOS_DA_BORDA) {
        const valor = cabecalhoDefinido(location, cabecalho);
        if (valor === null) {
          problemas.push(new ProblemaDeBorda(
            'cabecalho_ausente', rota,
            `${cabecalho} não é sobrescrito; o valor do cliente chega à aplicação`,
          ));
          continue;
        }
        if (cabecalho === 'X-Forwarded-For' && FORMAS_PROIBIDAS_NA_BORDA.includes(valor)) {
          problemas.push(new ProblemaDeBorda(
            'xff_acumulado', rota,
            `X-Forwarded-For usa ${valor}, que preserva o valor do cliente; exigido ${exigido}`,
          ));
          continue;
        }
        if (valor !== exigido) {
          problemas.push(new ProblemaDeBorda(
            'cabecalho_divergente', rota,
            `${cabecalho} vale ${JSON.stringify(valor)}; exigido ${JSON.stringify(exigido)}`,
          ));
        }
      }
      const proto = cabecalhoDefinido(location, 'X-Forwarded-Proto');
      if (proto === null) {
        problemas.push(new ProblemaDeBorda('cabecalho_ausente', rota, 'X-Forwarded-Proto não é fixado'));
      } else if (proto.startsWith('$')) {
        problemas.push(new ProblemaDeBorda(
          'proto_do_cliente', rota,
          `X-Forwarded-Proto vale ${proto}; a borda tem de fixar o esquema, não repassá-lo`,
        ));
      }
    }
  }
  if (encaminhamentos === 0) {
    // Recorte vazio aprovaria por vacuidade: é problema, não aprovação.
    problemas.push(new ProblemaDeBorda(
      'sem_encaminhamento', onde,
      'nenhum location encaminha para upstream de loopback; a conferência não teria alcance',
    ));
  }
  return problemas;
}

/**
 * Confere o sidecar isolado por socket Unix (#757), quando presente.
 *
 * Aqui o papel é oposto ao da borda: o sidecar REPASSA o X-Forwarded-For que a
 * borda já sanitizou, e não pode apendar nada — apendar somaria o peer do
 * socket e quebraria a premissa de salto único da política da API. Os outros
 * cabeçalhos ele limpa.
 */
export function conferirSidecar(fonte, onde = 'infra/nginx/master-proxy-isolation.conf') {
  const problemas = [];
  const raiz = analisarNginx(fonte);
  const servidores = blocosChamados(raiz, 'server');
  if (servidores.length === 0) {
    problemas.push(new ProblemaDeBorda('sem_server', onde, 'nenhum bloco server encontrado'));
    return problemas;
  }
  for (const servidor of servidores) {
    const escutas = diretivas(servidor, 'listen');
    if (escutas.length === 0) {
      problemas.push(new ProblemaDeBorda('sem_listen', onde, 'server sem listen'));
    }
    for (const escuta of escutas) {
      const alvo = escuta.argumentos[0] ?? '';
      if (!alvo.startsWith('unix:')) {
        problemas.push(new ProblemaDeBorda(
          'listen_tcp', onde,
          `listen ${alvo} abre porta TCP; o sidecar só pode escutar em socket Unix`,
        ));
      }
    }
    for (const location of blocosChamados(servidor, 'location')) {
      if (diretivas(location, 'proxy_pass').length === 0) continue;
      const rota = `${onde} location ${location.argumentos.join(' ')}`;
      for (const cabecalho of ['X-Real-IP', 'Forwarded', 'X-Forwarded-Host']) {
        const valor = cabecalhoDefinido(location, cabecalho);
        if (valor !== '') {
          problemas.push(new ProblemaDeBorda(
            'cabecalho_nao_limpo', rota,
            `${cabecalho} vale ${JSON.stringify(valor)}; o sidecar tem de limpá-lo`,
          ));
        }
      }
      const xff = cabecalhoDefinido(location, 'X-Forwarded-For');
      if (xff !== '$http_x_forwarded_for') {
        problemas.push(new ProblemaDeBorda(
          'xff_do_sidecar', rota,
          `X-Forwarded-For vale ${JSON.stringify(xff)}; exigido $http_x_forwarded_for, `
          + 'para repassar o valor da borda sem apendar o peer do socket',
        ));
      }
    }
  }
  return problemas;
}

/**
 * Confere o override de Compose do sidecar (#757), quando presente.
 *
 * Conferência TEXTUAL e declarada como tal: não há parser YAML na base e não
 * vou escrever um para três perguntas. O que se afirma aqui é estrutural o
 * bastante para as três, e cada uma tem teste com fixture.
 */
export function conferirComposeDoSidecar(texto, onde = 'infra/compose/master-proxy-isolation.candidate.yml') {
  const problemas = [];
  if (typeof texto !== 'string' || texto.trim() === '') {
    problemas.push(new ProblemaDeBorda('compose_vazio', onde, 'arquivo vazio'));
    return problemas;
  }
  const linhas = texto.split('\n');
  const inicio = linhas.findIndex(l => /^ {2}master-proxy:\s*$/u.test(l));
  if (inicio === -1) {
    problemas.push(new ProblemaDeBorda('sem_sidecar', onde, 'serviço master-proxy não declarado'));
    return problemas;
  }
  let fim = linhas.length;
  for (let i = inicio + 1; i < linhas.length; i += 1) {
    if (/^ {2}\S/u.test(linhas[i]) || /^\S/u.test(linhas[i])) { fim = i; break; }
  }
  const bloco = linhas.slice(inicio, fim);
  if (bloco.some(l => /^ {4}ports:/u.test(l))) {
    problemas.push(new ProblemaDeBorda(
      'sidecar_com_porta', onde,
      'o sidecar declara ports:; publicar porta desfaz o isolamento por socket',
    ));
  }
  if (!/EVOLVIA_TRUSTED_PROXY_IPS:\s*\$\{[A-Z_]+:\?/u.test(texto)) {
    problemas.push(new ProblemaDeBorda(
      'confianca_opcional', onde,
      'EVOLVIA_TRUSTED_PROXY_IPS precisa usar a forma obrigatória ${VAR:?...}; '
      + 'sem isso o override sobe com confiança vazia e sem avisar',
    ));
  }
  if (!/^ {2}master-proxy:\s*$[\s\S]*?^ {4}internal:\s*true\s*$/mu.test(
    texto.slice(texto.indexOf('\nnetworks:')),
  )) {
    problemas.push(new ProblemaDeBorda(
      'rede_nao_interna', onde,
      'a rede dedicada master-proxy precisa ser internal: true',
    ));
  }
  return problemas;
}
