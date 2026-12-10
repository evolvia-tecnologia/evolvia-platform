// Somente PostgreSQL descartável com migrations aplicadas (DATABASE_URL). Dados
// de fixture são únicos e preservados, nunca apagados.
//
// ALIAS COMPACTO DE 32 DÍGITOS, PONTA A PONTA PELA ROTA DO BALCÃO E DA ENTRADA.
//
// Prova, contra o banco real: a etiqueta 80×30 sai com QR + código de barras
// compacto; a segunda via repete o MESMO alias; o alias é persistido no escopo
// organização/evento; a leitura resolve só dentro do próprio evento; e a leitura
// de credenciais emitidas antes do alias (EVQ1/EVB1) continua válida.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env.JWT_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
  ? process.env.JWT_SECRET
  : `evolvia-ci-compact-alias-${'x'.repeat(24)}`;

const { NestFactory } = await import('@nestjs/core');
const { ValidationPipe } = await import('@nestjs/common');
const { AppModule } = await import('../dist/app.module.js');
const { GlobalExceptionFilter } = await import('../dist/global-exception.filter.js');
const { configureHttpBodyParsers } = await import('../dist/http-body-policy.js');
const { validationExceptionFactory } = await import('../dist/validation-errors.js');
const { issueBarcodeValue, issueCheckInCode } = await import('../dist/check-in-policy.js');

const db = new PrismaClient();
const sha = (valor) => createHash('sha256').update(valor).digest('hex');
let app;
let base = '';

before(async () => {
  app = await NestFactory.create(AppModule, { bodyParser: false, logger: false });
  configureHttpBodyParsers(app);
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true, transform: true, forbidNonWhitelisted: true, exceptionFactory: validationExceptionFactory,
  }));
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
});

after(async () => {
  await db.$disconnect();
  if (app) await app.close();
});

function crachar(sub, email) {
  const parte = (valor) => Buffer.from(JSON.stringify(valor)).toString('base64url');
  const agora = Math.floor(Date.now() / 1000);
  const cabeca = parte({ alg: 'HS256', typ: 'JWT' });
  const corpo = parte({ sub, email, iat: agora, exp: agora + 3600 });
  const assinatura = createHmac('sha256', process.env.JWT_SECRET).update(`${cabeca}.${corpo}`).digest('base64url');
  return `${cabeca}.${corpo}.${assinatura}`;
}

async function chamar(caminho, token, opcoes = {}) {
  const resposta = await fetch(`${base}${caminho}`, {
    ...opcoes,
    headers: {
      authorization: `Bearer ${token}`,
      ...(opcoes.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  const texto = await resposta.text();
  let json = null;
  try { json = JSON.parse(texto); } catch { json = null; }
  return { status: resposta.status, ok: resposta.ok, texto, json };
}

async function ativarCapacidade(eventId, organizationId, code, config) {
  const dados = [
    { eventId, code, status: 'ACTIVE', ...(config ? { config } : {}) },
    { eventId, organizationId, code, status: 'ACTIVE', ...(config ? { config } : {}) },
  ];
  let ultimo = null;
  for (const data of dados) {
    try { await db.eventCapability.create({ data }); return; } catch (erro) { ultimo = erro; }
  }
  throw ultimo;
}

const ROTULO_80X30 = {
  preset: '8x3', widthMm: 80, heightMm: 30,
  showName: true, nameField: 'preferred_name', showCompany: true, companyField: 'institution',
  extraFields: [], showCategory: true, codeMode: 'BOTH',
};

async function cenario(rotulo, { inscricoes = 1 } = {}) {
  const run = randomBytes(5).toString('hex');
  const dono = await db.user.create({
    data: { name: `PG ${rotulo} dono`, email: `alias-${rotulo}-${run}@evolvia-ci.local`, passwordHash: 'fixture' },
  });
  const organizacao = await db.organization.create({
    data: { name: `PG ${rotulo}`, slug: `alias-${rotulo}-${run}`, createdById: dono.id },
  });
  const evento = await db.event.create({
    data: {
      ownerId: dono.id, organizationId: organizacao.id, name: `Evento ${rotulo}`, slug: `alias-${rotulo}-${run}`,
      eventType: 'Outro tipo de evento', format: 'IN_PERSON', registrationMode: 'FREE', status: 'PUBLISHED',
    },
  });
  await db.organizationMembership.upsert({
    where: { organizationId_userId: { organizationId: organizacao.id, userId: dono.id } },
    update: { role: 'OWNER', status: 'ACTIVE' },
    create: { organizationId: organizacao.id, userId: dono.id, role: 'OWNER', status: 'ACTIVE' },
  });
  await ativarCapacidade(evento.id, organizacao.id, 'credential', { label: ROTULO_80X30 });
  await ativarCapacidade(evento.id, organizacao.id, 'access_control');

  const escopo = { organizationId: organizacao.id, eventId: evento.id };
  const catalogo = await db.eventRegistrationCatalog.create({ data: escopo });
  const categoria = await db.eventRegistrationCategory.create({
    data: { ...escopo, catalogId: catalogo.id, code: 'GERAL', name: 'Geral' },
  });
  const lote = await db.eventRegistrationLot.create({
    data: {
      ...escopo, categoryId: categoria.id, code: 'LOTE', name: 'Lote',
      startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() + 86_400_000),
      quantity: 50, priceCents: 0,
    },
  });
  const pessoas = [];
  for (let i = 0; i < inscricoes; i += 1) {
    const nome = `Pessoa ${i + 1} ${rotulo}`;
    pessoas.push(await db.eventRegistrationReservation.create({
      data: {
        ...escopo, categoryId: categoria.id, lotId: lote.id,
        protocol: `ALI-${randomBytes(6).toString('hex').toUpperCase()}`,
        idempotencyKeyHash: sha(`idem-${run}-${i}`), payloadHash: sha(`payload-${run}-${i}`),
        identityHash: sha(`identidade-${run}-${i}`), emailHash: sha(`email-${run}-${i}`),
        registrationData: { full_name: nome, preferred_name: nome },
        basePriceCents: 0, discountPercent: 0, finalPriceCents: 0,
        status: 'CONFIRMED', confirmedAt: new Date(),
      },
    }));
  }
  const token = crachar(dono.id, dono.email);
  return {
    eventId: evento.id,
    organizationId: organizacao.id,
    token,
    pessoas,
    emitir: (pessoa) => chamar(`/events/${evento.id}/desk/badge`, token, {
      method: 'POST', body: JSON.stringify({ reservationId: pessoa.id }),
    }),
    ler: (codigo) => chamar(`/events/${evento.id}/check-in`, token, {
      method: 'POST', body: JSON.stringify({ code: codigo }),
    }),
    alias: async (pessoa) => (await db.eventRegistrationReservation.findUnique({
      where: { id: pessoa.id }, select: { compactCredentialAlias: true },
    }))?.compactCredentialAlias ?? null,
  };
}

const LIMITE = { timeout: 180000 };

test('etiqueta 80x30 sai com QR e código de barras compacto de 32 dígitos persistido no escopo', LIMITE, async () => {
  const c = await cenario('emissao');
  const [pessoa] = c.pessoas;
  assert.equal(await c.alias(pessoa), null, 'antes da emissão não há alias');

  const emissao = await c.emitir(pessoa);
  assert.ok(emissao.ok, `${emissao.status} ${emissao.texto}`);
  assert.equal(emissao.json.widthMm, 80);
  assert.equal(emissao.json.heightMm, 30);
  assert.match(emissao.json.barcode, /^92[0-9]{30}$/u, 'código de barras é o alias compacto');
  assert.match(emissao.json.qr, /^EVQ1\./u, 'QR continua assinado');
  assert.equal(await c.alias(pessoa), emissao.json.barcode, 'alias persistido é o impresso');

  const texto = emissao.texto;
  assert.ok(!/@|identity_document|cpf/iu.test(texto.replace(/evolvia-ci\.local/gu, '')),
    'a etiqueta não carrega e-mail nem documento');
});

test('segunda via repete o mesmo alias e emissões simultâneas convergem para um só', LIMITE, async () => {
  const c = await cenario('segundavia');
  const [pessoa] = c.pessoas;
  const [a, b, d] = await Promise.all([c.emitir(pessoa), c.emitir(pessoa), c.emitir(pessoa)]);
  for (const r of [a, b, d]) assert.ok(r.ok, `${r.status} ${r.texto}`);
  assert.equal(a.json.barcode, b.json.barcode);
  assert.equal(b.json.barcode, d.json.barcode);
  const depois = await c.emitir(pessoa);
  assert.equal(depois.json.barcode, a.json.barcode, 'segunda via mantém o mesmo código');
});

test('o alias lido pelo posto de entrada resolve a própria inscrição e só dentro do evento', LIMITE, async () => {
  const c = await cenario('leitura');
  const outro = await cenario('leitura-outro');
  const [pessoa] = c.pessoas;
  const emissao = await c.emitir(pessoa);
  const alias = emissao.json.barcode;

  const entrada = await c.ler(alias);
  assert.ok(entrada.ok, `${entrada.status} ${entrada.texto}`);
  const registro = await db.eventRegistrationReservation.findUnique({
    where: { id: pessoa.id }, select: { checkedInAt: true },
  }).catch(() => null);
  if (registro && 'checkedInAt' in registro) assert.ok(registro.checkedInAt, 'entrada registrada');

  const cruzado = await outro.ler(alias);
  assert.equal(cruzado.status, 400, 'o alias de um evento não vale em outro evento/organização');
  const naoExiste = await c.ler(`92${'0'.repeat(30)}`);
  assert.equal(naoExiste.status, 400, 'alias inexistente é recusado');
});

test('credenciais emitidas antes do alias (QR e barras legados) continuam sendo lidas', LIMITE, async () => {
  const c = await cenario('legado');
  const [pessoa] = c.pessoas;
  const segredo = process.env.JWT_SECRET;
  const qrLegado = issueCheckInCode(c.eventId, pessoa.id, segredo);
  const entrada = await c.ler(qrLegado);
  assert.ok(entrada.ok, `QR legado: ${entrada.status} ${entrada.texto}`);

  const outra = await cenario('legado-barras');
  const [p2] = outra.pessoas;
  const barrasLegado = issueBarcodeValue(outra.eventId, p2.id, segredo);
  const leitura = await outra.ler(barrasLegado);
  assert.ok(leitura.ok, `barras legado: ${leitura.status} ${leitura.texto}`);
  assert.equal(await outra.alias(p2), null, 'ler credencial legada não força alias novo');
});

test('o banco recusa alias malformado e alias repetido na mesma organização e evento', LIMITE, async () => {
  const c = await cenario('restricoes', { inscricoes: 2 });
  const [p1, p2] = c.pessoas;
  await assert.rejects(
    db.eventRegistrationReservation.update({ where: { id: p1.id }, data: { compactCredentialAlias: 'abc' } }),
    'formato fora de 92 + 30 dígitos é recusado',
  );
  const valido = `92${'0'.repeat(29)}1`;
  await db.eventRegistrationReservation.update({ where: { id: p1.id }, data: { compactCredentialAlias: valido } });
  await assert.rejects(
    db.eventRegistrationReservation.update({ where: { id: p2.id }, data: { compactCredentialAlias: valido } }),
    'alias repetido no mesmo escopo é recusado',
  );
});
