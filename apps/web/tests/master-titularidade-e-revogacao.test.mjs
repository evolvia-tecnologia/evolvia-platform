/**
 * Guardas de titularidade, revogacao e auditoria da inscricao Master (#740).
 *
 * POR QUE ESTE ARQUIVO EXISTE
 * ---------------------------
 * `scripts/recuperar-acesso-master.test.mjs` prova muita coisa sobre
 * `montarSql`, mas prova duas delas pela PRESENCA DA FRASE, nao pela logica.
 * Medido por mutacao comportamental em 03/12 sobre o HEAD 8417498d da #740,
 * com md5 conferido antes de cada mutante e restauracao conferida depois.
 * Dois mutantes ficaram VERDES nos 92 testes das tres suites puras de
 * politica Master — provisionar, recuperar e revogar — que e exatamente o
 * conjunto que o arnes de mutacao executou.
 *
 * CORRECAO: a primeira versao deste cabecalho, e os commits 9aa1019d e
 * bf082f97, dizem "119 testes puros". O numero estava errado. 119 era a
 * contagem de uma invocacao MAIOR, que incluia proxy-de-borda.test.mjs e o
 * arquivo que depende de @nestjs e falha sem node_modules. Os mutantes
 * rodaram contra 92. Recontado com `node --test` nos tres arquivos, nao
 * estimado. A conclusao nao muda — M3 e M7 sobreviveram as suites que
 * cobrem esses modulos — mas numero publicado errado se corrige, nao se
 * explica.
 *
 *   M3  `IF ident_id <> ${texto(identidade)}` -> `IF ident_id = ...`
 *       A guarda que o proprio comentario do codigo chama de "e esta guarda
 *       que impede transferencia de titularidade" passa a disparar justamente
 *       quando a identidade PERTENCE ao e-mail, e a deixar passar quando NAO
 *       pertence. A suite nao notou porque `scripts/recuperar-acesso-master
 *       .test.mjs:190` afirma `sql.includes('nao transfere titularidade')` —
 *       o texto da EXCECAO, que o mutante preserva intacto.
 *
 *   M7  `'credenciaisRevogadas', ${ehRecuperacao ? 'credenciais' : '0'}`
 *       -> `0` fixo. Em RECOVERY as credenciais sao APAGADAS com DELETE,
 *       porque `PlatformWebAuthnCredential` nao tem `revokedAt`. A trilha e o
 *       UNICO registro de quantas eram — o proprio codigo diz isso: "DELETE
 *       porque a tabela nao tem revokedAt; a trilha abaixo guarda quantos
 *       eram." Com o mutante, a destruicao acontece e a trilha registra zero.
 *
 * Nenhuma suite de `tests-postgres` cobre os dois casos, e a razao e
 * estrutural, nao so empirica: `scripts/recuperar-acesso-master.policy.mjs`
 * NAO existe na develop (conferido no listado de `scripts/` em c57aa1e0),
 * entao nenhuma suite ja integrada pode importa-lo. Das cinco suites que a
 * #740 acrescenta, so `platform-master-enrollment-abertura.postgres.test.mjs`
 * o importa — e ela passa sempre `titular.identityId`, a identidade CERTA, e
 * sempre `finalidade: 'BOOTSTRAP'`. Logo o ramo RECOVERY nunca e executado
 * contra o PostgreSQL e a identidade divergente nunca e apresentada.
 *
 * O QUE ESTE ARQUIVO NAO E
 * ------------------------
 * Nao e prova de comportamento no banco. `montarSql` devolve TEXTO, e aqui se
 * afirma o texto. A prova de execucao do ramo RECOVERY contra o PostgreSQL
 * continua devendo, e esta registrada como pendencia na #740 — nao a declaro
 * coberta por este arquivo.
 *
 * Nao altero `scripts/recuperar-acesso-master.test.mjs`: as asserticoes de la
 * sao corretas no que afirmam, e enfraquecer ou reescrever a suite de outro
 * autor para acomodar um achado meu seria mascarar o achado. Este arquivo
 * acrescenta; nao substitui.
 *
 * POR QUE MORA EM `apps/web/tests/`, E NAO EM `apps/api/tests/`
 * -----------------------------------------------------------
 * Primeiro commit (9aa1019d) colocou este arquivo em `apps/api/tests/` e
 * QUEBROU o CI: `Build ARM64 — API`, `Build ARM64` e `Migration e integracao`
 * falharam. O erro foi meu e a licao fica aqui escrita.
 *
 * `apps/api/tests/*.test.mjs` roda em DOIS lugares, nao em um:
 *   1. no job de qualidade, com `working-directory: apps/api`, na raiz do
 *      repositorio — onde `scripts/` existe. Esse passou.
 *   2. DENTRO da imagem Docker da API, que tem contexto `./apps/api` e faz
 *      `COPY tests ./tests` seguido de `RUN npm run test:unit`. Ali o WORKDIR
 *      e `/app` e `../../../scripts/` aponta para `/scripts/`, que NAO existe
 *      na imagem. ERR_MODULE_NOT_FOUND, e a imagem nao constroi.
 *
 * Eu conferi o glob (1) e nao conferi o Dockerfile (2). Conferir metade e o
 * mesmo que nao conferir.
 *
 * `apps/web/Dockerfile` nao executa `test:unit` — so typecheck e build — e o
 * `test:unit` de `apps/web` tambem e glob. Por isso um teste que importa de
 * `scripts/` cabe aqui e nao cabe la; `apps/web/tests/proxy-de-borda.test.mjs`
 * ja faz exatamente isso e esta verde. A familia `scripts/*.test.mjs` e listada
 * linha a linha no workflow e NAO tem glob, e eu nao tenho autorizacao para
 * editar o workflow — por isso o arquivo nao mora la, que seria o lugar obvio.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { montarSql } from '../../../scripts/recuperar-acesso-master.policy.mjs';

const IDENTIDADE = 'cmasteridentidade000000001';
const EMAIL = 'titular@evolvia-ci.local';
const NOTA = 'Autorizado pelo fundador em 25/11, chamado CH-1.';

const sqlDe = (finalidade, extra = {}) => montarSql({
  finalidade,
  email: EMAIL,
  identidade: IDENTIDADE,
  nota: NOTA,
  correlacao: 'ch-1',
  minutos: 15,
  segredo: randomBytes(32).toString('base64url'),
  ...extra,
});

const DELETE_CREDENCIAL = 'DELETE FROM "PlatformWebAuthnCredential" WHERE "identityId" = ident_id;';
const UPDATE_SESSAO = 'UPDATE "PlatformMasterSession"';

// ------------------------------------------- titularidade (mutante M3)

test('a guarda de titularidade compara por DIFERENCA, e nao por igualdade', () => {
  for (const finalidade of ['BOOTSTRAP', 'RECOVERY']) {
    const sql = sqlDe(finalidade);

    // O operador, nao a frase. Era exatamente isto que o mutante M3 trocava.
    assert.ok(
      sql.includes(`IF ident_id <> '${IDENTIDADE}' THEN`),
      `${finalidade}: a comparacao de titularidade nao esta na forma "IF ident_id <> '<identidade>' THEN". `
      + 'Se o operador virou "=", a excecao passa a disparar quando a identidade PERTENCE ao e-mail, '
      + 'e a inscricao passa a ser aberta quando NAO pertence — transferencia de titularidade por via indireta.',
    );

    // E a forma invertida nao pode existir em lugar nenhum do bloco.
    assert.ok(
      !/IF\s+ident_id\s+=\s/u.test(sql),
      `${finalidade}: existe uma comparacao "IF ident_id = " no bloco. A guarda e por diferenca; `
      + 'igualdade aqui inverte o sentido do controle.',
    );
  }
});

test('a titularidade e conferida ANTES de qualquer efeito destrutivo', () => {
  const sql = sqlDe('RECOVERY');
  const guarda = sql.indexOf(`IF ident_id <> '${IDENTIDADE}' THEN`);
  const apaga = sql.indexOf(DELETE_CREDENCIAL);
  const revoga = sql.indexOf(UPDATE_SESSAO);

  assert.ok(guarda >= 0, 'guarda de titularidade ausente');
  assert.ok(apaga >= 0, 'DELETE de credencial ausente no ramo RECOVERY');
  assert.ok(revoga >= 0, 'invalidacao de sessao ausente no ramo RECOVERY');
  assert.ok(
    guarda < apaga && guarda < revoga,
    'a guarda de titularidade aparece DEPOIS do efeito destrutivo. Mesmo com RAISE desfazendo a '
    + 'transacao, a ordem documentada e conferir a quem a identidade pertence antes de apagar '
    + 'autenticador ou derrubar sessao.',
  );
});

test('identidade fora do formato e RECUSADA antes de virar literal SQL', () => {
  // Escrevi este caso esperando que `texto()` dobrasse a aspa e o literal
  // aguentasse. Ele falhou, e o codigo estava certo: `digestDaInscricao`
  // valida o formato da identidade ANTES de qualquer montagem, porque o
  // digest tem de ligar segredo a identidade. Recusar vale mais que escapar,
  // e e isto que a suite passa a fixar — nao a minha suposicao inicial.
  assert.throws(
    () => sqlDe('BOOTSTRAP', { identidade: "ident'; DROP TABLE \"User\"; --" }),
    /identidade/iu,
    'identidade com aspa e ponto-e-virgula foi aceita: ou o formato deixou de ser validado, '
    + 'ou a validacao saiu de antes da montagem do SQL.',
  );
  assert.throws(() => sqlDe('BOOTSTRAP', { identidade: '' }), /identidade/iu, 'identidade vazia aceita');
  assert.throws(() => sqlDe('BOOTSTRAP', { identidade: 'a'.repeat(65) }), /identidade/iu, 'identidade acima de 64 aceita');
});

test('texto livre com aspa simples e escapado por dobra, nao recusado', () => {
  // A nota e campo livre: aqui o controle e escapar, nao recusar. Se esta
  // dobra sair, a nota do operador fecha o literal e o resto vira comando.
  const sql = sqlDe('BOOTSTRAP', { nota: "Autorizado pelo fundador d'Evolvia; chamado CH-1." });
  assert.ok(
    sql.includes("'Autorizado pelo fundador d''Evolvia; chamado CH-1.'"),
    'a aspa simples da nota nao foi dobrada: o literal fecha cedo e o texto seguinte vira comando.',
  );
});

// ------------------------------- revogacao por finalidade (M1, M2, M8)

test('RECOVERY revoga autenticador e sessao; BOOTSTRAP nao toca em nenhum dos dois', () => {
  const recuperacao = sqlDe('RECOVERY');
  const bootstrap = sqlDe('BOOTSTRAP');

  assert.ok(recuperacao.includes(DELETE_CREDENCIAL), 'RECOVERY sem DELETE de credencial WebAuthn');
  assert.ok(recuperacao.includes(UPDATE_SESSAO), 'RECOVERY sem invalidacao de sessao');

  // O lado negativo, que nenhuma suite afirmava: bootstrap e NAO destrutivo.
  assert.ok(
    !bootstrap.includes(DELETE_CREDENCIAL),
    'BOOTSTRAP apaga credencial WebAuthn. Bootstrap autoriza registro de um primeiro autenticador; '
    + 'se ele tambem apagar, "abrir primeiro acesso" passa a destruir acesso existente.',
  );
  assert.ok(
    !bootstrap.includes(UPDATE_SESSAO),
    'BOOTSTRAP derruba sessao Master. Abrir janela de primeiro acesso nao e motivo para expulsar '
    + 'quem esta autenticado.',
  );
});

test('a sessao e INVALIDADA por UPDATE, nunca apagada, e so a que ainda vale', () => {
  const sql = sqlDe('RECOVERY');

  assert.ok(
    !/DELETE\s+FROM\s+"PlatformMasterSession"/u.test(sql),
    'ha DELETE em "PlatformMasterSession". A tabela TEM revokedAt e lerSessao o honra: apagar a '
    + 'linha destroi a trilha de que aquela sessao existiu e foi derrubada.',
  );
  assert.ok(
    /UPDATE\s+"PlatformMasterSession"\s+SET\s+"revokedAt"\s*=\s*timezone\('utc',\s*now\(\)\)\s+WHERE\s+"identityId"\s*=\s*ident_id\s+AND\s+"revokedAt"\s+IS\s+NULL;/u.test(sql),
    'a invalidacao de sessao nao esta na forma esperada: UPDATE ... SET "revokedAt" = agora em UTC '
    + 'WHERE "identityId" = ident_id AND "revokedAt" IS NULL. O filtro IS NULL e o que evita '
    + 'reescrever a data de uma sessao ja revogada antes, falseando quando ela caiu.',
  );
});

// ------------------------------------------------ auditoria (mutante M7)

test('a trilha registra o numero REAL de credenciais revogadas, por finalidade', () => {
  const recuperacao = sqlDe('RECOVERY');
  const bootstrap = sqlDe('BOOTSTRAP');

  // Era exatamente isto que o mutante M7 fixava em zero.
  assert.ok(
    recuperacao.includes("'credenciaisRevogadas', credenciais"),
    'em RECOVERY a trilha nao grava a contagem real (`credenciais`). As credenciais sao apagadas com '
    + 'DELETE porque a tabela nao tem revokedAt, portanto a trilha e o UNICO registro de quantas '
    + 'eram: valor fixo aqui torna a destruicao inauditavel.',
  );
  assert.ok(
    bootstrap.includes("'credenciaisRevogadas', 0"),
    'em BOOTSTRAP a trilha deveria gravar 0: nada foi revogado.',
  );
  assert.ok(
    !bootstrap.includes("'credenciaisRevogadas', credenciais"),
    'BOOTSTRAP grava a contagem de credenciais como se as tivesse revogado.',
  );
});

test('a acao registrada na trilha distingue recuperacao de bootstrap', () => {
  assert.ok(sqlDe('RECOVERY').includes("'recuperar_acesso_master'"), 'acao de RECOVERY errada na trilha');
  assert.ok(sqlDe('BOOTSTRAP').includes("'bootstrap_autenticador_master'"), 'acao de BOOTSTRAP errada na trilha');
  assert.ok(
    !sqlDe('BOOTSTRAP').includes("'recuperar_acesso_master'"),
    'bootstrap se registra como recuperacao: a trilha deixaria de distinguir abrir primeiro acesso '
    + 'de revogar autenticador.',
  );
});

// --------------------------------------------- a trilha e o ultimo INSERT

test('o INSERT da trilha e o ultimo efeito do bloco', () => {
  const sql = sqlDe('RECOVERY');
  const trilha = sql.indexOf('INSERT INTO "PlatformAuditLog"');
  const janela = sql.indexOf('INSERT INTO "PlatformMasterEnrollmentWindow"');

  assert.ok(trilha >= 0 && janela >= 0, 'faltam os INSERTs de janela ou de trilha');
  assert.ok(
    janela < trilha,
    'a trilha e gravada antes da janela. A decisao da #665 e que mudanca privilegiada sem auditoria '
    + 'e desfeita: com a trilha por ultimo, se ela falhar o bloco inteiro cai e a janela nao fica.',
  );
  assert.ok(
    sql.lastIndexOf('INSERT INTO') === trilha,
    'existe INSERT depois da trilha: a falha dele deixaria efeito gravado fora da auditoria.',
  );
});
