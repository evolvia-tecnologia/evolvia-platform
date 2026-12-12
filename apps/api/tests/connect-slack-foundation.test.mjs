import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sealConnectorSecret, openConnectorSecret } from '../dist/connect/connector-secret.js';
import { validateSlackWebhook, slackRegistrationMessage, sendSlackRegistration } from '../dist/connect/slack-connector.js';

const url = 'https://hooks.slack.com/services/T_TEST/B_TEST/fictional_token';
const scope = { organizationId: 'org_a', eventId: 'evt_a', connector: 'slack' };
const notice = { slug: 'evento-teste', protocol: 'EVO-0123456789ABCDEF' };
test('encrypted connector secrets are randomized and bound to tenant, event and connector', () => {
  const key = randomBytes(32).toString('base64url');
  const a = sealConnectorSecret(url, scope, key);
  const b = sealConnectorSecret(url, scope, key);
  assert.notEqual(a, b);
  assert.ok(!a.includes(url));
  assert.equal(openConnectorSecret(a, scope, key), url);
  for (const changed of [{organizationId:'org_b'}, {eventId:'evt_b'}, {connector:'other'}]) {
    assert.throws(() => openConnectorSecret(a, {...scope, ...changed}, key));
  }
  assert.throws(() => openConnectorSecret(a, scope, randomBytes(32).toString('base64url')));
  const parts = a.split('.');
  parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  assert.throws(() => openConnectorSecret(parts.join('.'), scope, key));
  assert.throws(() => sealConnectorSecret(url, scope, ''));
});
test('Slack only accepts canonical HTTPS provider URLs', () => {
  assert.equal(validateSlackWebhook(url), url);
  for (const invalid of ['http://hooks.slack.com/services/T/B/C', 'https://hooks.slack.com.evil.test/services/T/B/C', 'https://hooks.slack.com@evil.test/services/T/B/C', 'https://hooks.slack.com/services/T/B/C?secret=x', 'https://hooks.slack.com:443/services/T/B/C', 'https://hooks.slack.com/services/T/B/../C', 'https://127.0.0.1/services/T/B/C']) {
    assert.throws(() => validateSlackWebhook(invalid), {message:'Invalid Slack incoming webhook.'});
  }
});
test('Slack payload is minimal and does not copy participant data or enable formatting', () => {
  const payload = slackRegistrationMessage({...notice, email:'private@example.test', name:'Private Name'});
  assert.ok(payload.text.includes(notice.protocol));
  assert.ok(!JSON.stringify(payload).includes('private@example.test'));
  assert.equal(payload.mrkdwn, false);
  assert.throws(() => slackRegistrationMessage({...notice, slug:'<!channel>'}));
});
test('Slack adapter distinguishes accepted, rejected, throttled and ambiguous responses', async () => {
  for (const [status, expected] of [[200,'DELIVERED'],[400,'REJECTED'],[429,'RATE_LIMITED'],[408,'UNKNOWN'],[302,'UNKNOWN'],[500,'UNKNOWN']]) {
    assert.equal(await sendSlackRegistration(url, notice, async (target, body, headers) => {
      assert.equal(target,url);
      assert.equal(JSON.parse(body).text, slackRegistrationMessage(notice).text);
      assert.equal(headers['content-type'],'application/json');
      return status;
    }), expected);
  }
  assert.equal(await sendSlackRegistration(url, notice, async () => { throw new Error(url); }), 'UNKNOWN');
  await assert.rejects(() => sendSlackRegistration('https://evil.test', notice, async () => { assert.fail('must not send'); }));
});

test('connector scope rejects missing and coerced runtime values', () => {
  const key = randomBytes(32).toString('base64url');
  for (const field of ['organizationId','eventId','connector']) {
    for (const invalid of [undefined,null,123,true,{},['org_a']]) {
      assert.throws(() => sealConnectorSecret(url,{...scope,[field]:invalid},key), /Invalid connector scope/);
      const sealed = sealConnectorSecret(url,scope,key);
      assert.throws(() => openConnectorSecret(sealed,{...scope,[field]:invalid},key), /Invalid connector scope/);
    }
  }
  assert.throws(() => sealConnectorSecret(url,null,key), /Invalid connector scope/);
});
test('Slack rejects malformed runtime notices before transport', async () => {
  for (const invalid of [null,undefined,{}, {...notice,slug:null},{...notice,slug:undefined},{...notice,slug:123},{...notice,slug:['evento-teste']},{...notice,protocol:null},{...notice,protocol:[notice.protocol]}]) {
    assert.throws(() => slackRegistrationMessage(invalid), /Invalid registration notice/);
    await assert.rejects(() => sendSlackRegistration(url,invalid,async()=>assert.fail('must not send')), /Invalid registration notice/);
  }
});
