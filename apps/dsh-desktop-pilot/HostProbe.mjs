#!/usr/bin/env node
// Real rc.2 host authentication and tools; receipts are explicitly synthetic.
// No native helper, model inference, operating-system action, or credential store access.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, writeFile, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticateWeb } from '../dsh-agent/tests/fixtures/native-web-client.mjs';
import { PROBE_PATH } from './HostProbeRoute.mjs';

const args = process.argv.slice(2);
let cli = fileURLToPath(new URL('../dsh-agent/src/cli.mjs', import.meta.url)), requestedEvidence;
if (args[0] && !args[0].startsWith('--')) cli = resolve(args.shift());
for (let index = 0; index < args.length; index += 2) {
  assert.ok(['--cli', '--evidence-dir'].includes(args[index]) && args[index + 1], 'Use --cli PATH and/or --evidence-dir NEW_ABSOLUTE_DIR');
  if (args[index] === '--cli') cli = resolve(args[index + 1]);
  else requestedEvidence = args[index + 1];
}
if (requestedEvidence) {
  assert.ok(isAbsolute(requestedEvidence), 'Evidence directory must be absolute');
  await mkdir(requestedEvidence, { mode: 0o700 }); // Must be new: never reuse a user profile.
}
const evidence = await realpath(requestedEvidence ?? await mkdtemp(join(tmpdir(), 'dsh-pilot-host-')));
const dataRoot = join(evidence, 'data'), workspace = join(evidence, 'workspace'), mailbox = join(evidence, 'mailbox');
await Promise.all([dataRoot, workspace, mailbox].map(path => mkdir(path, { mode: 0o700 })));
const socket = createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`, patch = join(evidence, 'synthetic-probe.patch.json');
await writeFile(patch, JSON.stringify([{ insert: [{ id: 'desktop-pilot-synthetic-probe',
  name: fileURLToPath(new URL('./HostProbeRoute.mjs', import.meta.url)) }] }], null, 2), { mode: 0o600 });

// HOME and CODEX_HOME are neither assigned nor read; the host uses its explicit profile/workspace.
const childEnv = { PATH: process.env.PATH };
if (process.env.TMPDIR) childEnv.TMPDIR = process.env.TMPDIR;
const child = spawn(process.execPath, [cli, 'web', '--data-dir', dataRoot, '--workspace', workspace,
  '--desktop-pilot', '--pilot-mailbox', mailbox, '--local-ollama', '--no-open', '--port', String(port), '--patch', patch], {
  env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '', startupOverflow = false, spawnFailed = false;
const collect = bytes => {
  if (output.length + bytes.length > 4 * 1024 * 1024) { startupOverflow = true; return; }
  output += bytes.toString();
};
child.stdout.on('data', collect); child.stderr.on('data', collect);
const exited = new Promise(resolve => {
  child.once('exit', (code, signal) => resolve({ code, signal }));
  child.once('error', () => { spawnFailed = true; resolve({ code: null, signal: null, spawnFailed: true }); });
});
const report = { synthetic: true, status: 'pending', evidence, dataRoot, workspace, mailbox,
  scope: 'Authenticated real rc.2 host tools with synthetic receipt; no native or OS action' };
let stage = 'startup';
try {
  const deadline = Date.now() + 60000;
  while (!output.includes(`dsh web: ${origin}`)) {
    assert.equal(spawnFailed, false, 'Host process could not start');
    assert.equal(startupOverflow, false, 'Host startup output exceeded memory bound');
    assert.equal(child.exitCode, null, 'Host exited before becoming ready');
    assert.ok(Date.now() < deadline, 'Host startup timed out');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  stage = 'authentication';
  const anonymous = await fetch(origin + PROBE_PATH, { method: 'POST', headers: { origin }, signal: AbortSignal.timeout(10000) });
  assert.equal(anonymous.status, 401, 'Anonymous test-route access must be denied');
  assert.deepEqual(await readdir(mailbox), [], 'Anonymous access must not produce a proposal');
  const client = await authenticateWeb(output, origin);
  report.startupDiagnostics = {
    invalidPilotConfig: output.includes('Invalid desktop pilot configuration'),
    unsupportedSchema: output.includes('unsupported JSON schema'),
    missingModule: output.includes('ERR_MODULE_NOT_FOUND'),
  };
  output = ''; // Never persist, print, or retain the launch URL beyond authentication.
  const wrongOrigin = await client.fetch(PROBE_PATH, { method: 'POST', headers: { origin: 'http://untrusted.invalid' } });
  assert.equal(wrongOrigin.status, 403, 'Wrong Origin must be denied');
  assert.deepEqual(await readdir(mailbox), [], 'Wrong-Origin access must not produce a proposal');
  report.authentication = { anonymousStatus: anonymous.status, wrongOriginStatus: wrongOrigin.status };
  stage = 'proposal';
  const first = await client.fetch(PROBE_PATH, { method: 'POST' });
  if (first.status !== 200) {
    const failure = await first.json();
    report.probeFailure = { checkpoint: ['start', 'cancellation', 'propose', 'result'].includes(failure.checkpoint) ? failure.checkpoint : 'unknown',
      code: typeof failure.code === 'string' && /^[A-Z_]{1,80}$/.test(failure.code) ? failure.code : 'PROBE_FAILURE' };
  }
  assert.equal(first.status, 200, 'Authenticated probe must succeed');
  const body = await first.json();
  assert.equal(body.synthetic, true);
  assert.equal(body.cancelled, true);
  assert.equal(body.proposal.status, 'awaiting_native_confirmation');
  assert.equal(body.busy.status, 'busy');
  assert.equal(body.busy.requestId, body.proposal.requestId);
  assert.equal(body.result.status, 'pending');
  assert.equal(body.result.requestId, body.proposal.requestId);
  const proposal = JSON.parse(await readFile(join(mailbox, 'proposal.json'), 'utf8'));
  assert.equal(proposal.schemaVersion, 1);
  assert.equal(proposal.requestId, body.proposal.requestId);
  assert.equal(proposal.expiresAt - proposal.createdAt, 120000);
  report.proposal = body;
  stage = 'synthetic-receipt';
  const syntheticReceipt = { schemaVersion: 1, requestId: proposal.requestId, status: 'verified', value: true };
  await writeFile(join(mailbox, `${proposal.requestId}.json`), JSON.stringify(syntheticReceipt), { mode: 0o600, flag: 'wx' });
  const second = await client.fetch(PROBE_PATH, { method: 'POST' });
  assert.equal(second.status, 200, 'Authenticated synthetic receipt read must succeed');
  const result = await second.json();
  assert.equal(result.synthetic, true);
  assert.deepEqual(result.result, { requestId: proposal.requestId, status: 'verified', value: true });
  report.receipt = result;
  report.status = 'passed';
} catch {
  // Deliberately omit captured output and arbitrary exception messages: they may contain URLs or cookies.
  report.status = 'failed'; report.failedStage = stage;
  process.exitCode = 1;
} finally {
  output = '';
  if (child.exitCode === null && child.signalCode === null && !spawnFailed) child.kill('SIGTERM');
  const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 10000);
  report.exit = await exited;
  clearTimeout(timer);
  if (report.exit.spawnFailed || report.exit.signal === 'SIGKILL' || (report.exit.code !== 0 && report.exit.signal !== 'SIGTERM')) {
    report.status = 'failed'; report.shutdown = 'Host did not stop cleanly'; process.exitCode = 1;
  }
  await writeFile(join(evidence, 'synthetic-verification.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(JSON.stringify(report) + '\n');
}
