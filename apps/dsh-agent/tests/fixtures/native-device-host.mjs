// Test-only IPC controller around the same native composition root used by CLI.
// No controller route is mounted on HTTP and no credential leaves this process.
import assert from 'node:assert/strict';
import { runNative } from '../../src/native-runner.mjs';
import { loadLaunchPlatform } from '../../src/platform/launch-platform.mjs';

const config = JSON.parse(process.argv[2]);
const platform = await loadLaunchPlatform(config.upstreamRoot);
let root;
const runProfile = platform.runProfile;
platform.runProfile = async options => {
  const result = await runProfile(options);
  root = result.ctx;
  return result;
};
await runNative(config, { platform });
assert.ok(root);
process.once('SIGTERM', () => { if (process.connected) process.disconnect(); });

let pending = Promise.resolve();
process.on('message', message => {
  pending = pending.then(async () => {
    const { id, plugin } = message ?? {};
    if (typeof id !== 'string' || !['credentials', 'authentication-token'].includes(plugin)) return;
    try {
      const loader = root.get('loader');
      const entry = loader.resolve(`include:${plugin}`);
      assert.equal(entry.disabled, false);
      const originalFiber = entry.fiber;
      const originalProvider = plugin === 'credentials' ? root.get('credentials') : undefined;
      if (plugin === 'credentials') assert.ok(originalProvider);
      await entry.update({ disabled: true });
      await loader.await();
      await entry.update({ disabled: false });
      await loader.await();
      assert.ok(entry.fiber?.uid);
      assert.notEqual(entry.fiber, originalFiber);
      if (plugin === 'credentials') assert.notEqual(root.get('credentials'), originalProvider);
      process.send?.({ id, ok: true, plugin });
    } catch (error) {
      process.send?.({ id, ok: false, errorName: error.name, errorCode: error.code ?? null });
    }
  }).catch(() => {});
});

