import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative } from '../src/native-runner.mjs';
import { nativeLoaderOptions } from '../src/platform/runtime.mjs';

test('native parser exits before constructing plugins, composing profiles, or capturing credentials', async () => {
  for (const exitCode of [0, 1, 2]) {
    const dependencies = {
      platform: { parseArgs: () => ({ mode: 'exit', exitCode }) },
      get plugins() { assert.fail('Exit-only invocation must not construct local plugins'); },
      prepareProfile() { assert.fail('Exit-only invocation must not write the profile'); },
    };
    assert.equal(await runNative({ args: [] }, dependencies), exitCode);
  }
});

test('real native launcher help and version exit without populating the isolated profile', () => {
  const runner = fileURLToPath(new URL('../src/native-runner.mjs', import.meta.url));
  const upstreamRoot = fileURLToPath(new URL('../../../third_party/deepseek-harness', import.meta.url));
  const { hook, tsconfig } = nativeLoaderOptions(upstreamRoot);
  const { version } = JSON.parse(readFileSync(new URL('../../../third_party/deepseek-harness/apps/cli/package.json', import.meta.url), 'utf8'));
  for (const option of ['--help', '--version']) {
    const dataRoot = mkdtempSync(join(tmpdir(), 'dsh-exit-only-'));
    const result = spawnSync(process.execPath, ['--import', hook, runner,
      JSON.stringify({ mode: 'web', upstreamRoot, dataRoot, args: [option] })], {
      env: { PATH: process.env.PATH, HOME: dataRoot, TSX_TSCONFIG_PATH: tsconfig }, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    if (option === '--help') assert.match(result.stdout, /Usage|Options|dsh web/i);
    else assert.equal(result.stdout.trim(), version);
    assert.deepEqual(readdirSync(dataRoot), [], 'Help/version must not create profiles, Vault, plugins or sessions');
  }
});
