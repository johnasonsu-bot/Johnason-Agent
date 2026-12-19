import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { authenticateWeb } from './native-web-client.mjs';

// Exercise the same native installBundle RPC as the plugin UI, without a
// test-only server route, auto-provisioning the Pilot, or invoking a model.
export async function testWebInstall({ root, spec, patch, verifyOnly = false }) {
  const name = '@johnason/dsh-desktop-pilot';
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const cli = fileURLToPath(new URL('../../src/cli.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, 'web', '--data-dir', root, '--workspace', join(root, 'workspace'),
    '--port', String(port), '--no-open', '--local-ollama', ...patch ? ['--patch', patch] : []],
  { env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const collect = chunk => { if (output.length < 2 ** 20) output += chunk; };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const exit = new Promise(resolve => child.once('exit', resolve));
  try {
    const deadline = Date.now() + 30000;
    while (!output.includes('dsh web: ' + origin)) {
      assert.ok(child.exitCode === null && Date.now() < deadline, 'Isolated Web profile failed to start');
      await delay(50);
    }
    const endpoint = '/api/pluginManager/installBundle';
    const denied = await fetch(origin + endpoint, { method: 'POST', headers: { origin }, signal: AbortSignal.timeout(5000) });
    assert.equal(denied.status, 401);
    const client = await authenticateWeb(output, origin);
    output = '';
    const list = () => client.rpc('pluginManager/listBundles', { options: { names: [name] } });
    let installation;
    if (!verifyOnly) {
      assert.equal((await list()).some(x => x.installed), false);
      const result = await client.rpc('pluginManager/installBundle', { spec, options: {
        requestId: randomUUID(), enabled: false, expected: { name, version: '0.2.0' },
      } });
      const code = result.packageResult?.output?.match(/ERR_PNPM_[A-Z_]+/)?.[0];
      assert.equal(result.packageResult?.exitCode, 0, code ?? 'Profile package install failed');
      assert.equal(result.bundle, name);
      assert.equal(result.version, '0.2.0');
      assert.ok(['applied', 'restart-required'].includes(result.application),
        [result.application, result.error?.code, result.error?.diagnostic?.replace(/https?:\/\/\S+/g, '[url]').slice(0, 260)].join(' '));
      installation = result.application;
    }
    const [installed] = await list();
    assert.equal(installed?.name, name);
    assert.equal(installed.version, '0.2.0');
    assert.equal(installed.installed, true);
    assert.equal(installed.availability, 'profile');
    assert.equal(installed.enabled, false);
    assert.ok(installed.rows.some(row => row.rowId === 'desktop-pilot'));
    return { installation, name, version: installed.version, installed: true, enabled: false, anonymous: denied.status };
  } finally {
    output = '';
    if (child.exitCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    try { assert.equal(await exit, 0, 'Isolated Web host must stop cleanly'); }
    finally { clearTimeout(timer); }
  }
}
