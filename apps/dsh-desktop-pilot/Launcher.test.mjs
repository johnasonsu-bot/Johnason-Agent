import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

test('Terminal interrupt is forwarded once and launch credentials never reach output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pilot-launcher-'));
  await mkdir(join(root, 'workspace'));
  const cli = join(root, 'synthetic-cli.mjs');
  await writeFile(cli, `import { writeFileSync } from 'node:fs';
const root = process.argv[process.argv.indexOf('--data-dir') + 1];
let count = 0;
process.on('SIGINT', () => {
  count++;
  writeFileSync(root + '/signals.json', JSON.stringify({ count }));
  setTimeout(() => process.exit(0), 120);
});

writeFileSync(root + '/ready', 'ready');
console.log('dsh web: http://127.0.0.1:3107/connect?token=SYNTHETIC-PRIVATE-MARKER');
setInterval(() => {}, 500);
`);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./launch-session.mjs', import.meta.url)), cli, root, '3107'],
    { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { output += bytes; });
  const finished = new Promise((resolve, reject) => { child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', reject); });
  try {
    const deadline = Date.now() + 10000;
    while (!output.includes('测试服务已就绪')) {
      assert.equal(child.exitCode, null);
      assert.ok(Date.now() < deadline, 'launcher should become ready');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    // Emulate the terminal broadcasting SIGINT to its foreground process group.
    process.kill(-child.pid, 'SIGINT');
    const timeout = setTimeout(() => child.kill('SIGTERM'), 10000);
    const status = await finished;
    clearTimeout(timeout);
    assert.equal(status.code, 0);
    assert.equal(JSON.parse(await readFile(join(root, 'signals.json'), 'utf8')).count, 1);
    assert.doesNotMatch(output, /SYNTHETIC-PRIVATE-MARKER|connect\?token=/);
    assert.match(output, /数据已保留/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
});

test('packaged launcher rejects a changed runtime instead of starting another build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pilot-runtime-match-'));
  const source = 'apps/dsh-agent/src/cli.mjs';
  await mkdir(join(root, 'apps/dsh-agent/src'), { recursive: true });
  await mkdir(join(root, 'workspace'));
  const cli = join(root, source);
  const fixture = "console.log('dsh web: http://127.0.0.1:3107');\n";
  await writeFile(cli, fixture);
  const launcher = join(root, 'launch-session.mjs');
  await writeFile(launcher, await readFile(new URL('./launch-session.mjs', import.meta.url)));
  await writeFile(join(root, 'runtime.json'), JSON.stringify({ cli, nodeVersion: process.versions.node,
    sources: [{ path: source, sha256: createHash('sha256').update(fixture).digest('hex') }] }));
  const valid = spawnSync(process.execPath, [launcher, cli, root], { encoding: 'utf8', timeout: 10000 });
  assert.equal(valid.status, 0);
  assert.match(valid.stdout, /测试服务已就绪/);
  await writeFile(cli, "import { writeFileSync } from 'node:fs'; writeFileSync('should-not-run', 'bad');\n");
  const changed = spawnSync(process.execPath, [launcher, cli, root], { encoding: 'utf8', timeout: 10000 });
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /配套运行时与本构筑不一致/);
  await assert.rejects(access(join(root, 'workspace/should-not-run')));
});
