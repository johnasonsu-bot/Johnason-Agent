import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLaunch } from '../src/launch-config.mjs';
import { createPluginPlan } from '../src/plugins/index.mjs';
import { prepareProfile } from '../src/profile.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const options = { homeDir: '/example/home', repoRoot, env: { PATH: process.env.PATH }, nodeVersion: '24.22.3' };
const packageName = '@johnason/dsh-desktop-pilot';

test('desktop pilot requires explicit isolated data-dir and never forwards its owned flags', () => {
  assert.throws(() => resolveLaunch(['web', '--desktop-pilot'], options), /explicit --data-dir/);
  assert.throws(() => resolveLaunch(['web', '--pilot-mailbox', '/tmp/mailbox'], options), /--desktop-pilot/);
  assert.throws(() => resolveLaunch(['doctor', '--desktop-pilot', '--data-dir', '/tmp/pilot'], options), /web.*headless/);
  assert.throws(() => resolveLaunch(['web', '--desktop-pilot', '--data-dir', '/tmp/pilot', '--pilot-mailbox', 'relative'], options), /absolute/);
  const launch = resolveLaunch(['web', '--desktop-pilot', '--data-dir', '/tmp/pilot data', '--workspace', '/tmp/pilot work', '--no-open'], options);
  assert.equal(launch.desktopPilot, true);
  assert.equal(launch.desktopPilotMailbox, '/tmp/pilot data/desktop-pilot-mailbox');
  assert.deepEqual(launch.args, ['web', '--no-open']);
  assert.equal(resolveLaunch(['web'], options).desktopPilot, undefined);
  for (const task of [
    ['explain', '--desktop-pilot', '--pilot-mailbox', '/tmp/task-text'],
    ['--model', 'local', '--desktop-pilot'],
    ['--', '--desktop-pilot'],
  ]) {
    const plain = resolveLaunch(['headless', '--data-dir', '/tmp/pilot', '--workspace', '/tmp/work', ...task], options);
    assert.equal(plain.desktopPilot, undefined);
    assert.deepEqual(plain.args, ['--profile', 'headless', ...task]);
  }
});

test('pilot is absent by default, opt-in bundle carries only profile-local mailbox configuration', () => {
  const off = createPluginPlan({ dataRoot: '/tmp/off', mode: 'web', providers: [] });
  assert.equal(off.clientBundles.some(b => b.name === packageName), false);
  const on = createPluginPlan({ dataRoot: '/tmp/on', mode: 'headless', desktopPilot: true, providers: [] });
  const bundle = on.clientBundles.find(b => b.name === packageName);
  assert.ok(bundle);
  assert.deepEqual(bundle.bundlePatches, [{ id: 'desktop-pilot', config: { enabled: true, root: '/tmp/on/desktop-pilot-mailbox' } }]);
  assert.ok(bundle.files.includes('mailbox.mjs'));
  assert.ok(bundle.files.includes('contracts.mjs'));
});

test('pilot installs once in a fresh profile and retains user disable and uninstall', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'dsh-pilot-profile-'));
  const launch = { dataRoot, upstreamRoot: join(repoRoot, 'third_party/deepseek-harness'), mode: 'web', args: ['web'], desktopPilot: true, providers: [] };
  const first = await prepareProfile(launch);
  const rows = first.rows.filter(r => r.id === 'desktop-pilot');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].config.enabled, true);
  assert.equal(rows[0].config.root, join(dataRoot, 'desktop-pilot-mailbox'));
  const profile = join(dataRoot, 'profiles/web');
  const path = join(profile, 'package.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  assert.ok(manifest.dependencies[packageName]);
  assert.ok(manifest.dsh.profile.bundles.includes(packageName));
  const ordinary = await prepareProfile({ ...launch, desktopPilot: false });
  assert.equal(ordinary.rows.find(r => r.id === 'desktop-pilot').disabled, true);
  assert.equal(ordinary.rows.find(r => r.id === 'desktop-pilot').config.enabled, false);
  const enabledAgain = await prepareProfile(launch);
  assert.notEqual(enabledAgain.rows.find(r => r.id === 'desktop-pilot').disabled, true);
  assert.equal(enabledAgain.rows.find(r => r.id === 'desktop-pilot').config.enabled, true);
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{ id: 'desktop-pilot', disabled: true }]));
  assert.equal((await prepareProfile(launch)).rows.find(r => r.id === 'desktop-pilot').disabled, true);
  delete manifest.dependencies[packageName];
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(x => x !== packageName);
  await writeFile(path, JSON.stringify(manifest));
  assert.equal((await prepareProfile(launch)).rows.some(r => r.id === 'desktop-pilot'), false);
  assert.equal(Object.hasOwn(JSON.parse(await readFile(path, 'utf8')).dependencies, packageName), false);
});
