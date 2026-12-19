import { DEFAULT_UPSTREAM_ROOT, inspectPlatformBuild, platformPaths } from './platform/runtime.mjs'
import { readFileSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'

const SAFE_ENV_KEYS = new Set([
  'PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
])

function assertSupportedNode(nodeVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/.exec(nodeVersion)
  if (!match) throw new Error(`Invalid Node version: ${nodeVersion}`)
  // Read the pinned source's contract so a later official upgrade cannot leave
  // this launcher silently accepting an older runtime. Fail closed if upstream
  // switches to a range grammar this boundary has not yet reviewed.
  const range = JSON.parse(readFileSync(join(DEFAULT_UPSTREAM_ROOT, 'package.json'), 'utf8')).engines?.node
  const bounds = /^\^(\d+)\.(\d+)\.(\d+) \|\| >=(\d+)\.(\d+)\.(\d+)$/.exec(range ?? '')
  if (!bounds || Number(bounds[1]) === 0) throw new Error('Unsupported pinned Node engine contract')
  const version = match.slice(1, 4).map(Number)
  const lts = bounds.slice(1, 4).map(Number)
  const current = bounds.slice(4, 7).map(Number)
  const atLeast = minimum => {
    for (let i = 0; i < 3; i++) {
      if (version[i] !== minimum[i]) return version[i] > minimum[i]
    }
    return true
  }
  if (match[4] || !((version[0] === lts[0] && atLeast(lts)) || atLeast(current))) {
    throw new Error(`Node ${nodeVersion} is unsupported; pinned DSH requires ${range}`)
  }
}
function takeValue(argv, index, option) {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${option} requires a value`)
  }
  return value
}

function hasProfileOption(args) {
  // Native launcher options end at the first app argument or delimiter.
  // A --profile inside the task must not suppress the headless default.
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--profile' || token.startsWith('--profile=')) return true
    if (token === '--patch' || token === '--from-default-profile') index += 1
    else if (token.startsWith('--patch=') || token.startsWith('--from-default-profile=')) continue
    else if (!['--dump-config', '--dump-default-config'].includes(token)) break
  }
  return false
}

export function resolveLaunch(argv, { homeDir, repoRoot, env, nodeVersion }) {
  assertSupportedNode(nodeVersion)
  const mode = argv[0]
  if (!['web', 'headless', 'plugin', 'doctor'].includes(mode)) {
    throw new Error(`Unknown mode: ${mode ?? '(missing)'}`)
  }

  let dataRoot = join(homeDir, '.johnason-dsh')
  let workspace
  let corePath
  let systemsPath
  let port
  let noOpen = false
  let localOllama = false
  let desktopPilot = false
  let desktopPilotMailbox
  let explicitDataRoot = false
  const passthrough = []

  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--') {
      passthrough.push(...argv.slice(index))
      break
    } else if (mode === 'headless' && ['--profile', '--patch', '--from-default-profile'].includes(token)) {
      passthrough.push(token, takeValue(argv, index, token))
      index += 1
    } else if (mode === 'headless' && (/^--(?:profile|patch|from-default-profile)=/.test(token) || ['--dump-config', '--dump-default-config'].includes(token))) {
      passthrough.push(token)
    } else if (token === '--local-ollama') {
      localOllama = true
    } else if (token === '--desktop-pilot') {
      desktopPilot = true
    } else if (token === '--pilot-mailbox') {
      desktopPilotMailbox = takeValue(argv, index, token)
      if (!isAbsolute(desktopPilotMailbox)) throw new Error('--pilot-mailbox requires an absolute private path')
      index += 1
    } else if (token === '--data-dir') {
      dataRoot = resolve(takeValue(argv, index, token))
      explicitDataRoot = true
      index += 1
    } else if (token === '--core') {
      corePath = takeValue(argv, index, token)
      if (!isAbsolute(corePath)) throw new Error('--core requires an absolute trusted path')
      index += 1
    } else if (token === '--systems') {
      systemsPath = takeValue(argv, index, token)
      if (!isAbsolute(systemsPath)) throw new Error('--systems requires an absolute trusted configuration path')
      index += 1
    } else if (token === '--workspace') {
      workspace = resolve(takeValue(argv, index, token))
      index += 1
    } else if (token === '--port') {
      if (mode !== 'web') throw new Error('--port is only valid in web mode')
      const raw = takeValue(argv, index, token)
      if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
        throw new Error(`Invalid port: ${raw}`)
      }
      port = raw
      index += 1
    } else if (token === '--no-open') {
      if (mode !== 'web') throw new Error('--no-open is only valid in web mode')
      noOpen = true
    } else if (mode === 'web' && token === '--patch') {
      passthrough.push(token, takeValue(argv, index, token))
      index += 1
    } else if (mode === 'web' && ['--help', '--dump-config', '--dump-default-config'].includes(token)) {
      passthrough.push(token)
    } else if (token.startsWith('--') && mode !== 'plugin' && mode !== 'headless') {
      throw new Error(`Unknown option: ${token}`)
    } else {
      if (mode === 'headless') {
        // The first native app argument begins the task. Text inside that task
        // must never become a launcher capability switch.
        passthrough.push(...argv.slice(index))
        break
      }
      passthrough.push(token)
    }
  }

  if (desktopPilotMailbox && !desktopPilot) throw new Error('--pilot-mailbox requires --desktop-pilot')
  if (desktopPilot) {
    if (!['web', 'headless'].includes(mode)) throw new Error('--desktop-pilot is only valid in web or headless mode')
    if (!explicitDataRoot) throw new Error('--desktop-pilot requires an explicit --data-dir')
    desktopPilotMailbox ??= join(dataRoot, 'desktop-pilot-mailbox')
  }
  if ((mode === 'headless' || mode === 'plugin') && !workspace) {
    throw new Error(`${mode} mode requires an explicit --workspace`)
  }
  if (mode === 'doctor' && (workspace || passthrough.length > 0)) {
    throw new Error('doctor does not accept a workspace or positional arguments')
  }

  const { upstreamRoot } = platformPaths(repoRoot)
  const childEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => SAFE_ENV_KEYS.has(key)),
  )
  if (corePath || systemsPath) {
    for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DB_TIMEZONE', 'JWT_SECRET', 'JWT_EXPIRES_IN', 'BCRYPT_SALT_ROUNDS']) {
      if (env[key] !== undefined) childEnv[key] = env[key]
    }
  }
  childEnv.DSH_HOME = dataRoot
  childEnv.DSH_TELEMETRY_DISABLED = '1'

  let args
  if (mode === 'web') {
    args = ['web', ...passthrough]
    if (port !== undefined) args.push('--port', port)
    if (noOpen) args.push('--no-open')
  } else if (mode === 'headless') {
    args = hasProfileOption(passthrough) ? passthrough : ['--profile', 'headless', ...passthrough]
  } else if (mode === 'plugin') {
    args = ['plugin', ...passthrough]
  } else {
    args = []
  }

  return {
    mode,
    ...(localOllama ? { localOllama: true } : {}),
    ...(desktopPilot ? { desktopPilot: true, desktopPilotMailbox } : {}),
    dataRoot,
    workspace,
    corePath,
    systemsPath,
    upstreamRoot,
    args,
    env: childEnv,
    ...(mode === 'doctor' ? inspectPlatformBuild(upstreamRoot) : {}),
  }
}
