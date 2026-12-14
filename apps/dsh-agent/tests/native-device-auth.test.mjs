import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { resolveLaunch } from '../src/launch-config.mjs';
import { nativeLoaderOptions } from '../src/platform/runtime.mjs';
import { authenticateWeb, redactLaunchOutput } from './fixtures/native-web-client.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const require = createRequire(new URL('../../../third_party/deepseek-harness/apps/cli/package.json', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startHost(t, dataRoot, port) {
  const launch = resolveLaunch(['web', '--data-dir', dataRoot, '--workspace', dataRoot, '--port', String(port), '--no-open'], {
    repoRoot, homeDir: dataRoot, env: { PATH: process.env.PATH, HOME: dataRoot, TMPDIR: dataRoot }, nodeVersion: process.versions.node,
  });
  const { hook, tsconfig } = nativeLoaderOptions(launch.upstreamRoot);
  const child = spawn(process.execPath, ['--import', hook, fileURLToPath(new URL('./fixtures/native-device-host.mjs', import.meta.url)), JSON.stringify({ ...launch, env: undefined })], {
    cwd: dataRoot, env: { ...launch.env, TSX_TSCONFIG_PATH: tsconfig }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const origin = `http://127.0.0.1:${port}`;
  let output = '';
  child.stdout.on('data', value => { output += value; });
  child.stderr.on('data', value => { output += value; });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    return exited;
  };
  t.after(stop);
  const deadline = Date.now() + 30000;
  while (!output.includes(`dsh web: ${origin}`)) {
    assert.equal(child.exitCode, null, 'Native device test host exited before startup');
    assert.ok(Date.now() < deadline, `Native device test host timed out: ${redactLaunchOutput(output)}`);
    await pause(50);
  }
  async function reload(plugin) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`Native ${plugin} reload timed out`)), 15000);
      const onMessage = message => {
        if (message?.id !== id) return;
        if (!message.ok) finish(new Error(`Native ${plugin} reload failed: ${message.errorName}/${message.errorCode}`));
        else finish();
      };
      function finish(error) {
        clearTimeout(timer); child.off('message', onMessage);
        if (error) reject(error); else resolve();
      }
      child.on('message', onMessage);
      child.send({ id, plugin });
    });
  }
  return { origin, stop, reload, authenticate: () => authenticateWeb(output, origin) };
}

async function recognizedPresence(t, client) {
  const WebSocket = (await import(require.resolve('ws'))).default;
  const socket = new WebSocket(`${client.origin.replace(/^http/, 'ws')}/api/remote.mux`, {
    headers: { cookie: client.cookie, origin: client.origin },
  });
  const streamId = randomUUID();
  const closed = new Promise(resolve => socket.once('close', resolve));
  t.after(() => { if (socket.readyState !== WebSocket.CLOSED) socket.terminate(); });
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Device presence timed out')), 10000);
    function finish(error, value) {
      clearTimeout(timer); socket.off('message', onMessage);
      if (error) reject(error); else resolve(value);
    }
    function onMessage(bytes) {
      const frame = JSON.parse(bytes.toString());
      if (frame.streamId !== streamId) return;
      if (frame.type === 'item') finish(undefined, frame.value);
      else if (frame.type === 'error' || frame.type === 'end') finish(new Error('Device presence ended before identification'));
    }
    socket.on('message', onMessage);
    socket.once('error', () => finish(new Error('Device presence connection failed')));
    socket.once('open', () => socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'deviceHub/presence', payload: { args: {} } })));
  });
  assert.equal(first.recognition, 'browser-profile');
  await client.rpc('deviceHub/reportRecognition', { source: first.recognition, evidence: randomUUID() });
  const list = await client.rpc('deviceHub/list', {});
  assert.ok(list.currentDeviceId);
  return { deviceId: list.currentDeviceId, closed, isOpen: () => socket.readyState === WebSocket.OPEN };
}

async function deniedRpc(client) {
  const endpoint = 'deviceHub/list';
  const response = await client.fetch(`/api/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args: {} } }),
  });
  assert.equal(response.status, 401);
}

test('native device logout revokes HTTP RPC and live peers across provider reloads and a fresh root', { timeout: 100000 }, async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-native-device-auth-'));
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const host = await startHost(t, dataRoot, port);
  assert.equal((await fetch(host.origin)).status, 401);
  const manager = await host.authenticate();
  const victim = await host.authenticate();
  assert.ok(manager.cookie !== victim.cookie, 'Separate logins must issue distinct browser credentials');
  assert.deepEqual(await (await manager.fetch('/vault/status')).json(), { initialized: false, locked: true });
  assert.equal((await manager.fetch('/vault')).status, 200);
  assert.equal((await victim.fetch('/')).status, 200);
  const a = await recognizedPresence(t, manager);
  const b = await recognizedPresence(t, victim);
  assert.notEqual(a.deviceId, b.deviceId);
  const wrongOrigin = await manager.fetch('/api/deviceHub/list', {
    method: 'POST', headers: { origin: 'http://wrong-origin.invalid', 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'deviceHub/list', payload: { args: {} } }),
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(b.isOpen(), true, 'The victim must still have an open transport immediately before revocation');
  const logout = await manager.rpc('deviceHub/requestLogout', { deviceId: b.deviceId });
  assert.equal(logout.status, 'completed');
  assert.ok(logout.issuers.some(row => row.issuer === 'host-authentication-token' && row.state === 'revoked'));
  let closeTimer;
  try {
    await Promise.race([b.closed, new Promise((_, reject) => {
      closeTimer = setTimeout(() => reject(new Error('Revoked peer transport remained open')), 10000);
    })]);
  } finally { clearTimeout(closeTimer); }
  assert.equal((await victim.fetch('/')).status, 401);
  await deniedRpc(victim);
  assert.equal((await manager.fetch('/')).status, 200);
  for (const plugin of ['credentials', 'authentication-token']) {
    await host.reload(plugin);
    assert.equal((await victim.fetch('/')).status, 401, `Revoked cookie after ${plugin} reload`);
    await deniedRpc(victim);
    assert.equal((await manager.fetch('/')).status, 200, `Non-revoked cookie after ${plugin} reload`);
  }
  await assert.rejects(access(join(dataRoot, 'vault.enc')), { code: 'ENOENT' });
  assert.deepEqual(await host.stop(), { code: 0, signal: null });
  const restarted = await startHost(t, dataRoot, port);
  for (const previous of [manager, victim]) {
    assert.equal((await previous.fetch('/')).status, 401, 'New root must reject every old signing cookie');
    await deniedRpc(previous);
  }
  const fresh = await restarted.authenticate();
  assert.equal((await fresh.fetch('/')).status, 200);
  assert.deepEqual(await (await fresh.fetch('/vault/status')).json(), { initialized: false, locked: true });
  assert.deepEqual(await restarted.stop(), { code: 0, signal: null });
});
