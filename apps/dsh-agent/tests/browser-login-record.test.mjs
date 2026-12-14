import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import Provider from '../src/credentials-plugin.mjs';

const require = createRequire(new URL('../../../third_party/deepseek-harness/apps/cli/package.json', import.meta.url));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
const ledgerKey = () => `host-authentication-token/device-credentials-${randomBytes(32).toString('hex')}`;
const grant = () => ({ kind: 'grant', payload: { version: 1, maxLifetimeMs: 60000, credentials: {
  [randomBytes(32).toString('base64url')]: { deviceId: randomUUID(), expiresAt: Date.now() + 60000, directory: 'http:3081', revoked: false },
} } });

async function fixture(t) {
  const root = new Context();
  const otherRoot = new Context();
  t.after(async () => { await root.fiber.dispose(); await otherRoot.fiber.dispose(); });
  const path = join(await mkdtemp(join(tmpdir(), 'dsh-browser-ledger-')), 'vault.enc');
  const provider = ctx => new Provider(ctx, { path, mode: 'web' });
  return { root, path, first: provider(root.isolate('credentials').extend()),
    reloaded: provider(root.isolate('credentials').extend()), restarted: provider(otherRoot.extend()) };
}

test('locked Vault shares browser revocations across plugin reloads but not application roots', async t => {
  const { first, reloaded, restarted } = await fixture(t);
  const key = ledgerKey();
  const record = grant();
  await first.modifyRecord(key, () => record);
  const fingerprint = Object.keys(record.payload.credentials)[0];
  await reloaded.modifyRecord(key, current => {
    current.payload.credentials[fingerprint].revoked = true;
    return current;
  });
  assert.equal((await first.readRecord(key)).payload.credentials[fingerprint].revoked, true);
  assert.equal(await restarted.readRecord(key), undefined);
  assert.deepEqual(await first.describeRecord(key), { configured: true, kind: 'grant', writable: true });
  assert.deepEqual(await first.listRecords(), []);
  assert.deepEqual(await first.vault.status(), { initialized: false, locked: true });
  await assert.rejects(first.resolve('DEEPSEEK_API_KEY'), { code: 'VAULT_LOCKED' });
  await assert.rejects(first.readRecord('dataplatform/session'), { code: 'VAULT_LOCKED' });
});

test('browser ledger rejects malformed keys and secret-bearing records while Vault is locked', async t => {
  const { first, root, path } = await fixture(t);
  const key = ledgerKey();
  for (const invalid of [
    'host-authentication-token/device-credentials-short',
    key + '-extra', key.replace('host-authentication-token/', 'forge/'),
    'host-authentication-token/other-grant',
  ]) await assert.rejects(first.modifyRecord(invalid, () => grant()), { code: 'VAULT_LOCKED' });
  const original = grant();
  await first.modifyRecord(key, () => original);
  const fingerprint = Object.keys(original.payload.credentials)[0];
  const row = original.payload.credentials[fingerprint];
  for (const invalid of [
    { kind: 'api-key', key: 'synthetic-model-value' },
    { ...original, token: 'synthetic-token' },
    { kind: 'grant', payload: { ...original.payload, secret: 'synthetic-secret' } },
    { kind: 'grant', payload: { ...original.payload, version: 2 } },
    { kind: 'grant', payload: { ...original.payload, maxLifetimeMs: -1 } },
    { kind: 'grant', payload: { ...original.payload, credentials: { token: row } } },
    ...[{ ...row, token: 'synthetic-token' }, { ...row, deviceId: 'invalid' },
      { ...row, expiresAt: 1.5 }, { ...row, revoked: 'false' }].map(value => ({
      kind: 'grant', payload: { ...original.payload, credentials: { [fingerprint]: value } },
    })),
  ]) {
    await assert.rejects(first.modifyRecord(key, () => invalid), /browser login record/i);
    assert.deepEqual(await first.readRecord(key), original);
  }
  const headless = new Provider(root.isolate('credentials').extend(), { path, mode: 'headless' });
  await assert.rejects(headless.readRecord(key), { code: 'VAULT_LOCKED' });
});

test('concurrent browser ledger writes retain revocations and never expose mutable storage', async t => {
  const { first, reloaded } = await fixture(t);
  const key = ledgerKey();
  const original = grant();
  await first.modifyRecord(key, () => original);
  const fingerprint = Object.keys(original.payload.credentials)[0];
  await Promise.all([
    first.modifyRecord(key, async current => {
      await new Promise(resolve => setImmediate(resolve));
      current.payload.credentials[fingerprint].revoked = true;
      return current;
    }),
    reloaded.modifyRecord(key, current => { current.payload.maxLifetimeMs = 120000; return current; }),
  ]);
  const stored = await first.readRecord(key);
  assert.equal(stored.payload.credentials[fingerprint].revoked, true);
  assert.equal(stored.payload.maxLifetimeMs, 120000);
  stored.payload.credentials[fingerprint].revoked = false;
  await first.modifyRecord(key, current => { current.payload.maxLifetimeMs = 0; });
  assert.equal((await reloaded.readRecord(key)).payload.credentials[fingerprint].revoked, true);
  assert.equal((await reloaded.readRecord(key)).payload.maxLifetimeMs, 120000);
  await reloaded.deleteRecord(key);
  assert.equal(await first.readRecord(key), undefined);
});
