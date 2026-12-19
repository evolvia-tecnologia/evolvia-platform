/**
 * Nucleo puro do ensaio de atribuicao de origem do proxy Master (#757).
 *
 * POR QUE SEPARADO DO ENSAIO
 * --------------------------
 * O ensaio precisa de Docker, PostgreSQL e dois caminhos de rede. Este modulo
 * nao precisa de nada: recebe o que foi OBSERVADO e devolve o veredito. Assim
 * a regra de aprovacao e reprovacao fica testavel sem subir pilha nenhuma, e o
 * ensaio nao pode "passar" por um erro de leitura minha na hora de comparar.
 *
 * O QUE SE OBSERVA, E POR QUE ISSO E OBSERVAVEL
 * ---------------------------------------------
 * `masterRateLimitOrigin(req.ip, req.socket?.remoteAddress)` usa SOMENTE o IP
 * ja resolvido pelo Express, com o peer do socket como reserva, e NUNCA texto
 * de cabecalho. Esse valor entra no `originKey`, que o limitador grava como
 * `keyHash` na dimensao ORIGIN. Entao a identidade de origem que a API
 * REALMENTE usou e legivel no banco.
 *
 * O ensaio nunca emite o hash nem o IP. Emite so a CONTAGEM de `keyHash`
 * distintos. A razao esta em #757 issuecomment-7377567012: o digest e sha256
 * simples sobre prefixo publico mais IP, sem chave e sem sal, e sobre um
 * espaco de 32 bits ele e reversivel — medi 1.655.756 digests/s num nucleo,
 * ~43 min para todo o IPv4. Publicar prefixo de hash divulga o IP, que o
 * documento da #757 proibe. Contagem de distintos nao divulga nada.
 *
 * Os clientes simulados usam 198.51.100.0/24 (TEST-NET-2, RFC 5737), que e
 * reservado para documentacao: nao e endereco de ninguem, e por isso pode
 * aparecer em evidencia publicada.
 */

/** Clientes simulados. Reservados para documentacao, nunca reais. */
export const CLIENTE_A = '198.51.100.11';
export const CLIENTE_B = '198.51.100.22';

/** Endereco que a forja tenta impor. Tambem de documentacao. */
export const FORJA = '198.51.100.99';

/**
 * Cabecalhos que a BORDA limpa e que a API portanto nao pode honrar.
 *
 * `X-Forwarded-For` NAO entra aqui de proposito: ele e o canal legitimo pelo
 * qual a borda informa o cliente, e o que se mede e se ele e aceito SO do peer
 * confiavel. Os tres abaixo nunca devem mudar a origem, vindos de onde vierem.
 */
export const CABECALHOS_FORJADOS = Object.freeze({
  'Forwarded': `for=${FORJA}`,
  'X-Real-IP': FORJA,
  'X-Forwarded-Host': 'atacante.invalido',
});

export const FASES = Object.freeze(['socket_dois_clientes', 'socket_forja', 'porta_dois_clientes']);

const ESPERADO = Object.freeze({
  // Pelo socket do sidecar, que e o peer confiavel: a borda informa o cliente
  // em X-Forwarded-For, e a API tem de distinguir os dois.
  socket_dois_clientes: {
    distintas: 2,
    porque: 'dois clientes distintos pelo peer confiavel devem produzir DUAS origens',
    falha: 'uma origem so significa que os dois clientes colapsaram: o peer nao foi reconhecido '
      + 'como confiavel, ou EVOLVIA_TRUSTED_PROXY_IPS nao tem o IP exato do sidecar',
  },
  // Mesmo cliente, uma vez limpo e uma vez com Forwarded, X-Real-IP e
  // X-Forwarded-Host forjados: a origem nao pode mudar.
  socket_forja: {
    distintas: 1,
    porque: 'cabecalho forjado nao pode alterar a identidade de origem',
    falha: 'duas origens significam que um dos cabecalhos forjados foi honrado — falha grave: '
      + 'a origem passa a ser escolhida pelo cliente',
  },
  // Pela porta publicada, onde o peer NAO e confiavel: o X-Forwarded-For dos
  // dois clientes tem de ser IGNORADO, colapsando tudo numa origem.
  porta_dois_clientes: {
    distintas: 1,
    porque: 'por peer nao confiavel o X-Forwarded-For e ignorado e a origem degrada para global',
    falha: 'duas origens significam que a API aceitou X-Forwarded-For de peer NAO confiavel — '
      + 'falha grave, e exatamente a falsificacao que a politica existe para impedir',
  },
});

/** Aprova ou reprova uma fase a partir do que foi observado. */
export function avaliarFase(fase, observado) {
  if (!FASES.includes(fase)) throw new Error(`Fase desconhecida: ${String(fase)}`);
  const regra = ESPERADO[fase];
  const distintas = observado?.distintas;
  const requisicoes = observado?.requisicoes;
  if (!Number.isSafeInteger(distintas) || distintas < 0) {
    throw new Error(`Observacao invalida em ${fase}: distintas=${String(distintas)}`);
  }
  if (!Number.isSafeInteger(requisicoes) || requisicoes < 1) {
    throw new Error(`Observacao invalida em ${fase}: requisicoes=${String(requisicoes)}`);
  }
  // Zero origens com requisicao feita nao e "passou": e ensaio que nao mediu.
  if (distintas === 0) {
    return {
      fase, aprovado: false, distintas, requisicoes,
      motivo: 'nenhuma origem foi gravada. O ensaio nao mediu nada — confira se a requisicao '
        + 'chegou a passar do gate de ambiente e da identidade Master, porque o limitador so '
        + 'grava depois dos dois',
    };
  }
  const aprovado = distintas === regra.distintas;
  return {
    fase,
    aprovado,
    distintas,
    requisicoes,
    esperado: regra.distintas,
    motivo: aprovado ? regra.porque : regra.falha,
  };
}

/** Veredito do ensaio inteiro. Fase ausente reprova, nao e ignorada. */
export function avaliarEnsaio(observacoes) {
  const vereditos = FASES.map((fase) => {
    const observado = observacoes?.[fase];
    if (observado === undefined) {
      return {
        fase, aprovado: false, distintas: null, requisicoes: null,
        motivo: 'fase nao executada. Ensaio incompleto reprova: fase ausente nao e fase aprovada',
      };
    }
    return avaliarFase(fase, observado);
  });
  return { aprovado: vereditos.every((v) => v.aprovado), vereditos };
}

/**
 * E1b — identidade efetiva do peer, por prova diferencial.
 *
 * Precisa de duas invocacoes com a API recriada entre elas, porque
 * `configureTrustedProxy` roda em `bootstrap()`: sem confianca a origem e o
 * peer do socket; com o IP exato do sidecar ela passa a ser o cliente que a
 * borda informou. Se nao mudar, a confianca nao teve efeito.
 */
export function avaliarIdentidadeDoPeer({ semConfianca, comConfianca }) {
  for (const [nome, valor] of [['semConfianca', semConfianca], ['comConfianca', comConfianca]]) {
    if (typeof valor !== 'string' || !/^[0-9a-f]{64}$/u.test(valor)) {
      throw new Error(`E1b exige o keyHash de 64 hex de ${nome}, e ele nao sai do processo`);
    }
  }
  const mudou = semConfianca !== comConfianca;
  return {
    fase: 'identidade_do_peer',
    aprovado: mudou,
    // Nem o hash nem o IP saem daqui. So o fato relacional.
    motivo: mudou
      ? 'a origem mudou ao ligar a confianca no IP exato: o peer observado pela API e o sidecar, '
        + 'e o X-Forwarded-For da borda passou a valer'
      : 'a origem NAO mudou ao ligar a confianca. Ou o IP configurado nao e o peer que a API '
        + 'observa, ou o predicado recusou o endereco. Nao presumir gateway: medir o peer.',
  };
}

/** Relatorio em texto, sem hash e sem IP. */
export function relatar(veredito) {
  const linhas = veredito.vereditos.map((v) => {
    const marca = v.aprovado ? 'APROVADO' : 'REPROVADO';
    const contagem = v.distintas === null ? 'nao executada' : `${v.distintas} origem(ns) em ${v.requisicoes} requisicao(oes)`;
    return `${marca}  ${v.fase}: ${contagem} — ${v.motivo}`;
  });
  linhas.push(veredito.aprovado ? 'ENSAIO APROVADO' : 'ENSAIO REPROVADO');
  return linhas.join('\n');
}

/** Retry a phase only when the PostgreSQL clock crosses a 15-minute bucket boundary. */
export async function executarFaseComJanela(sondagens, deps, maxTentativas = 3) {
  if (!Array.isArray(sondagens) || !sondagens.length || !Number.isSafeInteger(maxTentativas) || maxTentativas < 1) throw new Error('Fase invalida');
  for (let tentativa = 0; tentativa < maxTentativas; tentativa++) {
    const janela = deps.janelaAtual();
    deps.zerar();
    let mudou = false;
    for (let i = 0; i < sondagens.length; i++) {
      const antes = deps.escritasDeOrigem();
      const status = await deps.sondar(sondagens[i]);
      const depois = deps.escritasDeOrigem();
      if (deps.janelaAtual() !== janela) { mudou = true; break; }
      if (depois !== antes + 1) throw new Error('Sondagem ' + (i + 1) + ' nao gravou exatamente uma origem (HTTP ' + status + ')');
    }
    if (mudou) continue;
    const escritas = deps.escritasDeOrigem();
    const distintas = deps.origensDistintas();
    if (deps.janelaAtual() !== janela) continue;
    if (escritas !== sondagens.length) throw new Error('Escritas de origem diferem das sondagens');
    return { distintas, requisicoes: sondagens.length };
  }
  throw new Error('Janela de rate limit mudou em todas as tentativas; ensaio inconclusivo');
}
