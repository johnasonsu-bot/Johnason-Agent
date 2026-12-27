#!/usr/bin/env node
// One release record binds the desktop entry to verified code and retained data.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync,
  readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { requestBrowserEntry } from '../apps/dsh-agent/src/platform/browser-entry.mjs';

const RELEASE = 'johnason.desktop-release.v1';
const VERIFICATION = 'johnason.desktop-verification.v1';
const MANIFEST = 'mvp/src/workbench/runtime/deepseek_harness/platform-release.json';
const GENERATED = new Set(['mvp/sidecars/deepseek-harness/dist/build-receipt.json', 'mvp/src/workbench/runtime/deepseek_harness/source_manifest.json']);
const defaultState = () => join(homedir(), '.local/share/johnason-dsh-launcher/current.json');
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error('Cannot read release metadata JSON'); } };
function pathValue(value, label) {
  requireValue(typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !/[\x00-\x1f\x7f]/.test(value), `Invalid absolute ${label} path`);
  return value;
}
function privateFile(file) {
  if (existsSync(file)) requireValue(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink(), 'Release entry must be a regular file');
}
function inProfile(profile, file) {
  pathValue(file, 'profile metadata');
  const local = relative(realpathSync(profile), realpathSync(file));
  requireValue(local !== '' && local !== '..' && !local.startsWith('../') && !isAbsolute(local), 'Continuity metadata escapes target profile');
  requireValue(statSync(file).isFile() && statSync(file).size > 0, 'Empty profile metadata');
}
function environment(spec) {
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  env.PATH = `${dirname(spec.node)}:${join(spec.repositoryRoot, 'third_party/deepseek-harness/node_modules/.bin')}:${env.PATH ?? '/usr/bin:/bin:/opt/homebrew/bin'}`;
  return env;
}
function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { ...options, encoding: 'utf8', stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}
function command(run, executable, args, options, label) {
  const result = run(executable, args, options);
  requireValue(result.status === 0, `${label} failed; release entry was not changed`);
  return result.stdout.trim(); // Never relay command stderr, credentials, or raw gate output.
}

const METADATA_READER = `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const { Context } = await import(pathToFileURL(join(input.upstream, 'vendor/cordis/lib/index.js')));
  const { JsonlSessionPersistence } = await import(pathToFileURL(join(input.upstream, 'packages/session/session-persistence-jsonl/lib/index.js')));
  const ctx = new Context();
  try {
    const backend = new JsonlSessionPersistence(ctx, { root: input.root, compression: 'zstd' });
    // list() uses the official bounded first-frame metadata path, never open/read,
    // migration, event decoding, repair, profile boot, or credentials/Vault.
    const items = await backend.list();
    const wanted = new Set(input.ids);
    process.stdout.write(JSON.stringify(items.filter(item => wanted.has(item.header.id)).map(item => ({
      type: 'session', id: item.header.id, version: item.header.version,
      origin: item.header.origin, parentSession: item.header.parentSession,
      file: item.location?.path, formatStatus: item.formatStatus,
    }))));
  } finally { await ctx.fiber.dispose(); }
} catch { process.stderr.write('Session metadata inspection failed'); process.exitCode = 1; }
`;
function compressedHeaders(spec, sessions, run) {
  if (sessions.length === 0) return new Map();
  for (const { file } of sessions) inProfile(spec.profile, file);
  const output = command(run, spec.node, ['--input-type=module', '-e', METADATA_READER], {
    cwd: spec.repositoryRoot, env: environment(spec), input: JSON.stringify({
      upstream: join(spec.repositoryRoot, 'third_party/deepseek-harness'), root: join(spec.profile, 'sessions'), ids: sessions.map(entry => entry.id),
    }), timeout: 30000,
  }, 'Session metadata inspection');
  let rows; try { rows = JSON.parse(output); } catch { throw new Error('Invalid session metadata result'); }
  requireValue(Array.isArray(rows), 'Invalid session metadata result');
  return new Map(rows.map(header => [header.id, header]));
}
function assertProfileBundleSources(spec) {
  const manifest = join(spec.profile, 'profiles/web/package.json');
  inProfile(spec.profile, manifest);
  const dependencies = readJson(manifest).dependencies;
  for (const [name, directory] of [['dsh-local-models', 'local-model-browser'], ['dsh-memory-ui', 'browser'], ['dsh-model-api', 'model-api-browser']]) {
    const value = dependencies?.[`@johnason/${name}`];
    requireValue(typeof value === 'string' && value.startsWith('file:') && isAbsolute(value.slice(5))
      && resolve(value.slice(5)) === join(spec.repositoryRoot, 'apps/dsh-agent', directory), 'Profile local bundle dependency belongs to another repository');
  }
}
function continuity(spec, report, run) {
  const c = report.continuity;
  requireValue(c?.status === 'passed' && c.targetProfile === spec.profile && c.eventPrefixesUnchanged === true && Array.isArray(c.missing) && c.missing.length === 0, 'Continuity verification failed');
  for (const name of ['sourceSessionIds', 'sourceWorkspacePaths']) {
    requireValue(Array.isArray(c[name]) && c[name].length > 0 && c[name].every(value => typeof value === 'string' && value.length > 0)
      && new Set(c[name]).size === c[name].length, `Empty or invalid continuity ${name}`);
  }
  assertProfileBundleSources(spec);
  inProfile(spec.profile, c.workspaceIndex);
  const registry = readJson(c.workspaceIndex), ids = registry.global?.workspaceIds, table = registry.tables?.workspaces;
  requireValue(Array.isArray(ids) && ids.length > 0 && table && typeof table === 'object', 'Target profile workspace registry is empty');
  const records = ids.map(id => {
    const record = table[id];
    if (!record || !Object.hasOwn(record, 'defaultEnvironmentId')) return record;
    const key = record.defaultEnvironmentId;
    const environments = registry.tables.environments;
    requireValue(typeof key === 'string' && key && environments && Object.hasOwn(environments, key), 'Missing workspace environment');
    const main = environments[key]?.resources?.[0];
    requireValue(main?.kind === 'dir' && (!Object.hasOwn(record, 'path') || record.path === main.path), 'Invalid workspace directory');
    return { ...record, path: main.path };
  });
  requireValue(records.every(record => record && typeof record.path === 'string' && Array.isArray(record.sessionIds)), 'Invalid workspace registry');
  const paths = new Set(records.map(record => record.path));
  for (const path of [...c.sourceWorkspacePaths, spec.workspace]) {
    pathValue(path, 'workspace');
    requireValue(paths.has(path) && existsSync(path) && statSync(path).isDirectory(), 'A retained workspace is missing');
  }
  requireValue(Array.isArray(c.sessions), 'Session continuity metadata is missing');
  const files = new Map(c.sessions.map(entry => [entry.id, entry.file]));
  requireValue(files.size === c.sessions.length, 'Duplicate session continuity metadata');
  const compressed = compressedHeaders(spec, c.sessions.filter(entry => c.sourceSessionIds.includes(entry.id) && entry.file.endsWith('.jsonl.zstd')), run);
  const owned = new Set(records.flatMap(record => record.sessionIds));
  for (const id of c.sourceSessionIds) {
    requireValue(files.has(id), 'A retained session file is missing from continuity evidence');
    const file = files.get(id);
    requireValue(existsSync(file), 'A retained session file is missing');
    inProfile(spec.profile, file);
    let header;
    if (file.endsWith('.jsonl.zstd')) {
      header = compressed.get(id);
      requireValue(header?.formatStatus === 'current' && realpathSync(header.file) === realpathSync(file), 'Current compressed session metadata is missing or mismatched');
    } else {
      // Plain artifacts need only their first physical header, never event bodies.
      const descriptor = openSync(file, 'r'), bytes = Buffer.alloc(64 * 1024);
      let end = 0;
      try { while (end < bytes.length && readSync(descriptor, bytes, end, 1, end) === 1 && bytes[end] !== 10) end++; }
      finally { closeSync(descriptor); }
      requireValue(end > 0 && bytes[end] === 10, 'Session metadata header is incomplete');
      try { header = JSON.parse(bytes.subarray(0, end).toString('utf8')); } catch { throw new Error('Session metadata header is invalid'); }
    }
    requireValue(header.type === 'session' && header.version === 4 && header.id === id, 'Session header identity or format mismatch');
    requireValue(owned.has(id) || (header.origin === 'subagent' && typeof header.parentSession === 'string'
      && header.parentSession !== id && owned.has(header.parentSession) && c.sourceSessionIds.includes(header.parentSession)),
    'A retained session is missing from its workspace or has an invalid subagent parent');
  }
  return { sessionCount: c.sourceSessionIds.length, workspaceCount: c.sourceWorkspacePaths.length };
}

export function validateRelease(spec, { run = execute } = {}) {
  requireValue(spec?.schema === RELEASE, 'Invalid desktop release schema');
  const fields = ['schema', 'repositoryRoot', 'repositoryHead', 'officialRevision', 'node', 'python', 'profile', 'workspace', 'port', 'localOllama', 'overlay', 'verification', 'activation'];
  requireValue(Object.keys(spec).every(key => fields.includes(key)), 'Unknown desktop release field');
  for (const name of ['repositoryRoot', 'node', 'python', 'profile', 'workspace', 'overlay', 'verification']) pathValue(spec[name], name);
  requireValue(/^[a-f0-9]{40}$/.test(spec.repositoryHead) && /^[a-f0-9]{40}$/.test(spec.officialRevision), 'Invalid exact revision');
  requireValue(Number.isInteger(spec.port) && spec.port > 0 && spec.port <= 65535 && typeof spec.localOllama === 'boolean', 'Invalid launch parameters');
  for (const name of ['repositoryRoot', 'profile', 'workspace']) requireValue(existsSync(spec[name]) && statSync(spec[name]).isDirectory(), `Missing ${name} directory`);
  for (const name of ['node', 'python', 'overlay', 'verification']) requireValue(existsSync(spec[name]) && statSync(spec[name]).isFile(), `Missing ${name} file`);
  const options = { cwd: spec.repositoryRoot, env: environment(spec) };
  const git = (...args) => command(run, 'git', args, options, 'Repository verification');
  requireValue(realpathSync(git('rev-parse', '--show-toplevel')) === realpathSync(spec.repositoryRoot), 'Repository root mismatch');
  requireValue(git('rev-parse', 'HEAD') === spec.repositoryHead, 'Repository HEAD drift');
  // Porcelain columns include leading spaces; trim() would corrupt the first
  // modified path and incorrectly reject generated provenance after a commit.
  const status = run('git', ['status', '--porcelain=v1', '--untracked-files=all'], options);
  requireValue(status.status === 0, 'Cannot verify candidate worktree status');
  const changes = status.stdout.split('\n').filter(Boolean);
  requireValue(changes.every(line => GENERATED.has(line.slice(3))), 'Candidate source has unverified changes');
  const release = readJson(join(spec.repositoryRoot, MANIFEST));
  const gitlink = git('ls-tree', 'HEAD', 'third_party/deepseek-harness').match(/^160000 commit ([a-f0-9]{40})\s/)?.[1];
  requireValue(release.revision === spec.officialRevision && gitlink === spec.officialRevision, 'Official revision or gitlink mismatch');
  const report = readJson(spec.verification);
  requireValue(report.schema === VERIFICATION && report.status === 'passed', 'Acceptance status is not passed');
  for (const name of ['repositoryRoot', 'repositoryHead', 'officialRevision']) requireValue(report[name] === spec[name], `Acceptance ${name} mismatch`);
  for (const name of ['officialBuild', 'app', 'sidecar', 'ecosystem', 'ollama']) {
    const check = report.checks?.[name];
    requireValue(check?.status === 'passed', `Acceptance ${name} has not passed`);
    pathValue(check.evidence, 'evidence');
    requireValue(existsSync(check.evidence) && statSync(check.evidence).isFile() && statSync(check.evidence).size > 0, `Acceptance ${name} evidence is missing`);
  }
  if (spec.activation !== undefined) {
    requireValue(spec.activation.status === 'active' && spec.activation.verificationSha256 === digest(spec.verification)
      && spec.activation.overlaySha256 === digest(spec.overlay), 'Activated verification or overlay drift');
  }
  const nodeVersion = command(run, spec.node, ['--version'], options, 'Node version verification');
  const upstreamPackage = join(spec.repositoryRoot, 'third_party/deepseek-harness/package.json');
  const engine = readJson(upstreamPackage).engines?.node;
  const { satisfies } = createRequire(upstreamPackage)('semver');
  requireValue(typeof engine === 'string' && satisfies(nodeVersion, engine), 'Node runtime does not satisfy the pinned official engine');
  const platform = command(run, spec.node, [join(spec.repositoryRoot, 'apps/dsh-agent/scripts/check-platform.mjs')], options, 'Platform gate');
  requireValue(JSON.parse(platform).boundaries === 'passed', 'Platform gate did not pass');
  const doctor = command(run, spec.node, [join(spec.repositoryRoot, 'apps/dsh-agent/src/cli.mjs'), 'doctor'], options, 'Build doctor');
  requireValue(doctor.includes('DSH native build artifacts are ready.'), 'Build doctor did not confirm readiness');
  const source = command(run, spec.python, [join(spec.repositoryRoot, 'mvp/scripts/verify_deepseek_harness_source.py')],
    { ...options, env: { ...options.env, PYTHONPATH: join(spec.repositoryRoot, 'mvp/src') } }, 'Python source gate');
  requireValue(JSON.parse(source).decision === 'GO_DSH_SOURCE_READY', 'Python source gate did not confirm readiness');
  const retained = continuity(spec, report, run);
  return { status: 'passed', version: release.version, ...retained };
}

const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
function launcher(statePath) {
  return `#!/bin/zsh\nset -eu\nstate=${shellQuote(statePath)}\naction=launch\nif [ "$#" -eq 1 ] && [ "$1" = --check ]; then\n  action=check\nelif [ "$#" -ne 0 ]; then\n  echo 'Only --check is supported.' >&2\n  exit 1\nfi\nnode=$(/usr/bin/plutil -extract node raw -o - "$state")\nrepository=$(/usr/bin/plutil -extract repositoryRoot raw -o - "$state")\nexec "$node" "$repository/scripts/desktop-release.mjs" "$action" --state "$state"\n`;
}
function snapshot(file) {
  privateFile(file);
  return existsSync(file) ? readFileSync(file) : null;
}
function unchanged(file, expected) {
  const current = snapshot(file);
  requireValue(current === null ? expected === null : expected !== null && current.equals(expected), 'Concurrent release entry changed; activation stopped');
}
function previousRelease(bytes) {
  if (bytes === null) return undefined;
  let previous; try { previous = JSON.parse(bytes); } catch { throw new Error('Unsupported previous release state'); }
  const legacyFields = ['updatedAt', 'verification', 'launcherSha256', 'repositoryHead', 'officialRevision', 'profile', 'port'];
  const legacy = previous?.schema === undefined && Object.keys(previous ?? {}).sort().join() === legacyFields.sort().join()
    && typeof previous.updatedAt === 'string' && /^[a-f0-9]{64}$/.test(previous.launcherSha256);
  requireValue(previous?.schema === RELEASE || legacy, 'Unsupported previous release state');
  requireValue(typeof previous.profile === 'string' && isAbsolute(previous.profile), 'Missing previous profile identity');
  requireValue(/^[a-f0-9]{40}$/.test(previous.repositoryHead) && /^[a-f0-9]{40}$/.test(previous.officialRevision)
    && Number.isInteger(previous.port) && previous.port > 0 && previous.port <= 65535, 'Unsupported previous release identity');
  pathValue(previous.verification, 'previous verification');
  return previous;
}
function verifyProfileTransition(previous, spec) {
  if (previous === undefined || previous.profile === spec.profile) return;
  const continuity = readJson(spec.verification).continuity, migration = continuity.migration;
  requireValue(migration?.status === 'passed' && migration.fromProfile === previous.profile && migration.toProfile === spec.profile
    && migration.credentialHandling === 'reauthorized-for-target-profile', 'Profile switch requires explicit migration evidence and target-profile reauthorization');
  const baseline = readJson(previous.verification).continuity;
  for (const field of ['sourceSessionIds', 'sourceWorkspacePaths']) {
    requireValue(Array.isArray(baseline[field]) && baseline[field].length > 0 && Array.isArray(migration[field])
      && baseline[field].every(value => migration[field].includes(value) && continuity[field].includes(value)), 'Profile migration baseline is incomplete');
  }
}
function atomicWrite(file, content, mode, expected) {
  const staged = `${file}.pending-${randomUUID()}`;
  writeFileSync(staged, content, { flag: 'wx', mode });
  unchanged(file, expected);
  renameSync(staged, file);
}

export function activateRelease(spec, { statePath = defaultState(), launcherPath = join(homedir(), 'Desktop/启动 Johnason Agent 新版.command'), apply = false, run = execute } = {}) {
  pathValue(statePath, 'state'); pathValue(launcherPath, 'launcher');
  requireValue(statePath !== launcherPath, 'State and launcher must be distinct');
  // Capture before slow validation, then compare the same bytes under the lock.
  // An operator's intervening edit must never become our implicit overwrite base.
  const oldState = snapshot(statePath), oldLauncher = snapshot(launcherPath);
  const previous = previousRelease(oldState);
  const evidence = new Map([spec.verification, spec.overlay].map(file => [file, snapshot(file)]));
  const validation = validateRelease(spec, { run });
  const compare = () => { unchanged(statePath, oldState); unchanged(launcherPath, oldLauncher); for (const [file, bytes] of evidence) unchanged(file, bytes); };
  compare(); verifyProfileTransition(previous, spec);
  if (!apply) return { ...validation, status: 'validated', applied: false };
  mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(launcherPath), { recursive: true, mode: 0o700 });
  const lock = `${statePath}.activation-lock`;
  try { mkdirSync(lock, { mode: 0o700 }); } catch { throw new Error('Another activation holds the release lock'); }
  const backupDirectory = mkdtempSync(join(dirname(statePath), 'activation-'));
  const written = new Map();
  try {
    compare(); verifyProfileTransition(previousRelease(snapshot(statePath)), spec);
    compare();
    if (oldState !== null) writeFileSync(join(backupDirectory, 'current.json'), oldState, { mode: 0o600, flag: 'wx' });
    if (oldLauncher !== null) writeFileSync(join(backupDirectory, 'launcher.command'), oldLauncher, { mode: 0o700, flag: 'wx' });
    const current = { ...spec, activation: { status: 'active', activatedAt: new Date().toISOString(), backupDirectory,
      verificationSha256: digest(spec.verification), overlaySha256: digest(spec.overlay) } };
    // Both entries are backed up first. The stable launcher can read either the
    // old record or the new record during publication; it never embeds a checkout.
    compare();
    const launcherBytes = Buffer.from(launcher(statePath)), stateBytes = Buffer.from(JSON.stringify(current, null, 2) + '\n');
    atomicWrite(launcherPath, launcherBytes, 0o700, oldLauncher); written.set(launcherPath, launcherBytes);
    unchanged(launcherPath, launcherBytes);
    for (const [file, bytes] of evidence) unchanged(file, bytes);
    atomicWrite(statePath, stateBytes, 0o600, oldState); written.set(statePath, stateBytes);
    writeFileSync(join(backupDirectory, 'activation.json'), JSON.stringify({ status: 'active', statePath, launcherPath, repositoryHead: spec.repositoryHead }, null, 2), { mode: 0o600 });
    return { ...validation, status: 'active', backupDirectory };
  } catch (error) {
    let rollbackComplete = true;
    for (const [file, original, saved, mode] of [[statePath, oldState, 'current.json', 0o600], [launcherPath, oldLauncher, 'launcher.command', 0o700]]) {
      if (!written.has(file)) continue;
      try {
        unchanged(file, written.get(file));
        if (original !== null) atomicWrite(file, original, mode, written.get(file));
        else renameSync(file, join(backupDirectory, `unpublished-${saved}`));
      } catch { rollbackComplete = false; } // Preserve any newer external edit.
    }
    writeFileSync(join(backupDirectory, 'activation.json'), JSON.stringify({ status: 'failed', rollbackComplete }), { mode: 0o600 });
    if (written.size === 0) throw error;
    throw new Error(rollbackComplete ? 'Activation publication failed; prior entries restored; see receipt' : 'Activation publication conflicted; newer edits preserved; inspect receipt');
  } finally { renameSync(lock, join(backupDirectory, 'completed-lock')); }
}

export function launchArguments(spec) {
  return [join(spec.repositoryRoot, 'apps/dsh-agent/src/cli.mjs'), 'web', '--data-dir', spec.profile, '--workspace', spec.workspace,
    ...(spec.localOllama ? ['--local-ollama'] : []), '--port', String(spec.port), '--patch', spec.overlay];
}
function matchingWebArguments(args, spec) {
  if (!Array.isArray(args) || args[0] !== 'web') return false;
  const options = new Map();
  for (let index = 1; index < args.length; index++) {
    const option = args[index];
    if (options.has(option) || !['--port', '--patch', '--no-open'].includes(option)) return false;
    options.set(option, option === '--no-open' ? true : args[++index]);
  }
  return options.get('--port') === String(spec.port) && options.get('--patch') === spec.overlay;
}
export function inspectPort(spec, { run = execute } = {}) {
  const result = run('/usr/sbin/lsof', ['-nP', `-iTCP:${spec.port}`, '-sTCP:LISTEN', '-Fp']);
  if (result.status === 1 && result.stdout.trim() === '') return { status: 'free' };
  requireValue(result.status === 0, 'Cannot inspect desktop port');
  const pids = [...new Set(result.stdout.split('\n').filter(line => /^p\d+$/.test(line)).map(line => Number(line.slice(1))))];
  requireValue(pids.length === 1, 'Port is occupied by an unverified process');
  const line = command(run, '/bin/ps', ['-ww', '-p', String(pids[0]), '-o', 'command='], {}, 'Process identity inspection');
  const marker = `${join(spec.repositoryRoot, 'apps/dsh-agent/src/native-runner.mjs')} `;
  const offset = line.indexOf(marker);
  let config;
  try { if (offset > 0 && line.startsWith(`${spec.node} `)) config = JSON.parse(line.slice(offset + marker.length)); } catch { /* fail closed */ }
  requireValue(config?.mode === 'web' && config.upstreamRoot === join(spec.repositoryRoot, 'third_party/deepseek-harness')
    && config.dataRoot === spec.profile && config.workspace === spec.workspace && Boolean(config.localOllama) === spec.localOllama
    && matchingWebArguments(config.args, spec), 'Port is occupied by another or unverifiable release; no process was stopped');
  return { status: 'matching', pid: pids[0] };
}
export function redactLine(line) {
  if (/(?:authorization|[a-z_-]*token|[a-z_-]*password|[a-z_-]*secret|api[_-]?key|(?:set-)?cookie)["']?\s*[:=]/i.test(line)) return '[sensitive runtime output hidden]';
  return line.replace(/https?:\/\/[^\s<>"']+/g, value => {
    try { const url = new URL(value); return url.search || url.hash ? `${url.origin}/[authentication URL hidden]` : value; } catch { return '[URL hidden]'; }
  }).replace(/((?:token|password|secret|authorization)["']?\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]');
}
export async function launchRelease(spec, { run = execute, validate = validateRelease, reopen = requestBrowserEntry } = {}) {
  const check = validate(spec, { run });
  process.stdout.write(`DSH ${check.version}\nRepository: ${spec.repositoryRoot}\nHEAD: ${spec.repositoryHead}\nOfficial: ${spec.officialRevision}\nProfile: ${spec.profile}\nWorkspace: ${spec.workspace}\n`);
  const occupied = inspectPort(spec, { run });
  if (occupied.status === 'matching') {
    await reopen({ dataRoot: spec.profile, pid: occupied.pid });
    process.stdout.write(`Reusing verified DSH process ${occupied.pid}; a native authorized browser entry was opened.\n`);
    return 0;
  }
  const child = spawn(spec.node, launchArguments(spec), { cwd: spec.workspace, env: environment(spec), stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) {
    let pending = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) { process.stdout.write(redactLine(pending.slice(0, end)) + '\n'); pending = pending.slice(end + 1); }
      if (pending.length > 65536) { pending = ''; process.stdout.write('[long runtime output omitted]\n'); }
    });
    stream.on('end', () => { if (pending) process.stdout.write(redactLine(pending) + '\n'); });
  }
  return await new Promise(resolveExit => {
    child.once('error', () => resolveExit(1));
    child.once('exit', code => resolveExit(code ?? 1));
  });
}
export function parseArgs(args) {
  const [mode, ...rest] = args;
  requireValue(['check', 'activate', 'launch'].includes(mode), 'Use check, activate --spec FILE [--apply], or launch');
  const result = { mode, apply: false, statePath: defaultState() };
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index];
    if (flag === '--apply' && mode === 'activate') result.apply = true;
    else if (['--state', '--spec', '--launcher'].includes(flag)) {
      requireValue(rest[index + 1] && !rest[index + 1].startsWith('--'), `Missing ${flag} value`);
      result[{ '--state': 'statePath', '--spec': 'specPath', '--launcher': 'launcherPath' }[flag]] = resolve(rest[++index]);
    } else throw new Error(`Unknown argument: ${flag}`);
  }
  requireValue(mode !== 'activate' || result.specPath, 'activate requires --spec');
  requireValue(mode !== 'launch' || !result.specPath, 'launch reads the active state only');
  requireValue(mode === 'activate' || !result.launcherPath, '--launcher requires activate');
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const spec = readJson(options.specPath ?? options.statePath);
    if (options.mode === 'launch') process.exitCode = await launchRelease(spec);
    else console.log(JSON.stringify(options.mode === 'activate' ? activateRelease(spec, options) : validateRelease(spec), null, 2));
  } catch (error) { console.error(redactLine(error.message)); process.exitCode = 1; }
}
