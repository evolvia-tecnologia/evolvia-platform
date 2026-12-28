// Diagnostico de arranque para a entrega de e-mail.
//
// Em 21/12/2026 descobrimos que nenhum e-mail jamais saiu de homologacao, e a
// causa levou dias para aparecer: EVOLVIA_PUBLIC_BASE_URL nao estava definida,
// caiu no padrao http://localhost:3000, e readDeliveryConfig exige https. Uma
// variavel sozinha anulava a configuracao inteira — com endpoint, token e
// remetente preenchidos, ainda assim nada sairia.
//
// O que tornou isso caro nao foi o erro: foi o silencio. A API subia saudavel,
// respondia 503 generico, e nada em lugar nenhum dizia o que faltava. Este
// modulo existe para que a proxima vez apareca na primeira linha do log.
//
// Nao derruba o processo de proposito: e-mail mal configurado nao justifica
// tirar a plataforma do ar. Ele avisa, e avisa dizendo qual peca falta.

export type DeliveryProblem = { variable: string; problem: string };

function missingOrBlank(value: string | undefined): boolean {
  return value === undefined || value.trim().length === 0;
}

function httpsProblem(value: string | undefined, variable: string): DeliveryProblem | null {
  if (missingOrBlank(value)) return { variable, problem: 'ausente' };
  let url: URL;
  try {
    url = new URL(value!.trim());
  } catch {
    return { variable, problem: 'nao e uma URL valida' };
  }
  if (url.protocol !== 'https:') return { variable, problem: `exige https e esta em ${url.protocol}//` };
  if (url.username || url.password) return { variable, problem: 'nao pode trazer credencial embutida' };
  return null;
}

/**
 * Descreve o que impede a entrega de e-mail. Lista vazia significa que as
 * quatro variaveis compartilhadas estao utilizaveis — nao que o relay aceite a
 * mensagem, o que so o relay pode dizer.
 *
 * Nunca devolve valores, so nomes e a natureza do problema: isto vai para o
 * log, e log nao e lugar de segredo.
 */
export function describeEmailDeliveryReadiness(env: NodeJS.ProcessEnv): DeliveryProblem[] {
  const problems: DeliveryProblem[] = [];
  const base = httpsProblem(env.EVOLVIA_PUBLIC_BASE_URL, 'EVOLVIA_PUBLIC_BASE_URL');
  if (base) problems.push(base);
  const endpoint = httpsProblem(env.EVOLVIA_EMAIL_DELIVERY_ENDPOINT, 'EVOLVIA_EMAIL_DELIVERY_ENDPOINT');
  if (endpoint) problems.push(endpoint);
  if (missingOrBlank(env.EVOLVIA_EMAIL_DELIVERY_TOKEN)) {
    problems.push({ variable: 'EVOLVIA_EMAIL_DELIVERY_TOKEN', problem: 'ausente' });
  }
  if (missingOrBlank(env.EVOLVIA_EMAIL_FROM)) {
    problems.push({ variable: 'EVOLVIA_EMAIL_FROM', problem: 'ausente' });
  }
  return problems;
}

/**
 * A recuperacao de senha ligada com pepper curto nao recusa: ela sobe com
 * pepper aleatorio por processo, e os limites por identidade e por origem
 * param de valer entre reinicios. Degradacao silenciosa merece aviso proprio.
 */
export function describePasswordRecoveryReadiness(env: NodeJS.ProcessEnv, minPepperLength: number): DeliveryProblem[] {
  if (env.PASSWORD_RECOVERY_ENABLED !== 'true') return [];
  const problems: DeliveryProblem[] = [];
  for (const variable of ['PASSWORD_RECOVERY_IDENTIFIER_PEPPER', 'PASSWORD_RECOVERY_ORIGIN_PEPPER']) {
    const value = env[variable];
    if (missingOrBlank(value)) {
      problems.push({ variable, problem: 'ausente com a recuperacao ligada' });
    } else if (value!.trim().length < minPepperLength) {
      problems.push({ variable, problem: `curto demais; o minimo e ${minPepperLength}` });
    }
  }
  return problems;
}

export function formatDeliveryWarning(problems: DeliveryProblem[]): string {
  return `entrega de e-mail indisponivel: ${problems.map((item) => `${item.variable} ${item.problem}`).join('; ')}`;
}
