import assert from 'node:assert/strict';
import test from 'node:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureTrustedProxy, trustedProxyPolicy, masterRateLimitOrigin } from '../dist/trusted-proxy-policy.js';

test('por padrão nenhum peer é confiável; configuração inválida falha fechada', () => {
  for (const raw of [undefined, '', '  ']) {
    assert.equal(trustedProxyPolicy(raw)('127.0.0.1', 0), false);
  }
  for (const raw of ['true', '1', '*', '10.0.0.0/8', 'localhost', '0.0.0.0', '::', '127.0.0.1,']) {
    assert.throws(() => trustedProxyPolicy(raw), /somente IPs individuais/);
  }
});

test('somente IP exato e primeiro salto; normaliza IPv4 mapeado e IPv6', () => {
  const trust = trustedProxyPolicy('172.18.0.1, 2001:db8::1');
  assert.equal(trust('::ffff:172.18.0.1', 0), true);
  assert.equal(trust('::ffff:ac12:1', 0), true);
  assert.equal(trust('2001:0db8:0:0:0:0:0:1', 0), true);
  assert.equal(trust('172.18.0.2', 0), false);
  assert.equal(trust('172.18.0.1', 1), false);
});

test('Nest/Express real ignora cabeçalhos de peer não confiável e só aceita o salto imediato', async () => {
  for (const configured of ['', '127.0.0.1']) {
    class ProbeModule {}
    Module({})(ProbeModule);
    const app = await NestFactory.create(ProbeModule, { logger: false });
    configureTrustedProxy(app, configured);
    app.getHttpAdapter().getInstance().get('/ip-probe', (req, res) => res.json({ ip: req.ip }));
    try {
      const server = await app.listen(0, '127.0.0.1');
      const address = server.address();
      const request = async (forwarded) => {
        const response = await fetch('http://127.0.0.1:' + address.port + '/ip-probe', {
          headers: { 'x-forwarded-for': forwarded },
        });
        assert.equal(response.status, 200);
        return (await response.json()).ip;
      };
      assert.equal(await request('203.0.113.8, 198.51.100.7'), configured ? '198.51.100.7' : '127.0.0.1');
      assert.equal(await request('198.51.100.9'), configured ? '198.51.100.9' : '127.0.0.1');
    } finally {
      await app.close();
    }
  }
});

test('origem Master normaliza IPs equivalentes sem confiar em texto arbitrário', () => {
  assert.equal(masterRateLimitOrigin('::ffff:192.0.2.1', undefined), '192.0.2.1');
  assert.equal(masterRateLimitOrigin('::ffff:c000:201', undefined), '192.0.2.1');
  assert.equal(masterRateLimitOrigin('2001:0db8:0:0:0:0:0:1', undefined), '2001:db8::1');
  assert.equal(masterRateLimitOrigin(undefined, '192.0.2.1'), '192.0.2.1');
  assert.equal(masterRateLimitOrigin('forged, 192.0.2.1', '192.0.2.2'), 'unknown');
  assert.equal(masterRateLimitOrigin(undefined, undefined), 'unknown');
  assert.notEqual(masterRateLimitOrigin('192.0.2.1', undefined), masterRateLimitOrigin('192.0.2.2', undefined));
});
