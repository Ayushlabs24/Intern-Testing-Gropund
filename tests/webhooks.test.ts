import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, describe, test } from 'node:test';
import { members, seedTeam } from './helpers';

const hooks = await import('../src/lib/webhooks/service');

before(seedTeam);

describe('webhooks', () => {
  test('admins can register a webhook and get a secret', () => {
    const res = hooks.createWebhook(members.admin, 'https://hooks.example.com/ledgerly');
    assert.equal(res.secret.length, 48);
    assert.equal(hooks.listWebhooks(members.admin).length, 1);
  });

  test('rejects non-http URLs', () => {
    assert.throws(() => hooks.createWebhook(members.admin, 'ftp://example.com/x'), /http/);
    assert.throws(() => hooks.createWebhook(members.admin, 'not a url'), /valid URL/);
  });

  test('members cannot register webhooks', () => {
    assert.throws(() => hooks.createWebhook(members.m3, 'https://example.com'), /not allowed/);
  });

  test('signature is an HMAC of the payload', () => {
    const payload = { event: 'budget.alert', data: { a: 1 } };
    const expected = crypto.createHmac('sha256', 's3cret').update(JSON.stringify(payload)).digest('hex');
    assert.equal(hooks.sign('s3cret', payload), expected);
  });
});
