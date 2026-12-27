import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, symlinkSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync, constants as zlibConstants } from 'node:zlib';

assert.ok(existsSync(new URL('./desktop-release.mjs', import.meta.url)), 'Desktop release implementation is required');
const { validateRelease, activateRelease, launchArguments, inspectPort, redactLine, parseArgs, launchRelease } = await import('./desktop-release.mjs');
const json = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { ...options, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}
function fixture() {
  // Preserved after testing: never remove or repurpose a real profile/repository.
  const root = mkdtempSync(join(tmpdir(), 'desktop-release-test-')); chmodSync(root, 0o700);
  const repo = join(root, "candidate with ' spaces $literal"); mkdirSync(repo);
  const git = (cwd, ...args) => { const r = run('git', args, { cwd }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git(repo, 'init', '-q'); git(repo, 'config', 'user.name', 'Test'); git(repo, 'config', 'user.email', 'test@example.invalid');
  const upstream = join(repo, 'third_party/deepseek-harness'); mkdirSync(upstream, { recursive: true });
  git(upstream, 'init', '-q'); git(upstream, 'config', 'user.name', 'Test'); git(upstream, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(upstream, 'source.txt'), 'upstream');
  json(join(upstream, 'package.json'), { engines: { node: '^24.22.3 || >=26.13.1' } });
  writeFileSync(join(upstream, '.gitignore'), 'node_modules/\npackages\nvendor\n');
  mkdirSync(join(upstream, 'node_modules'));
  for (const directory of ['packages', 'vendor']) symlinkSync(fileURLToPath(new URL(`../third_party/deepseek-harness/${directory}`, import.meta.url)), join(upstream, directory));
  const require = createRequire(new URL('../third_party/deepseek-harness/package.json', import.meta.url));
  symlinkSync(join(require.resolve('semver/package.json'), '..'), join(upstream, 'node_modules/semver'));
  git(upstream, 'add', 'source.txt', 'package.json', '.gitignore'); git(upstream, 'commit', '-qm', 'upstream');
  const official = git(upstream, 'rev-parse', 'HEAD');
  json(join(repo, 'mvp/src/workbench/runtime/deepseek_harness/platform-release.json'), { revision: official, version: 'test' });
  json(join(repo, 'mvp/src/workbench/runtime/deepseek_harness/source_manifest.json'), { generated: 1 });
  json(join(repo, 'mvp/sidecars/deepseek-harness/dist/build-receipt.json'), { generated: 1 });
  const gates = {
    'apps/dsh-agent/scripts/check-platform.mjs': 'console.log(JSON.stringify({boundaries:"passed"}));',
    'apps/dsh-agent/src/cli.mjs': 'console.log("DSH native build artifacts are ready.");',
    'mvp/scripts/verify_deepseek_harness_source.py': 'import json\nprint(json.dumps({"decision":"GO_DSH_SOURCE_READY"}))\n',
    'scripts/desktop-release.mjs': 'console.log(JSON.stringify(process.argv.slice(2)));',
  };
  for (const [file, source] of Object.entries(gates)) { mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), source); }
  git(repo, 'add', 'apps', 'mvp', 'scripts'); git(repo, 'update-index', '--add', '--cacheinfo', `160000,${official},third_party/deepseek-harness`); git(repo, 'commit', '-qm', 'candidate');
  const profile = join(root, 'profile with spaces'), workspace = join(root, 'old workspace'); mkdirSync(profile); mkdirSync(workspace);
  const overlay = join(profile, 'johnason-ecosystem.patch.json'); json(overlay, []);
  json(join(profile, 'profiles/web/package.json'), { dependencies: {
    '@johnason/dsh-local-models': `file:${join(repo, 'apps/dsh-agent/local-model-browser')}/`,
    '@johnason/dsh-memory-ui': `file:${join(repo, 'apps/dsh-agent/browser')}/`,
    '@johnason/dsh-model-api': `file:${join(repo, 'apps/dsh-agent/model-api-browser')}/`,
  } });
  const file = join(profile, 'sessions/project/session-1/session.v4.jsonl');
  mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify({ type: 'session', version: 4, id: 'session-1', cwd: workspace }) + '\n');
  const workspaceIndex = join(profile, 'storages/workspace.json');
  json(workspaceIndex, { global: { workspaceIds: ['ws-1'] }, tables: { workspaces: { 'ws-1': { path: workspace, sessionIds: ['session-1'] } } } });
  const evidence = join(root, 'passed.log'); writeFileSync(evidence, 'passed\n');
  const verification = join(root, 'verification.json');
  const spec = { schema: 'johnason.desktop-release.v1', repositoryRoot: repo, repositoryHead: git(repo, 'rev-parse', 'HEAD'), officialRevision: official,
    node: process.execPath, python: '/usr/bin/python3', profile, workspace, port: 39381, localOllama: true, overlay, verification };
  const acceptance = { schema: 'johnason.desktop-verification.v1', status: 'passed', repositoryRoot: repo, repositoryHead: spec.repositoryHead, officialRevision: official,
    checks: Object.fromEntries(['officialBuild', 'app', 'sidecar', 'ecosystem', 'ollama'].map(name => [name, { status: 'passed', evidence }])),
    continuity: { status: 'passed', targetProfile: profile, sourceSessionIds: ['session-1'], sourceWorkspacePaths: [workspace], missing: [], eventPrefixesUnchanged: true,
      workspaceIndex, sessions: [{ id: 'session-1', file }] } };
  json(verification, acceptance);
  const statePath = join(root, 'launcher/current.json'), launcherPath = join(root, 'Desktop/Start Agent.command');
  return { root, repo, spec, acceptance, statePath, launcherPath, git, file, workspaceIndex };
}
const legacy = f => ({ updatedAt: '2026-11-23T00:00:00Z', verification: f.spec.verification, launcherSha256: 'a'.repeat(64),
  repositoryHead: f.spec.repositoryHead, officialRevision: f.spec.officialRevision, profile: f.spec.profile, port: f.spec.port });

test('check executes source/build gates and validates retained profile metadata without writing', () => {
  const f = fixture(), calls = [];
  const result = validateRelease(f.spec, { run: (...args) => { calls.push(args); return run(...args); } });
  assert.equal(result.status, 'passed');
  for (const name of ['check-platform.mjs', 'cli.mjs', 'verify_deepseek_harness_source.py']) assert.ok(calls.some(([, args]) => args.some(arg => arg.endsWith(name))));
  assert.ok(calls.every(([, , options]) => options.env.PATH.startsWith(`${join(f.spec.node, '..')}:${join(f.repo, 'third_party/deepseek-harness/node_modules/.bin')}:`)));
  assert.equal(existsSync(f.statePath), false);
});

test('fresh generated provenance receipts are permitted after the candidate pin commit', () => {
  const f = fixture();
  json(join(f.repo, 'mvp/src/workbench/runtime/deepseek_harness/source_manifest.json'), { generated: 2 });
  json(join(f.repo, 'mvp/sidecars/deepseek-harness/dist/build-receipt.json'), { generated: 2 });
  assert.equal(validateRelease(f.spec).status, 'passed');
});

test('activate is read-only unless --apply is explicit; success preserves originals and writes a dynamic launcher', () => {
  const f = fixture(), previous = legacy(f); json(f.statePath, previous); mkdirSync(join(f.launcherPath, '..'), { recursive: true }); writeFileSync(f.launcherPath, 'old launcher');
  assert.equal(activateRelease(f.spec, { ...f }).status, 'validated');
  assert.equal(readFileSync(f.launcherPath, 'utf8'), 'old launcher');
  const activated = activateRelease(f.spec, { ...f, apply: true });
  const current = JSON.parse(readFileSync(f.statePath));
  assert.equal(current.repositoryHead, f.spec.repositoryHead);
  assert.equal(current.activation.status, 'active');
  assert.equal(readFileSync(join(activated.backupDirectory, 'launcher.command'), 'utf8'), 'old launcher');
  assert.deepEqual(JSON.parse(readFileSync(join(activated.backupDirectory, 'current.json'))), previous);
  const launcher = readFileSync(f.launcherPath, 'utf8');
  assert.match(launcher, /plutil -extract node raw/); assert.match(launcher, /plutil -extract repositoryRoot raw/);
  assert.match(launcher, /"\$repository\/scripts\/desktop-release.mjs" "\$action"/);
  assert.equal(launcher.includes(f.repo), false); assert.equal(launcher.includes(process.execPath), false);
  assert.equal(validateRelease(current).status, 'passed');
  const opened = run('/bin/zsh', [f.launcherPath]);
  assert.equal(opened.status, 0, opened.stderr);
  assert.deepEqual(JSON.parse(opened.stdout), ['launch', '--state', f.statePath]);
  const checked = run('/bin/zsh', [f.launcherPath, '--check']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), ['check', '--state', f.statePath]);
  assert.notEqual(run('/bin/zsh', [f.launcherPath, '--unexpected']).status, 0);
});

for (const failure of ['head', 'official', 'emptyProfile', 'missingSession', 'missingWorkspace', 'emptyContinuity', 'failedAcceptance', 'failedGate', 'dirtySource']) {
  test(`activation refuses ${failure} without changing state or desktop entry`, () => {
    const f = fixture(), previous = legacy(f); json(f.statePath, previous); mkdirSync(join(f.launcherPath, '..'), { recursive: true }); writeFileSync(f.launcherPath, 'previous launcher');
    if (failure === 'head') f.spec.repositoryHead = 'a'.repeat(40);
    if (failure === 'official') f.spec.officialRevision = 'b'.repeat(40);
    if (failure === 'emptyProfile') { f.spec.profile = join(f.root, 'empty-profile'); mkdirSync(f.spec.profile); }
    if (failure === 'missingSession') f.acceptance.continuity.sessions[0].file = join(f.spec.profile, 'missing.jsonl');
    if (failure === 'missingWorkspace') json(f.workspaceIndex, { global: { workspaceIds: [] }, tables: { workspaces: {} } });
    if (failure === 'emptyContinuity') f.acceptance.continuity.sourceSessionIds = [];
    if (failure === 'failedAcceptance') f.acceptance.checks.ollama.status = 'failed';
    if (failure === 'dirtySource') writeFileSync(join(f.repo, 'apps/dsh-agent/src/cli.mjs'), 'changed');
    json(f.spec.verification, f.acceptance);
    const runner = failure === 'failedGate' ? (cmd, args, opts) => args.some(arg => arg.endsWith('check-platform.mjs'))
      ? { status: 1, stdout: '', stderr: 'secret-canary' } : run(cmd, args, opts) : run;
    assert.throws(() => activateRelease(f.spec, { ...f, apply: true, run: runner }), error => !error.message.includes('secret-canary'));
    assert.deepEqual(JSON.parse(readFileSync(f.statePath)), previous); assert.equal(readFileSync(f.launcherPath, 'utf8'), 'previous launcher');
  });
}

test('normal session appends stay valid while header identity or verification drift fails', () => {
  const f = fixture(); const result = activateRelease(f.spec, { ...f, apply: true });
  const state = JSON.parse(readFileSync(f.statePath));
  writeFileSync(f.file, readFileSync(f.file, 'utf8') + '{"seq":0,"type":"session/title"}\n');
  assert.equal(validateRelease(state).status, 'passed');
  writeFileSync(f.file, JSON.stringify({ type: 'session', version: 4, id: 'other' }) + '\n');
  assert.throws(() => validateRelease(state), /session/i);
  assert.ok(result.backupDirectory);
});

test('switching an existing profile requires an explicit matching migration baseline', () => {
  const f = fixture();
  const previous = { ...f.spec, profile: join(f.root, 'previous daily profile') };
  json(f.statePath, previous);
  assert.throws(() => activateRelease(f.spec, { ...f, apply: true }), /migration/i);
  assert.deepEqual(JSON.parse(readFileSync(f.statePath)), previous);
  f.acceptance.continuity.migration = { status: 'passed', fromProfile: previous.profile, toProfile: f.spec.profile,
    sourceSessionIds: ['session-1'], sourceWorkspacePaths: [f.spec.workspace], credentialHandling: 'reauthorized-for-target-profile' };
  json(f.spec.verification, f.acceptance);
  assert.equal(activateRelease(f.spec, { ...f, apply: true }).status, 'active');
});

test('check rejects a modified activation receipt instead of accepting edited passed flags', () => {
  const f = fixture(); activateRelease(f.spec, { ...f, apply: true });
  const current = JSON.parse(readFileSync(f.statePath));
  f.acceptance.checks.app.evidence = f.acceptance.checks.sidecar.evidence;
  f.acceptance.modified = true; json(f.spec.verification, f.acceptance);
  assert.throws(() => validateRelease(current), /drift/i);
});

test('retained subagent sessions require a registered parent and are not silently dropped', () => {
  const f = fixture(); const file = join(f.spec.profile, 'sessions/child/session.v4.jsonl');
  mkdirSync(join(file, '..'), { recursive: true });
  const header = { type: 'session', version: 4, id: 'child-1', origin: 'subagent', parentSession: 'session-1' };
  writeFileSync(file, JSON.stringify(header) + '\n');
  f.acceptance.continuity.sourceSessionIds.push('child-1');
  f.acceptance.continuity.sessions.push({ id: 'child-1', file }); json(f.spec.verification, f.acceptance);
  assert.equal(validateRelease(f.spec).sessionCount, 2);
  writeFileSync(file, JSON.stringify({ ...header, parentSession: 'missing-parent' }) + '\n');
  assert.throws(() => validateRelease(f.spec), /session|parent/i);
});

for (const version of ['v24.22.2', 'v25.0.0', 'v26.13.0']) {
  test(`official Node engine excludes ${version}`, () => {
    const f = fixture();
    const runner = (cmd, args, opts) => args[0] === '--version' ? { status: 0, stdout: version } : run(cmd, args, opts);
    assert.throws(() => validateRelease(f.spec, { run: runner }), /Node/i);
  });
}

test('safe argument arrays preserve spaces and shell syntax as literal path content', () => {
  const f = fixture(); const args = launchArguments(f.spec);
  assert.deepEqual(args, [join(f.repo, 'apps/dsh-agent/src/cli.mjs'), 'web', '--data-dir', f.spec.profile, '--workspace', f.spec.workspace,
    '--local-ollama', '--port', '39381', '--patch', f.spec.overlay]);
  assert.equal(args.includes('--no-open'), false);
  assert.throws(() => parseArgs(['activate', '--spec', 'x', '--unknown']), /Unknown/);
  assert.equal(parseArgs(['activate', '--spec', 'x']).apply, false);
});

test('occupied ports only reuse the exact native runner/profile/workspace/overlay', () => {
  const f = fixture(); const config = { mode: 'web', upstreamRoot: join(f.repo, 'third_party/deepseek-harness'), dataRoot: f.spec.profile,
    workspace: f.spec.workspace, localOllama: true, args: ['web', '--patch', f.spec.overlay, '--port', String(f.spec.port)] };
  const runner = (_cmd, args) => ({ status: 0, stderr: '', stdout: args.includes('-Fp') ? 'p123\n' : `${f.spec.node} --import hook ${join(f.repo, 'apps/dsh-agent/src/native-runner.mjs')} ${JSON.stringify(config)}\n` });
  assert.equal(inspectPort(f.spec, { run: runner }).pid, 123);
  config.args = ['web', '--port', String(f.spec.port), '--no-open', '--patch', f.spec.overlay];
  assert.equal(inspectPort(f.spec, { run: runner }).pid, 123);
  config.dataRoot = '/another-profile'; assert.throws(() => inspectPort(f.spec, { run: runner }), /occupied/i);
  const foreign = (_cmd, args) => ({ status: 0, stdout: args.includes('-Fp') ? 'p123\n' : 'node foreign-server.js\n' });
  assert.throws(() => inspectPort(f.spec, { run: foreign }), /occupied/i);
});

test('browser-auth output is redacted before printing', () => {
  const line = 'dsh web: http://127.0.0.1:3081/?token=secret-canary#session_token=second-secret';
  assert.equal(redactLine(line).includes('secret-canary'), false);
  assert.equal(redactLine(line).includes('second-secret'), false);
});

test('compressed session metadata uses the official header-only reader and ignores a corrupt body tail', () => {
  const f = fixture();
  renameSync(f.file, join(f.root, 'preserved-plain-session.jsonl'));
  const file = join(f.spec.profile, 'sessions/_no-cwd/session-1/session.v4.jsonl.zstd');
  mkdirSync(join(file, '..'), { recursive: true });
  const header = { type: 'session', version: 4, id: 'session-1', createdAt: 1, isSeeded: false, delegationDepth: 0 };
  const compressed = zstdCompressSync(JSON.stringify(header) + '\n', { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } });
  const original = Buffer.concat([compressed, Buffer.from('private-body-canary-invalid-zstd-tail'), Buffer.alloc(2 * 1024 * 1024, 65)]);
  writeFileSync(file, original);
  f.acceptance.continuity.sessions[0].file = file; json(f.spec.verification, f.acceptance);
  const outputs = [];
  const runner = (...args) => { const result = run(...args); outputs.push(result.stdout, result.stderr); return result; };
  assert.equal(validateRelease(f.spec, { run: runner }).sessionCount, 1);
  assert.deepEqual(readFileSync(file), original, 'Header inspection must not alter the compressed log');
  assert.equal(outputs.join('').includes('private-body-canary'), false);
  writeFileSync(file, Buffer.from('invalid compressed header'));
  assert.throws(() => validateRelease(f.spec), /metadata|header|session/i);
});

for (const value of ['Authorization: Bearer secret-canary-tail', '{"Authorization":"Bearer secret-canary-tail"}', 'password="secret canary tail"']) {
  test(`credential-bearing lines are completely suppressed: ${value.split(':')[0].split('=')[0]}`, () => {
    assert.equal(redactLine(value).includes('secret'), false);
    assert.equal(redactLine(value).includes('canary'), false);
    assert.equal(redactLine(value).includes('tail'), false);
  });
}

for (const target of ['state', 'launcher']) {
  test(`activation preserves concurrent ${target} edits made during validation`, () => {
    const f = fixture(); json(f.statePath, legacy(f)); mkdirSync(join(f.launcherPath, '..'), { recursive: true }); writeFileSync(f.launcherPath, 'previous launcher');
    const changed = target === 'state' ? JSON.stringify({ ...legacy(f), updatedAt: '2026-11-24T00:00:00Z' }) : 'new manual launcher';
    let didChange = false;
    const runner = (cmd, args, options) => {
      if (!didChange && args.some(arg => arg.endsWith('check-platform.mjs'))) { writeFileSync(target === 'state' ? f.statePath : f.launcherPath, changed); didChange = true; }
      return run(cmd, args, options);
    };
    assert.throws(() => activateRelease(f.spec, { ...f, apply: true, run: runner }), /changed|concurrent/i);
    assert.equal(readFileSync(target === 'state' ? f.statePath : f.launcherPath, 'utf8'), changed);
    assert.equal(readFileSync(target === 'state' ? f.launcherPath : f.statePath, 'utf8'), target === 'state' ? 'previous launcher' : JSON.stringify(legacy(f)));
  });
}

test('unknown previous state without profile is rejected rather than treated as a first activation', () => {
  const f = fixture(); json(f.statePath, { old: true });
  assert.throws(() => activateRelease(f.spec, { ...f, apply: true }), /Unsupported previous release|Missing previous profile/);
  assert.deepEqual(JSON.parse(readFileSync(f.statePath)), { old: true });
});

test('profile local bundle dependencies must resolve to the activated repository', () => {
  const f = fixture(), file = join(f.spec.profile, 'profiles/web/package.json');
  const manifest = JSON.parse(readFileSync(file));
  manifest.dependencies['@johnason/dsh-memory-ui'] = 'file:/old-rc5/apps/dsh-agent/browser/'; json(file, manifest);
  assert.throws(() => validateRelease(f.spec), /bundle|dependency|repository/i);
});

// The running-process path must authorize a fresh browser, not merely navigate
// to the unauthenticated root. Keep this independent from booting another host.
test('a matching running desktop release requests a native authorized browser entry', async () => {
  const f = { repo:'/isolated/repo',spec:{repositoryRoot:'/isolated/repo',node:process.execPath,profile:'/isolated/profile',workspace:'/isolated/workspace',port:39381,localOllama:true,overlay:'/isolated/profile/patch.json'} }; const reopened = [], bareUrls = [];
  const config = { mode: 'web', upstreamRoot: join(f.repo, 'third_party/deepseek-harness'), dataRoot: f.spec.profile, workspace: f.spec.workspace, localOllama: true, args: ['web','--port',String(f.spec.port),'--patch',f.spec.overlay] };
  const runner = (command, args, options) => {
    if (command === '/usr/sbin/lsof') return { status:0,stdout:'p123\n',stderr:'' };
    if (command === '/bin/ps') return { status:0,stdout:`${f.spec.node} ${join(f.repo,'apps/dsh-agent/src/native-runner.mjs')} ${JSON.stringify(config)}\n`,stderr:'' };
    if (command === '/usr/bin/open') { bareUrls.push(args); return { status:0,stdout:'',stderr:'' }; }
    return run(command,args,options);
  };
  const result = await launchRelease(f.spec,{ run:runner, validate:()=>({version:'test'}), reopen:async value => reopened.push(value) });
  assert.equal(result,0);
  assert.equal(reopened.length,1,'Reopen must request native authorization for a fresh browser');
  assert.deepEqual(reopened[0],{ dataRoot:f.spec.profile,pid:123 });
  assert.deepEqual(bareUrls,[],'No bare URL fallback may report success');
});

test('desktop validates rc.1 workspace environment identity and primary directory', () => {
  const f = fixture();
  const registry = JSON.parse(readFileSync(f.workspaceIndex));
  const row = registry.tables.workspaces['ws-1'];
  registry.tables.environments = { env: { resources: [{ kind: 'dir', path: row.path }] } };
  delete row.path;
  row.defaultEnvironmentId = 'env';
  json(f.workspaceIndex, registry);
  assert.equal(validateRelease(f.spec).status, 'passed');
  row.defaultEnvironmentId = 'missing';
  json(f.workspaceIndex, registry);
  assert.throws(() => validateRelease(f.spec), /Missing workspace environment/);
});
