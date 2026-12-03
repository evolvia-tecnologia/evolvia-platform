/**
 * Identidade mínima do evento para a interface do operador (CL01-B).
 *
 * Existe por um defeito concreto, confirmado na #720: o shell restrito do
 * operador precisa dizer EM QUE evento a pessoa está, e a única fonte dessa
 * informação era `GET /event-wizard/:id`, que exige OWNER/ADMIN/MANAGER. Para
 * um OPERATOR aquela rota responde 403, a tela cai no quadro antigo ou no
 * fechado, e o shell restrito nunca renderiza — virou código morto. Sem um
 * contexto que o próprio operador possa ler, nenhum endurecimento daquela tela
 * chega a valer.
 *
 * Função pura, com lista branca explícita, e é aí que está o cuidado: a rota
 * de capacidades é a ÚNICA do seu controller que não exige organizador, então
 * o que ela devolve tem de ser exatamente o que foi decidido, nunca o que por
 * acaso estiver na linha lida do banco. Espalhar o registro do evento na
 * resposta (`...evento`) vazaria status, datas, slug, público estimado — e,
 * pior, vazaria sozinho qualquer campo que amanhã for acrescentado ao modelo,
 * sem ninguém revisar. Aqui passam dois textos e nada mais, e há teste que
 * confere o conjunto de chaves devolvido.
 *
 * NÃO É CONTROLE DE ACESSO. Quem chega a esta função já passou pelo 404 de
 * quem não é membro ativo da organização do evento; a identidade não é dado
 * novo para essa pessoa, é o nome do lugar onde ela já está trabalhando.
 */

export interface IdentidadeDoEventoParaOperador {
  /** Nome do evento, ou string vazia quando ilegível. Nunca `null`. */
  readonly nome: string;
  /** Nome da organização dona do evento, ou string vazia. Nunca `null`. */
  readonly organizacao: string;
}

/**
 * Texto de confiança: só string vira texto. Número, objeto, `null` e
 * `undefined` viram `''`, em vez de chegarem à interface como `[object
 * Object]` ou `null` escrito na tela.
 */
function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor.trim() : '';
}

/**
 * Extrai a identidade da linha do evento. Aceita `unknown` de propósito: o
 * chamador é um adaptador Prisma, e a relação `organization` é opcional no
 * schema, então a forma que chega aqui pode ter `organization: null`.
 */
export function identidadeDoEventoParaOperador(bruto: unknown): IdentidadeDoEventoParaOperador {
  const linha = (bruto ?? {}) as { name?: unknown; organization?: unknown };
  const organizacao = (linha.organization ?? {}) as { name?: unknown };
  return { nome: texto(linha.name), organizacao: texto(organizacao.name) };
}
