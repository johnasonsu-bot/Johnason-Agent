import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const moduleUrl = new URL('../src/launch-config.mjs', import.meta.url)

async function loadLauncher() {
  return import(moduleUrl).catch(() => ({}))
}

const baseOptions = {
  homeDir: '/tmp/user home',
  repoRoot: '/tmp/repo root',
  env: {
    PATH: '/usr/bin',
    HOME: '/tmp/user home',
    LANG: 'zh_CN.UTF-8',
    DSH_HOME: '/tmp/old-dsh',
    DEEPSEEK_API_KEY: 'synthetic-secret-do-not-use',
    AWS_SECRET_ACCESS_KEY: 'synthetic-secret-do-not-use',
  },
  nodeVersion: '24.22.3',
}

test('exports the launch resolver and defaults to an isolated data root', async () => {
  const mod = await loadLauncher()
  assert.equal(typeof mod.resolveLaunch, 'function')

  const result = mod.resolveLaunch(['web'], baseOptions)
  assert.equal(result.mode, 'web')
  assert.equal(result.dataRoot, '/tmp/user home/.johnason-dsh')
  assert.equal(result.upstreamRoot, '/tmp/repo root/third_party/deepseek-harness')
})

test('preserves paths with spaces and translates owned web options', async () => {
  const { resolveLaunch } = await loadLauncher()
  const result = resolveLaunch([
    'web', '--data-dir', '/tmp/data root', '--workspace', '/tmp/work space',
    '--port', '4310', '--no-open',
  ], baseOptions)

  assert.equal(result.dataRoot, '/tmp/data root')
  assert.equal(result.workspace, '/tmp/work space')
  assert.deepEqual(result.args, ['web', '--port', '4310', '--no-open'])
})

test('does not inherit old DSH_HOME or credential-like environment variables', async () => {
  const { resolveLaunch } = await loadLauncher()
  const result = resolveLaunch(['web'], baseOptions)

  assert.deepEqual(result.env, {
    PATH: '/usr/bin',
    HOME: '/tmp/user home',
    LANG: 'zh_CN.UTF-8',
    DSH_HOME: '/tmp/user home/.johnason-dsh',
    DSH_TELEMETRY_DISABLED: '1',
  })
  assert.equal('DEEPSEEK_API_KEY' in result.env, false)
  assert.equal('AWS_SECRET_ACCESS_KEY' in result.env, false)
})

test('headless requires an explicit workspace and forwards the task verbatim', async () => {
  const { resolveLaunch } = await loadLauncher()
  assert.throws(
    () => resolveLaunch(['headless', 'hello'], baseOptions),
    /workspace/i,
  )

  const result = resolveLaunch(
    ['headless', '--workspace', '/tmp/work space', 'write', 'a file'],
    baseOptions,
  )
  assert.deepEqual(result.args, ['--profile', 'headless', 'write', 'a file'])
})

test('plugin requires a workspace and forwards only plugin arguments', async () => {
  const { resolveLaunch } = await loadLauncher()
  const result = resolveLaunch(
    ['plugin', '--workspace', '/tmp/plugin work', '--profile', 'tui', 'add', '@example/tool'],
    baseOptions,
  )
  assert.equal(result.mode, 'plugin')
  assert.deepEqual(result.args, ['plugin', '--profile', 'tui', 'add', '@example/tool'])
})

test('rejects Node versions outside the pinned official release engine range', async () => {
  const { resolveLaunch } = await loadLauncher()
  for (const nodeVersion of ['20.19.0', '22.20.0', '23.0.0', '24.9.0', '24.14.1', '24.22.2', '25.99.0', '26.0.0', '26.13.0', '26.13.1-rc.1']) {
    assert.throws(() => resolveLaunch(['web'], { ...baseOptions, nodeVersion }), /Node.*unsupported/i, nodeVersion)
  }
  for (const nodeVersion of ['24.22.3', '24.22.4', '24.23.0', '26.13.1', '26.14.0', '27.0.0']) {
    assert.doesNotThrow(() => resolveLaunch(['web'], { ...baseOptions, nodeVersion }), nodeVersion)
  }
})

test('rejects malformed options and unknown modes', async () => {
  const { resolveLaunch } = await loadLauncher()
  assert.throws(() => resolveLaunch(['web', '--port', '0'], baseOptions), /port/i)
  assert.throws(() => resolveLaunch(['web', '--port', '65536'], baseOptions), /port/i)
  assert.throws(() => resolveLaunch(['web', '--port'], baseOptions), /--port.*value/i)
  assert.throws(() => resolveLaunch(['web', '--workspace'], baseOptions), /--workspace.*value/i)
  assert.throws(() => resolveLaunch(['web', '--wat'], baseOptions), /unknown option/i)
  assert.throws(() => resolveLaunch(['serve'], baseOptions), /unknown mode/i)
})

test('doctor reports absent and present native build artifacts', async () => {
  const { resolveLaunch } = await loadLauncher()
  const repoRoot = mkdtempSync(join(tmpdir(), 'dsh doctor repo '))
  const missing = resolveLaunch(['doctor'], { ...baseOptions, repoRoot })
  assert.equal(missing.mode, 'doctor')
  assert.equal(missing.built, false)
  assert.match(missing.diagnostics.join('\n'), /CLI build artifact.*missing/i)
  assert.match(missing.diagnostics.join('\n'), /Web build artifact.*missing/i)

  mkdirSync(join(repoRoot, 'third_party/deepseek-harness/apps/cli/lib'), { recursive: true })
  mkdirSync(join(repoRoot, 'third_party/deepseek-harness/apps/web/dist'), { recursive: true })
  writeFileSync(join(repoRoot, 'third_party/deepseek-harness/apps/cli/lib/bin.js'), '')
  writeFileSync(join(repoRoot, 'third_party/deepseek-harness/apps/web/dist/index.html'), '')
  const present = resolveLaunch(['doctor'], { ...baseOptions, repoRoot })
  assert.equal(present.built, true)
  assert.deepEqual(present.diagnostics, [])
})

test('CLI non-TTY headless fails with visible unlock instructions and no secret', () => {
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
  const dataRoot = mkdtempSync(join(tmpdir(), 'dsh headless '))
  const result = spawnSync(process.execPath, [cli, 'headless', '--data-dir', dataRoot, '--workspace', dataRoot, 'Say hello'], {
    encoding: 'utf8',
    timeout: 30000,
    env: { PATH: process.env.PATH, HOME: '/tmp/user' },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Web.*vault.*unlock|interactive terminal unlock/)
  assert.doesNotMatch(result.stderr, /synthetic-secret-do-not-use/)
})

test('headless preserves native profile, overlay and application flags', async () => {
  const { resolveLaunch } = await loadLauncher()
  const result = resolveLaunch(['headless', '--workspace', '/tmp/example', '--profile', 'custom', '--patch', '/tmp/extra.yml', '--model', 'local', 'hello'], baseOptions)
  assert.deepEqual(result.args, ['--profile', 'custom', '--patch', '/tmp/extra.yml', '--model', 'local', 'hello'])
})

test('headless recognizes explicit profiles only in the native launcher prefix', async () => {
  const { resolveLaunch } = await loadLauncher()
  for (const [input, expected] of [
    [['--profile=custom', 'hello'], ['--profile=custom', 'hello']],
    [['--patch', '/tmp/extra.yml', '--profile', 'custom', 'hello'], ['--patch', '/tmp/extra.yml', '--profile', 'custom', 'hello']],
    [['--from-default-profile=headless', '--profile', 'custom', 'hello'], ['--from-default-profile=headless', '--profile', 'custom', 'hello']],
    [['--', '--profile', 'task text', '--systems', '/tmp/task'], ['--profile', 'headless', '--', '--profile', 'task text', '--systems', '/tmp/task']],
    [['explain', '--profile', 'custom'], ['--profile', 'headless', 'explain', '--profile', 'custom']],
    [['--model', 'local', '--profile', 'custom'], ['--profile', 'headless', '--model', 'local', '--profile', 'custom']],
    [['--patch', '/tmp/--profile', 'hello'], ['--profile', 'headless', '--patch', '/tmp/--profile', 'hello']],
  ]) {
    const result = resolveLaunch(['headless', '--workspace', '/tmp/example', ...input], baseOptions)
    assert.deepEqual(result.args, expected, JSON.stringify(input))
  }
})

test('systems and core paths retain only the trusted provider environment', async () => {
  const { resolveLaunch } = await loadLauncher()
  const env = { ...baseOptions.env, DB_HOST: '127.0.0.1', DB_NAME: 'fixture', JWT_EXPIRES_IN: '1h' }
  const result = resolveLaunch(['headless', '--workspace', '/tmp/work space', '--systems', '/tmp/systems.json', '--core', '/tmp/core.mjs', '--profile', 'custom', '--', 'task'], { ...baseOptions, env })
  assert.equal(result.systemsPath, '/tmp/systems.json')
  assert.equal(result.corePath, '/tmp/core.mjs')
  assert.deepEqual(result.args, ['--profile', 'custom', '--', 'task'])
  assert.deepEqual(result.env, {
    PATH: '/usr/bin', HOME: '/tmp/user home', LANG: 'zh_CN.UTF-8',
    DB_HOST: '127.0.0.1', DB_NAME: 'fixture', JWT_EXPIRES_IN: '1h',
    DSH_HOME: '/tmp/user home/.johnason-dsh', DSH_TELEMETRY_DISABLED: '1',
  })
  const ordinary = resolveLaunch(['web'], { ...baseOptions, env })
  assert.equal('DB_HOST' in ordinary.env, false)
  assert.equal('JWT_EXPIRES_IN' in ordinary.env, false)
})

test('Web forwards overlays and native help without choosing a workspace', async () => {
  const { resolveLaunch } = await loadLauncher()
  const result = resolveLaunch(['web', '--patch', '/tmp/extra.yml', '--help'], baseOptions)
  assert.equal(result.workspace, undefined)
  assert.deepEqual(result.args, ['web', '--patch', '/tmp/extra.yml', '--help'])
  const withPort = resolveLaunch(['web', '--port', '3188', '--patch', '/tmp/extra.yml', '--no-open'], baseOptions)
  assert.deepEqual(withPort.args, ['web', '--patch', '/tmp/extra.yml', '--port', '3188', '--no-open'])
})
