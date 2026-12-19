// Disposable CI PostgreSQL only. Unique fixture data is preserved, never deleted.
//
// O ramo RECOVERY e a guarda de titularidade, EXECUTADOS contra o PostgreSQL
// (#571, #740).
//
// POR QUE ESTE ARQUIVO EXISTE
// ---------------------------
// Em 03/12, sobre o HEAD 8417498d, oito mutantes comportamentais foram
// aplicados aos modulos de politica Master. Seis morreram. Dois ficaram VERDES
// nos 92 testes das tres suites puras:
//
//   M3  `IF ident_id <> ${texto(identidade)}` -> `IF ident_id = ...`
//   M7  `'credenciaisRevogadas', ${ehRecuperacao ? 'credenciais' : '0'}` -> `0`
//
// `apps/web/tests/master-titularidade-e-revogacao.test.mjs` fechou os dois —
// mas afirmando TEXTO, porque `montarSql` devolve texto. Eu declarei na #740
// que a prova de EXECUCAO continuava devendo. Este arquivo e essa prova.
//
// E a lacuna era estrutural, nao distracao: `scripts/recuperar-acesso-master
// .policy.mjs` nao existe na develop (conferido no listado de `scripts/` em
// c57aa1e0), entao nenhuma suite ja integrada pode importa-lo. Das que a #740
// acrescenta, so `platform-master-enrollment-abertura.postgres.test.mjs` o
// importa — e sempre com `finalidade: 'BOOTSTRAP'` e sempre com a identidade
// CERTA. Resultado: o ramo RECOVERY nunca tinha rodado no banco, e a
// identidade divergente nunca tinha sido apresentada a ele.
//
// O QUE AQUI E DIFERENTE DO TESTE DE TEXTO
// ----------------------------------------
// Tres propriedades que SO o banco mostra:
//   1. a inversao da guarda de titularidade nao e so "falha o assert": ela
//      ABRE janela no caso que devia recusar e RECUSA o caso legitimo. As duas
//      direcoes sao medidas.
//   2. `AND "revokedAt" IS NULL` na invalidacao de sessao preserva a data de
//      uma sessao revogada ANTES. Em texto isso e um regex; aqui e um
//      timestamp que nao se move.
//   3. o escopo `WHERE "identityId" = ident_id`: a recuperacao de um titular
//      nao toca credencial nem sessao de outro. Nenhuma suite afirmava isso.
//
// Nao sobe a aplicacao, pelo mesmo motivo do arquivo vizinho: o que se mede e
// o bloco SQL e o que o PostgreSQL faz com ele. Rota nenhuma e chamada.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { montarSql } from '../../../scripts/recuperar-acesso-master.policy.mjs';

const prisma = new PrismaClient();
const criados = [];

after(async () => {
  for (const schema of criados) {
    try {
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } catch {
      // Schema orfao em banco descartavel e melhor que derrubar a suite na
      // limpeza e esconder o resultado dos casos.
    }
  }
  await prisma.$disconnect();
});

const NOTA = 'Autorizado pelo fundador, chamado de CI.';
const MARCA = '$evolvia_inscricao_master$';
const GUARDA_TITULARIDADE = 'IF ident_id <> ';

/** Seis tabelas: as cinco do arquivo vizinho mais a de sessao, que o ramo
 *  RECOVERY invalida e que por isso precisa existir no schema isolado. */
const TABELAS = [
  'User',
  'PlatformMasterIdentity',
  'PlatformMasterEnrollmentWindow',
  'PlatformWebAuthnCredential',
  'PlatformMasterSession',
  'PlatformAuditLog',
];

async function schemaIsolado() {
  const nome = `rec_${randomUUID().replaceAll('-', '')}`;
  criados.push(nome);
  await prisma.$executeRawUnsafe(`CREATE SCHEMA "${nome}"`);
  for (const tabela of TABELAS) {
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "${nome}"."${tabela}" (LIKE public."${tabela}" INCLUDING ALL)`,
    );
  }
  return nome;
}

const idEstiloCuid = () => `c${randomUUID().replaceAll('-', '').slice(0, 24)}`;

/**
 * Titular com identidade, no schema isolado.
 *
 * `"updatedAt"` de `User` e explicito porque e `@updatedAt` no Prisma —
 * preenchido pelo CLIENTE, coluna `NOT NULL` sem default. `id` de
 * `PlatformMasterIdentity`, de `PlatformWebAuthnCredential` e de
 * `PlatformMasterSession` tem a mesma armadilha: `@default(cuid())` tambem e
 * do cliente, entao o INSERT cru e obrigado a fornecer.
 */
async function titular(schema, { status = 'ACTIVE' } = {}) {
  const userId = idEstiloCuid();
  const identityId = idEstiloCuid();
  const email = `rec-${randomUUID()}@evolvia-ci.local`;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "${schema}"."User" ("id", "name", "email", "passwordHash", "emailVerifiedAt", "updatedAt")
     VALUES ('${userId}', 'REC titular', '${email}', 'fixture', now(), now())`,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "${schema}"."PlatformMasterIdentity" ("id", "userId", "role", "status", "provisionedByNote")
     VALUES ('${identityId}', '${userId}', 'OWNER', '${status}', 'Fixture de CI (OWNER).')`,
  );
  return { userId, identityId, email };
}

async function comCredencial(schema, identityId, rotulo) {
  const id = idEstiloCuid();
  await prisma.$executeRawUnsafe(
    `INSERT INTO "${schema}"."PlatformWebAuthnCredential"
       ("id", "identityId", "credentialId", "publicKey", "label")
     VALUES ('${id}', '${identityId}', 'cred-${randomUUID()}', 'chave-fixture', '${rotulo}')`,
  );
  return id;
}

/** Sessao viva, ou ja revogada num instante conhecido do passado. */
async function comSessao(schema, identityId, { revogadaEm = null } = {}) {
  const id = idEstiloCuid();
  const revokedAt = revogadaEm === null ? 'NULL' : `timestamptz '${revogadaEm}'`;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "${schema}"."PlatformMasterSession"
       ("id", "identityId", "tokenHash", "secondFactorAt", "expiresAt", "revokedAt")
     VALUES ('${id}', '${identityId}', '${randomBytes(32).toString('hex')}',
             now(), now() + interval '1 hour', ${revokedAt})`,
  );
  return id;
}

/** So o bloco `DO`: a transacao fica com o Prisma, que e quem a abre aqui. */
function blocoDo(sql) {
  const inicio = sql.indexOf(`DO ${MARCA}`);
  const fim = sql.lastIndexOf(`${MARCA};`);
  assert.ok(inicio >= 0 && fim > inicio, 'o SQL gerado mudou de forma: nao achei o bloco DO');
  return sql.slice(inicio, fim + `${MARCA};`.length);
}

/** O mutante M3, aplicado de proposito — mesmo idioma de
 *  `semGuardaDeJanelaUnica` no arquivo vizinho. */
function comGuardaDeTitularidadeInvertida(sql) {
  assert.ok(sql.includes(GUARDA_TITULARIDADE), 'a guarda nao esta no SQL gerado: nao ha o que inverter');
  const novo = sql.replace(GUARDA_TITULARIDADE, 'IF ident_id = ');
  assert.notEqual(novo, sql, 'a inversao nao foi aplicada: o caso mediria o SQL original');
  return novo;
}

function sqlDe(finalidade, { email, identidade, minutos = 15 }) {
  return montarSql({
    finalidade,
    email,
    identidade,
    nota: NOTA,
    correlacao: randomUUID(),
    minutos,
    segredo: randomBytes(32).toString('base64url'),
  });
}

function executar(schema, sql) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
    await tx.$executeRawUnsafe(blocoDo(sql));
  }, { timeout: 20_000, maxWait: 20_000 });
}

const umInteiro = async (sql) => Number((await prisma.$queryRawUnsafe(sql))[0].total);

const credenciais = (schema, identityId) => umInteiro(
  `SELECT count(*)::int AS total FROM "${schema}"."PlatformWebAuthnCredential"
    WHERE "identityId" = '${identityId}'`,
);
const sessoesVivas = (schema, identityId) => umInteiro(
  `SELECT count(*)::int AS total FROM "${schema}"."PlatformMasterSession"
    WHERE "identityId" = '${identityId}' AND "revokedAt" IS NULL`,
);
const janelas = (schema, identityId) => umInteiro(
  `SELECT count(*)::int AS total FROM "${schema}"."PlatformMasterEnrollmentWindow"
    WHERE "identityId" = '${identityId}'`,
);

const revokedAtDe = async (schema, sessionId) => {
  const linhas = await prisma.$queryRawUnsafe(
    `SELECT "revokedAt" FROM "${schema}"."PlatformMasterSession" WHERE "id" = '${sessionId}'`,
  );
  return linhas[0].revokedAt;
};

const trilha = async (schema, acao) => {
  const linhas = await prisma.$queryRawUnsafe(
    `SELECT "changes"->>'credenciaisRevogadas' AS revogadas,
            "changes"->>'identityId'          AS identidade
       FROM "${schema}"."PlatformAuditLog" WHERE "action" = '${acao}'`,
  );
  return linhas;
};

// ---------------------------------------------------------------------------
// Titularidade — M3 em comportamento, nas duas direcoes
// ---------------------------------------------------------------------------

test('identidade que nao pertence ao e-mail e RECUSADA pelo banco, e nada muda', async () => {
  const schema = await schemaIsolado();
  const a = await titular(schema);
  const b = await titular(schema);

  const sql = sqlDe('BOOTSTRAP', { email: a.email, identidade: b.identityId });
  await assert.rejects(() => executar(schema, sql), /nao pertence a este e-mail/iu);

  // E a recusa e total: o bloco e uma transacao, entao nem janela nem trilha.
  assert.equal(await janelas(schema, a.identityId), 0, 'abriu janela para A');
  assert.equal(await janelas(schema, b.identityId), 0, 'abriu janela para B');
  assert.deepEqual(await trilha(schema, 'bootstrap_autenticador_master'), []);
});

test('MUTANTE M3: com a guarda invertida o banco ACEITA a divergente e RECUSA a legitima', async () => {
  // Esta e a diferenca entre afirmar texto e executar. O mutante M3 nao
  // "quebra um assert": ele inverte o controle nas duas direcoes, e as duas
  // sao visiveis aqui. Era isto que os 92 testes puros nao viam.
  const schema = await schemaIsolado();
  const a = await titular(schema);
  const b = await titular(schema);

  // Direcao perigosa: identidade de B apresentada com o e-mail de A passa, e
  // deixa janela aberta para a identidade que o operador NAO nomeou.
  const divergente = comGuardaDeTitularidadeInvertida(
    sqlDe('BOOTSTRAP', { email: a.email, identidade: b.identityId }),
  );
  await executar(schema, divergente);
  assert.equal(
    await janelas(schema, a.identityId), 1,
    'com a guarda invertida, a abertura divergente deveria ter passado — se nao passou, '
    + 'a inversao nao e o que bloqueia, e a conclusao sobre M3 precisa ser revista',
  );

  // Direcao de disponibilidade: o caso CERTO passa a ser recusado.
  const legitima = comGuardaDeTitularidadeInvertida(
    sqlDe('BOOTSTRAP', { email: b.email, identidade: b.identityId }),
  );
  await assert.rejects(() => executar(schema, legitima), /nao pertence a este e-mail/iu);
});

// ---------------------------------------------------------------------------
// RECOVERY — revogacao efetiva, escopo e auditoria
// ---------------------------------------------------------------------------

test('RECOVERY apaga os autenticadores, invalida as sessoes vivas e registra a contagem REAL', async () => {
  const schema = await schemaIsolado();
  const alvo = await titular(schema);
  const vizinho = await titular(schema);

  await comCredencial(schema, alvo.identityId, 'chave 1');
  await comCredencial(schema, alvo.identityId, 'chave 2');
  const viva1 = await comSessao(schema, alvo.identityId);
  const viva2 = await comSessao(schema, alvo.identityId);
  const jaRevogada = await comSessao(schema, alvo.identityId, { revogadaEm: '2020-01-01T00:00:00Z' });

  await comCredencial(schema, vizinho.identityId, 'chave do vizinho');
  const sessaoDoVizinho = await comSessao(schema, vizinho.identityId);

  const antes = await revokedAtDe(schema, jaRevogada);

  await executar(schema, sqlDe('RECOVERY', { email: alvo.email, identidade: alvo.identityId }));

  assert.equal(await credenciais(schema, alvo.identityId), 0, 'autenticador sobreviveu a recuperacao');
  assert.equal(await sessoesVivas(schema, alvo.identityId), 0, 'sessao viva sobreviveu a recuperacao');
  assert.ok(await revokedAtDe(schema, viva1), 'viva1 sem revokedAt');
  assert.ok(await revokedAtDe(schema, viva2), 'viva2 sem revokedAt');

  // O filtro `AND "revokedAt" IS NULL`: a data de uma sessao revogada ANTES
  // nao se move. Em texto isto era um regex; aqui e um timestamp.
  assert.deepEqual(
    await revokedAtDe(schema, jaRevogada), antes,
    'a data de revogacao de uma sessao ja revogada foi reescrita: o filtro IS NULL saiu, '
    + 'e com ele a verdade sobre QUANDO aquela sessao caiu',
  );

  // Escopo: o vizinho nao foi tocado. Nenhuma suite afirmava isto.
  assert.equal(await credenciais(schema, vizinho.identityId), 1, 'recuperacao vazou para outro titular');
  assert.equal(await sessoesVivas(schema, vizinho.identityId), 1, 'sessao de outro titular foi derrubada');
  assert.equal(await revokedAtDe(schema, sessaoDoVizinho), null);

  // M7 em comportamento: a trilha e o UNICO registro de quantas credenciais
  // existiam, porque o DELETE nao deixa rastro na tabela.
  const linhas = await trilha(schema, 'recuperar_acesso_master');
  assert.equal(linhas.length, 1, 'a trilha de recuperacao nao foi gravada uma vez');
  assert.equal(
    linhas[0].revogadas, '2',
    'a trilha nao registrou 2 credenciais revogadas. As credenciais foram apagadas com DELETE: '
    + 'se a contagem aqui nao for a real, a destruicao fica inauditavel',
  );
  assert.equal(linhas[0].identidade, alvo.identityId);
  assert.equal(await janelas(schema, alvo.identityId), 1, 'a janela de recuperacao nao foi aberta');
});

test('RECOVERY sem autenticador e recusado: recuperacao nao e bootstrap disfarcado', async () => {
  const schema = await schemaIsolado();
  const alvo = await titular(schema);
  await assert.rejects(
    () => executar(schema, sqlDe('RECOVERY', { email: alvo.email, identidade: alvo.identityId })),
    /nao possui autenticador/iu,
  );
  assert.equal(await janelas(schema, alvo.identityId), 0);
});

test('BOOTSTRAP com autenticador existente e recusado, e NAO destroi o que existe', async () => {
  const schema = await schemaIsolado();
  const alvo = await titular(schema);
  await comCredencial(schema, alvo.identityId, 'chave em uso');
  const viva = await comSessao(schema, alvo.identityId);

  await assert.rejects(
    () => executar(schema, sqlDe('BOOTSTRAP', { email: alvo.email, identidade: alvo.identityId })),
    /ja possui/iu,
  );

  // O lado nao destrutivo do bootstrap, medido: a recusa nao custa acesso.
  assert.equal(await credenciais(schema, alvo.identityId), 1, 'bootstrap recusado apagou credencial');
  assert.equal(await sessoesVivas(schema, alvo.identityId), 1, 'bootstrap recusado derrubou sessao');
  assert.equal(await revokedAtDe(schema, viva), null);
  assert.equal(await janelas(schema, alvo.identityId), 0);
});

test('identidade SUSPENDED e recusada mesmo com autenticador para revogar', async () => {
  const schema = await schemaIsolado();
  const alvo = await titular(schema, { status: 'SUSPENDED' });
  await comCredencial(schema, alvo.identityId, 'chave de identidade suspensa');

  await assert.rejects(
    () => executar(schema, sqlDe('RECOVERY', { email: alvo.email, identidade: alvo.identityId })),
    /SUSPENDED/u,
  );
  assert.equal(await credenciais(schema, alvo.identityId), 1, 'recusa por status apagou credencial');
  assert.equal(await janelas(schema, alvo.identityId), 0);
});
