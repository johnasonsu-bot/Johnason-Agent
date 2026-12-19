// The native profile manager sets cwd to the selected profile for every operation.
// Resolve at invocation time, under its package lock, not once at Web startup.
import { lstatSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_UPSTREAM_ROOT, nativeRequire, readPlatformRelease } from './runtime.mjs';

const entry = fileURLToPath(import.meta.url);
const agent = fileURLToPath(new URL('../../', import.meta.url));

// A first add can rematerialize a local file: dependency from its pristine
// template. Keep the launcher's inherited settings across that replacement,
// without writing through a link to the source or masking user edits.
function inheritedPatches(dir) {
  const patches = [];
  for (const [name, id, source] of [
    ['dsh-local-models', 'local-models', join(agent, 'local-model-browser')],
    ['dsh-desktop-pilot', 'desktop-pilot', join(agent, '../dsh-desktop-pilot')],
  ]) {
    const file = join(dir, 'node_modules/@johnason', name, 'cordis.patch.yml');
    let previous, rows;
    try {
      if (realpathSync(file) !== file || !lstatSync(file).isFile()) continue;
      previous = readFileSync(file, 'utf8');
      rows = JSON.parse(previous);
    } catch { continue; } // absent or not a launcher-generated patch
    if (!Array.isArray(rows) || rows.length !== 2 || rows[1]?.id !== id) continue;
    const path = id === 'local-models' ? rows[1].config?.implementation : rows[1].config?.root;
    if (typeof path !== 'string' || !isAbsolute(path)) continue;
    const config = id === 'local-models' ? { implementation: path } : { enabled: true, root: path };
    const template = readFileSync(join(source, 'cordis.patch.yml'), 'utf8');
    const yaml = nativeRequire()('js-yaml');
    if (!isDeepStrictEqual(rows, [...yaml.load(template, { schema: yaml.JSON_SCHEMA }), { id, config }])) continue;
    patches.push(() => {
      let current;
      try {
        if (realpathSync(file) !== file || !lstatSync(file).isFile()) return;
        current = readFileSync(file, 'utf8');
      } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      if (current !== template) return;
      // pnpm may hardlink even file: packages. Publish a new inode so the
      // checkout, package store and other profiles cannot be altered.
      const temporary = file + '.' + randomUUID();
      writeFileSync(temporary, previous, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    });
  }
  return patches;
}

export function profilePackageManager() {
  return { command: process.execPath, args: [entry], env: {} };
}

function existingStore(dir) {
  const modules = join(dir, 'node_modules');
  const parent = lstatSync(modules, { throwIfNoEntry: false });
  if (!parent) return;
  if (!parent.isDirectory()) throw Error('Invalid pnpm profile node_modules directory');
  const file = join(modules, '.modules.yaml');
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) {
    // A fresh launcher can already have locally generated bundles. A pnpm
    // virtual store, however, is evidence of a previous installation.
    if (lstatSync(join(modules, '.pnpm'), { throwIfNoEntry: false })) {
      throw Error('Missing pnpm profile metadata. Restore .modules.yaml before managing this profile.');
    }
    return;
  }
  if (!info.isFile() || info.size > 8 * 1024 * 1024) throw Error('Invalid pnpm profile metadata');
  const yaml = nativeRequire()('js-yaml');
  let metadata;
  try { metadata = yaml.load(readFileSync(file, 'utf8'), { schema: yaml.JSON_SCHEMA }); }
  catch { throw Error('Invalid pnpm profile YAML'); }
  const { packageManager, storeDir } = metadata ?? {};
  const match = typeof packageManager === 'string' && /^pnpm@(\d+)\.\d+\.\d+$/.exec(packageManager);
  if (!match || typeof storeDir !== 'string' || !isAbsolute(storeDir) || resolve(storeDir) !== storeDir
    || /[\x00-\x1f\x7f]/.test(storeDir) || basename(storeDir) !== 'v' + match[1]) {
    throw Error('Profile pnpm version and absolute store directory must agree');
  }
  let store;
  try { store = statSync(storeDir); } catch { /* do not silently create a missing historical store */ }
  if (!store?.isDirectory()) throw Error('Recorded pnpm store is unavailable. Restore the store or stage a frozen install in a new profile.');
  return { major: match[1], storeDir };
}

export function resolveProfilePnpm(dir) {
  const store = existingStore(dir);
  const official = readPlatformRelease().packageManager.slice('pnpm@'.length);
  const legacy = store?.major === '10';
  const expected = legacy
    ? JSON.parse(readFileSync(join(agent, 'package.json'), 'utf8')).dependencies['pnpm-legacy'].slice('npm:pnpm@'.length)
    : official;
  if (store && store.major !== expected.split('.')[0]) throw Error('Unsupported pnpm store version. Stage a frozen install in a new profile.');
  // Only installation-owned packages are executable. Never load code from the
  // profile's .bin, its store, or the executable found first on the shell PATH.
  const root = legacy ? join(agent, 'node_modules/pnpm-legacy') : join(DEFAULT_UPSTREAM_ROOT, 'node_modules/pnpm');
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { /* explain next step below */ }
  if (manifest?.name !== 'pnpm' || manifest.version !== expected) {
    throw Error('Expected pnpm ' + expected + '. ' + (legacy
      ? 'Install the locked apps/dsh-agent dependencies before managing this profile.'
      : 'Build the pinned DSH checkout before managing this profile.'));
  }
  const flags = [legacy ? '--config.manage-package-manager-versions=false' : '--config.pm-on-fail=error'];
  // pnpm itself appends the version suffix. The original absolute base may
  // differ from both the login shell's and the build machine's default.
  if (store) flags.push('--config.store-dir=' + dirname(store.storeDir));
  return { bin: join(root, legacy ? 'bin/pnpm.cjs' : 'bin/pnpm.mjs'), flags, version: expected, storeDir: store?.storeDir };
}

if (process.argv[1] && resolve(process.argv[1]) === entry) {
  try {
    const { bin, flags } = resolveProfilePnpm(process.cwd());
    const patches = inheritedPatches(process.cwd());
    // pnpm may explicitly exit. Restore before the parent observes successful
    // completion and asks the native manager to hot-reload the profile.
    process.once('exit', () => {
      try { for (const restore of patches) restore(); }
      catch {
        console.error('DSH could not preserve the installed plugin settings. Check the profile before retrying.');
        process.exitCode = 1;
      }
    });
    process.argv.splice(1, 1, bin, ...flags);
    // Stay in the package manager's child process so shutdown and cancellation
    // reach pnpm directly, including the native Web manager's process group.
    await import(pathToFileURL(bin).href);
  } catch (error) {
    console.error('DSH profile pnpm: ' + error.message);
    process.exitCode = 1;
  }
}
