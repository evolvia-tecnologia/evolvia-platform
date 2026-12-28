import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthGuard } from '../dist/auth.guard.js';

function sessao(payload, usuario) {
  const request = { headers: { authorization: 'Bearer sessao-de-teste' } };
  const context = { switchToHttp: () => ({ getRequest: () => request }) };
  const guard = new AuthGuard(
    { verifyAsync: async () => payload },
    { user: { findUnique: async (query) => {
      assert.deepEqual(query, { where: { id: payload.sub }, select: { credentialVersion: true } });
      return usuario;
    } } },
  );

  return { request, verificar: () => guard.canActivate(context) };
}

const identidade = { sub: 'usuario-teste', email: 'teste@example.invalid' };

test('sessão legada é compatível com a versão inicial da credencial', async () => {
  const { request, verificar } = sessao(identidade, { credentialVersion: 0 });
  assert.equal(await verificar(), true);
  assert.deepEqual(request.user, { id: identidade.sub, email: identidade.email });
});

test('sessões legadas e versionadas anteriores à redefinição são recusadas', async () => {
  for (const versao of [{}, { credentialVersion: 0 }]) {
    const { request, verificar } = sessao({ ...identidade, ...versao }, { credentialVersion: 1 });
    await assert.rejects(verificar, /Sessão inválida ou expirada/u);
    assert.equal(request.user, undefined);
  }
});

test('sessão com a versão vigente segue válida após a redefinição', async () => {
  const { verificar } = sessao({ ...identidade, credentialVersion: 1 }, { credentialVersion: 1 });
  assert.equal(await verificar(), true);
});

test('sessão associada a usuário inexistente é recusada', async () => {
  const { verificar } = sessao(identidade, null);
  await assert.rejects(verificar, /Sessão inválida ou expirada/u);
});
