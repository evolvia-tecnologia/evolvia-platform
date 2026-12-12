// Disposable CI PostgreSQL only. Unique fixture data is preserved, never deleted.
//
// `Event.status` de evento terminal, lido DURANTE a moderação.
//
// É o teste que cliente falso não dá. O defeito original não era de cálculo — o
// plano sempre soube o status certo — era de ESCRITA: `aplicarPlano` mandava
// `Event.status = SUSPENDED` por cima de `FINISHED`, e a fotografia só devolvia
// na liberação. Durante toda a investigação o evento deixava de constar como
// encerrado. Quem responde se a coluna ficou intacta é o banco, lido entre as
// ações.
//
// A decisão arquitetural de 12/12/2026 (fundador) generalizou a exceção: a
// moderação NÃO escreve `Event.status` em caso nenhum. O que este arquivo mede
// deixou de ser "a exceção terminal funciona" e passou a ser "a coluna fica
// intacta e a restrição existe de todo modo" — contra o banco, não contra um
// cliente falso.
//
// O CONTROLE POSITIVO mudou de forma junto, e por um motivo que o autor
// anterior deixou escrito aqui: sem controle, a suíte passaria se alguém
// simplesmente desligasse a moderação, e "suspender não faz nada" é pior que o
// defeito corrigido. O controle agora é o certo para este desenho — depois de
// suspender, `podeOperar` RECUSA inscrição, pagamento, divulgação e balcão,
// lendo a linha do banco, com `Event.status` intacto.
//
// Cada momento é um `findUnique` NOVO. Reaproveitar o objeto da leitura anterior
// provaria a minha variável, não a coluna.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
// De `dist`, e NÃO de `src`: a workflow monta apenas `apps/api/tests-postgres`
// em `/app/tests-postgres`, e a imagem da API carrega `dist`, não `src`. Um
// import `../src/...` resolve para `/app/src/...`, que não existe no contêiner,
// e derruba o arquivo inteiro antes do primeiro caso. Era o desvio deste
// arquivo: os demais de `tests-postgres` sempre importaram de `dist`.
import { decidirModeracao } from '../dist/platform-moderation-policy.js';
import { podeOperar } from '../dist/platform-moderation-enforcement.js';
import { aplicarPlano, planejarGravacao } from '../dist/platform-moderation-transaction.js';

const prisma = new PrismaClient();
after(() => prisma.$disconnect());

const MOTIVO = 'Denúncia confirmada pela auditoria interna da plataforma.';
const CLASSIFICACAO = 'VIOLACAO_DE_REGRA';
const ATOR = 'master-ator';
const APROVADOR = 'master-aprovador';

/**
 * Fixture próprio: `master-fixtures.mjs` vive na branch da #675 e não existe
 * nesta. Campos obrigatórios conferidos contra o schema, não presumidos.
 */
async function eventoCom(status) {
  const chave = randomUUID();
  const dono = await prisma.user.create({
    data: { name: 'MOD dono', email: `moderacao-${chave}@evolvia-ci.local`, passwordHash: 'fixture' },
  });
  const org = await prisma.organization.create({
    data: { name: `MOD org ${chave}`, slug: `mod-org-${chave}`, createdById: dono.id },
  });
  const evento = await prisma.event.create({
    data: {
      ownerId: dono.id,
      organizationId: org.id,
      name: `MOD evento ${status}`,
      slug: `mod-evento-${chave}`,
      eventType: 'Congresso',
      format: 'IN_PERSON',
      registrationMode: 'FREE',
      status,
    },
  });
  return { dono, org, evento };
}

/** O status como está no banco AGORA. Sempre uma leitura nova. */
async function statusNoBanco(eventId) {
  const linha = await prisma.event.findUnique({ where: { id: eventId }, select: { status: true } });
  return linha === null ? null : String(linha.status);
}

const moderacaoNoBanco = (eventId) => prisma.platformEventModeration.findUnique({
  where: { eventId },
  select: { state: true, previousState: true },
});

const trilhaNoBanco = (eventId) => prisma.platformEventModerationEvent.findMany({
  where: { eventId },
  select: { action: true, eventStatusObserved: true },
  orderBy: { occurredAt: 'asc' },
});

/**
 * Roda uma ação de moderação pelo caminho real: política, plano e transação.
 *
 * O status e a linha atual são LIDOS do banco, como o serviço fará — passar o
 * que o teste acha que está lá esconderia justamente o defeito que isto mede.
 */
async function moderar(contexto, acao, extra = {}) {
  const { evento, org } = contexto;
  const statusAtual = await statusNoBanco(evento.id);
  const linha = await moderacaoNoBanco(evento.id);

  const veredito = decidirModeracao({
    acao,
    estadoAtual: linha?.state ?? 'ATIVO',
    estadoAnterior: linha?.previousState ?? null,
    statusDoEvento: statusAtual,
    ehMaster: true,
    atorUserId: ATOR,
    classificacao: CLASSIFICACAO,
    motivo: MOTIVO,
    referenciaDoCaso: 'CASO-2026-PG',
    permitirSemSuspensaoPrevia: true,
    segundaAprovacaoPor: APROVADOR,
    ...extra,
  });
  assert.equal(veredito.permitido, true, `${acao} recusado pela política: ${veredito.motivo}`);

  const plano = planejarGravacao({
    eventId: evento.id,
    organizationId: org.id,
    acao,
    veredito,
    classificacao: CLASSIFICACAO,
    linhaAtual: linha,
    statusDoEvento: statusAtual,
    atorUserId: ATOR,
    segundaAprovacaoPor: APROVADOR,
    correlationId: `pg-${randomUUID()}`.slice(0, 64),
  });
  assert.equal(plano.gravar, true, `${acao} não gravaria: ${plano.motivo}`);

  await prisma.$transaction((tx) => aplicarPlano(tx, plano));
  return plano;
}

for (const terminal of ['FINISHED', 'CANCELLED']) {
  test(`${terminal}: suspender e liberar nunca tocam Event.status`, { timeout: 120000 }, async () => {
    const c = await eventoCom(terminal);

    // ANTES
    assert.equal(await statusNoBanco(c.evento.id), terminal, 'a fixture não nasceu no estado terminal');

    await moderar(c, 'suspender');

    // DURANTE — esta é a leitura que o Work pediu, e a que o defeito reprovava.
    assert.equal(
      await statusNoBanco(c.evento.id), terminal,
      `o evento deixou de constar como ${terminal} durante a moderação`,
    );

    // A restrição existe — só mora na linha de moderação, não no status.
    const suspenso = await moderacaoNoBanco(c.evento.id);
    assert.equal(suspenso.state, 'SUSPENSO', 'a restrição administrativa não foi registrada');
    assert.equal(
      podeOperar(suspenso, 'nova_inscricao').permitido, false,
      'o evento está marcado como suspenso e a guarda não barra: a restrição existe só no papel',
    );

    await moderar(c, 'liberar');

    // DEPOIS
    assert.equal(
      await statusNoBanco(c.evento.id), terminal,
      `liberar reabriu o evento: ${terminal} não pode virar outra coisa`,
    );
    const liberado = await moderacaoNoBanco(c.evento.id);
    assert.equal(liberado.state, 'ATIVO');
    assert.equal(podeOperar(liberado, 'nova_inscricao').permitido, true, 'liberar não devolveu a operação');

    // A trilha conta a história sem mentir sobre o ciclo de vida.
    const trilha = await trilhaNoBanco(c.evento.id);
    assert.deepEqual(trilha.map((l) => String(l.action)), ['SUSPENDER', 'LIBERAR']);
    for (const linha of trilha) {
      assert.equal(
        String(linha.eventStatusObserved), terminal,
        'a trilha precisa registrar que o evento já estava encerrado quando foi moderado',
      );
    }
  });

  test(`${terminal}: remover e restaurar nunca tocam Event.status`, { timeout: 120000 }, async () => {
    const c = await eventoCom(terminal);
    assert.equal(await statusNoBanco(c.evento.id), terminal);

    await moderar(c, 'suspender');
    assert.equal(await statusNoBanco(c.evento.id), terminal, 'após suspender');

    await moderar(c, 'remover');
    assert.equal(await statusNoBanco(c.evento.id), terminal, 'após remover');
    const removido = await moderacaoNoBanco(c.evento.id);
    assert.equal(removido.state, 'REMOVIDO');
    assert.equal(removido.previousState, 'SUSPENSO', 'a restauração precisa saber de onde voltar');
    assert.equal(
      podeOperar(removido, 'listagem_publica').permitido, false,
      'evento removido tem de sair da listagem pública; só o estado de moderação pode fazer isso agora',
    );

    await moderar(c, 'restaurar');
    assert.equal(
      await statusNoBanco(c.evento.id), terminal,
      `restaurar reabriu o evento: ${terminal} não pode virar outra coisa`,
    );
    const restaurado = await moderacaoNoBanco(c.evento.id);
    assert.equal(restaurado.state, 'SUSPENSO', 'restaurar devolve ao estado anterior, não a ATIVO');
    assert.equal(restaurado.previousState, null, 'sair de REMOVIDO sem limpar faria uma remoção futura herdar o anterior');
  });
}

test('CONTROLE POSITIVO: a suspensão BARRA de verdade, com Event.status intacto', { timeout: 120000 }, async () => {
  // Este caso existe pela razão que o autor anterior escreveu aqui: sem
  // controle, a suíte passaria se alguém simplesmente desligasse a moderação, e
  // "suspender não faz nada" é um defeito pior que o corrigido.
  //
  // A forma do controle mudou com a decisão de 12/12/2026, porque o que prova
  // que a suspensão vale mudou de lugar: não é mais `Event.status`, é a guarda.
  // Então o controle lê a linha DO BANCO e exige que ela barre.
  const c = await eventoCom('PUBLISHED');
  assert.equal(await statusNoBanco(c.evento.id), 'PUBLISHED');

  await moderar(c, 'suspender');
  assert.equal(
    await statusNoBanco(c.evento.id), 'PUBLISHED',
    'a moderação reescreveu o ciclo de vida do evento, que agora é só do organizador',
  );

  const suspenso = await moderacaoNoBanco(c.evento.id);
  assert.equal(suspenso.state, 'SUSPENSO');
  for (const operacao of ['nova_inscricao', 'novo_pagamento', 'divulgacao_publica', 'acesso_operacional']) {
    assert.equal(
      podeOperar(suspenso, operacao).permitido, false,
      `evento suspenso e ${operacao} segue liberada: a suspensão não está barrando nada`,
    );
  }
  // O que a suspensão PRESERVA, e é metade da razão da decisão: o evento
  // continua listável e, por não ter mudado de status, as rotas que exigem
  // PUBLISHED — área do participante, leitura de cobrança, reembolso —
  // continuam alcançáveis.
  assert.equal(podeOperar(suspenso, 'listagem_publica').permitido, true);
  assert.equal(podeOperar(suspenso, 'leitura_administrativa').permitido, true);
  assert.equal(podeOperar(suspenso, 'historico_e_auditoria').permitido, true);

  await moderar(c, 'liberar');
  assert.equal(await statusNoBanco(c.evento.id), 'PUBLISHED');
  const liberado = await moderacaoNoBanco(c.evento.id);
  for (const operacao of ['nova_inscricao', 'novo_pagamento', 'divulgacao_publica', 'acesso_operacional']) {
    assert.equal(podeOperar(liberado, operacao).permitido, true, `liberar não devolveu ${operacao}`);
  }
});

test('rascunho suspenso continua rascunho, do começo ao fim', { timeout: 120000 }, async () => {
  // O risco número 1 do corpo da #691: a plataforma publicar, em nome do
  // organizador, algo que ele não publicou. Antes isso dependia de a fotografia
  // devolver o valor certo; agora depende de ninguém escrever o status — e é
  // isto que este caso confere no banco, passo a passo.
  const c = await eventoCom('DRAFT');

  await moderar(c, 'suspender');
  assert.equal(await statusNoBanco(c.evento.id), 'DRAFT', 'a suspensão mexeu no status do rascunho');

  await moderar(c, 'liberar');
  assert.equal(
    await statusNoBanco(c.evento.id), 'DRAFT',
    'a plataforma publicou em nome do organizador algo que ele nunca publicou',
  );
});
