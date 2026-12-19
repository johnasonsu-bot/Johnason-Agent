import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profilePackageManager, resolveProfilePnpm } from '../src/platform/profile-pnpm.mjs';
import { DEFAULT_UPSTREAM_ROOT, nativeRequire, readPlatformRelease } from '../src/platform/runtime.mjs';
import { testWebInstall } from './fixtures/pilot-install-web.mjs';

const yaml = nativeRequire()('js-yaml');
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const pilot = fileURLToPath(new URL('../../dsh-desktop-pilot/', import.meta.url));
const legacy = fileURLToPath(new URL('../node_modules/pnpm-legacy/bin/pnpm.cjs', import.meta.url));
const official = join(DEFAULT_UPSTREAM_ROOT, 'node_modules/pnpm/bin/pnpm.mjs');
const makeRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'dsh store test-')));
const read = path => readFileSync(path, 'utf8');
const run = (args, cwd) => {
  const result = spawnSync(process.execPath, args, {
    cwd, encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
  });
  assert.equal(result.status, 0, (result.stdout + result.stderr).match(/ERR_PNPM_[A-Z_]+/)?.[0] ?? 'Profile operation failed');
  return result.stdout.trim();
};

// Use a real hoisted installation. Its package cache is intentionally outside
// the caller's normal store, as happens after an isolated release is promoted.
function seed(bin) {
  const root = makeRoot();
  const dir = join(root, 'profiles/web');
  const seed = join(root, 'retained');
  const store = join(root, 'old build', 'store');
  for (const folder of [dir, seed, join(root, 'workspace')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(seed, 'package.json'), JSON.stringify({ name: 'retained', version: '1.0.0' }));
  writeFileSync(join(seed, 'marker'), 'keep this existing dependency');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies: { retained: 'file:' + seed },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }));
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n');
  run([bin, 'install', '--offline', '--ignore-scripts', '--config.store-dir=' + store], dir);
  const before = yaml.load(read(join(dir, 'node_modules/.modules.yaml')));
  assert.equal(before.storeDir.startsWith(store + '/'), true);
  return { root, dir, before };
}

test('fresh profiles use the official pinned manager without requiring legacy dependencies', () => {
  const root = makeRoot();
  const { args } = profilePackageManager();
  assert.equal('pnpm@' + run([...args, '--version'], root), readPlatformRelease().packageManager);
  assert.equal(resolveProfilePnpm(root).storeDir, undefined);
});

for (const [major, bin] of [['10', legacy], ['11', official]]) {
  test('real CLI adds Pilot without moving the recorded v' + major + ' store or changing retained files', () => {
    const { root, dir, before } = seed(bin);
    const command = [cli, 'plugin', '--profile', 'web', '--data-dir', root, '--workspace', join(root, 'workspace')];
    assert.equal(run([...command, 'store', 'path'], dir), before.storeDir);
    run([...command, 'add', 'file:' + pilot, '--ignore-scripts', '--offline'], dir);
    const installed = join(dir, 'node_modules/@johnason/dsh-desktop-pilot');
    assert.equal(JSON.parse(read(join(installed, 'package.json'))).version, '0.2.0');
    const after = yaml.load(read(join(dir, 'node_modules/.modules.yaml')));
    assert.equal(after.storeDir, before.storeDir);
    assert.equal(after.packageManager, before.packageManager);
    assert.equal(read(join(dir, 'node_modules/retained/marker')), 'keep this existing dependency');
    const lock = read(join(dir, 'pnpm-lock.yaml'));
    run([...command, 'install', '--frozen-lockfile', '--offline', '--ignore-scripts'], dir);
    assert.equal(read(join(dir, 'pnpm-lock.yaml')), lock);
  });
}

for (const [major, bin, spec] of [['10', legacy, pilot], ['11', official, 'file:' + pilot]]) {
  test('native Web installs Pilot on v' + major + ' and lists it after restart', { timeout: 90000 }, async () => {
    const { root, dir, before } = seed(bin);
    const template = new URL('../local-model-browser/cordis.patch.yml', import.meta.url);
    const original = read(template);
    const result = await testWebInstall({ root, spec });
    assert.equal(result.installed, true);
    // Inspect before the next boot can regenerate the inherited settings.
    const patch = JSON.parse(read(join(dir, 'node_modules/@johnason/dsh-local-models/cordis.patch.yml')));
    assert.equal(patch[1].config.implementation, fileURLToPath(new URL('../src/plugins/local-models/plugin.mjs', import.meta.url)));
    assert.equal(read(template), original);
    await testWebInstall({ root, verifyOnly: true });
    assert.equal(yaml.load(read(join(dir, 'node_modules/.modules.yaml'))).storeDir, before.storeDir);
    assert.equal(read(join(dir, 'node_modules/retained/marker')), 'keep this existing dependency');
  });
}

test('invalid, mismatched, missing or linked store metadata never triggers a rebuild', () => {
  const root = makeRoot();
  mkdirSync(join(root, 'node_modules'));
  const file = join(root, 'node_modules/.modules.yaml');
  const missing = join(root, 'absent/v10');
  for (const raw of ['bad: [', '{}', 'packageManager: pnpm@10.28.2\nstoreDir: relative/v10',
    'packageManager: pnpm@11.28.5\nstoreDir: ' + missing,
    'packageManager: pnpm@10.28.2\nstoreDir: ' + missing]) {
    writeFileSync(file, raw);
    assert.throws(() => resolveProfilePnpm(root), /pnpm/i);
    assert.equal(read(file), raw);
    assert.equal(existsSync(missing), false);
  }
  const unknown = join(root, 'v12');
  mkdirSync(unknown);
  writeFileSync(file, 'packageManager: pnpm@12.0.0\nstoreDir: ' + unknown);
  assert.throws(() => resolveProfilePnpm(root), /Unsupported pnpm store/);
  const other = makeRoot();
  mkdirSync(join(other, 'node_modules'));
  symlinkSync(file, join(other, 'node_modules/.modules.yaml'));
  assert.throws(() => resolveProfilePnpm(other), /metadata/);
});

test('a partial pnpm installation or linked dependency tree cannot be mistaken for a new profile', () => {
  const root = makeRoot();
  mkdirSync(join(root, 'node_modules/@johnason'), { recursive: true });
  assert.equal(resolveProfilePnpm(root).storeDir, undefined);
  mkdirSync(join(root, 'node_modules/.pnpm'));
  assert.throws(() => resolveProfilePnpm(root), /Missing pnpm profile metadata/);
  const linked = makeRoot();
  symlinkSync(join(root, 'node_modules'), join(linked, 'node_modules'));
  assert.throws(() => resolveProfilePnpm(linked), /node_modules/);
});
