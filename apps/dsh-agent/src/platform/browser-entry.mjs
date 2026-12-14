import { createServer, createConnection } from 'node:net';
import { mkdir, lstat, realpath, chmod } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const REQUEST = 'OPEN\n';
const MAX_REPLY = 256;
const hosts = new WeakMap();
const STARTING = Symbol('browser-entry starting');
const starting = code => Object.assign(new Error('Private browser entry is starting'), { code, [STARTING]: true });
const unavailable = () => new Error('Secure browser re-open is unavailable. Use an already authorized window or upgrade/restart this release when no tasks are running.');
const invalid = () => new Error('Invalid private browser-entry endpoint');
const uid = () => { const value = process.getuid?.(); if (!Number.isSafeInteger(value)) throw invalid(); return value; };
function validPid(pid) { if (!Number.isSafeInteger(pid) || pid < 1) throw invalid(); }
async function privateDirectory(path, owner, create) {
  if (create) { try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw invalid(); } }
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== owner || (stat.mode & 0o777) !== 0o700) throw invalid();
}
/** No credentials or descriptors are persisted. A verified PID and profile locate a socket. */
export async function browserEntryEndpoint({ dataRoot, pid }, { create = false, owner = uid() } = {}) {
  validPid(pid);
  if (typeof dataRoot !== 'string' || !isAbsolute(dataRoot) || resolve(dataRoot) !== dataRoot || /[\x00-\x1f\x7f]/.test(dataRoot)) throw invalid();
  const profileStat = await lstat(dataRoot);
  if (!profileStat.isDirectory() || profileStat.isSymbolicLink() || profileStat.uid !== owner) throw invalid();
  const canonical = await realpath(dataRoot);
  const profile = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  // macOS TMPDIR often exceeds sockaddr_un's 104-byte capacity by itself.
  const temp = await realpath('/tmp');
  const root = join(temp, `johnason-browser-${owner}`);
  const profileDir = join(root, profile), processDir = join(profileDir, String(pid));
  for (const directory of [root, profileDir, processDir]) {
    try { await privateDirectory(directory, owner, create); }
    catch (error) {
      // Only missing IPC components mean startup is incomplete. A missing
      // profile or unsafe parent must never be retried as normal readiness.
      if (!create && error.code === 'ENOENT') throw starting(error.code);
      throw error;
    }
  }
  const path = join(processDir, 'open.sock');
  if (Buffer.byteLength(path) > 100) throw invalid();
  return { path, profile, pid, owner };
}
async function socketIdentity(endpoint) {
  const stat = await lstat(endpoint.path);
  if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== endpoint.owner || (stat.mode & 0o777) !== 0o600) throw invalid();
  return `${stat.dev}:${stat.ino}`;
}
function nativeEntry(ctx, expectedOrigin) {
  const webServer = ctx.get('webServer'), webApp = ctx.get('webApp');
  if (!webServer || !webApp) throw unavailable();
  const base = new URL(webApp.getAdvertisedUrl());
  const origin = new URL(webServer.getOrigin());
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)
    || base.origin !== origin.origin || (expectedOrigin !== undefined && base.origin !== expectedOrigin) || base.username || base.password || base.search || base.hash) throw unavailable();
  const entries = [];
  ctx.emit(webServer, 'webserver/entry-url', base.href, entries);
  const candidates = entries.filter(entry => entry.open === true);
  if (candidates.length !== 1 || typeof candidates[0].url !== 'string') throw unavailable();
  const entry = new URL(candidates[0].url);
  // Only the native entry for this exact loopback app can be handed to the OS.
  if (entry.origin !== base.origin || entry.pathname !== base.pathname || entry.username || entry.password || (!entry.search && !entry.hash)) throw unavailable();
  return entry.href;
}
export async function openNativeBrowserEntry(ctx, { open = openDefaultBrowser, signal, expectedOrigin } = {}) {
  try { await open(nativeEntry(ctx, expectedOrigin), signal); } catch { throw unavailable(); }
}
function openDefaultBrowser(url, signal) {
  return new Promise((resolveOpen, reject) => {
    if (!['darwin', 'linux'].includes(process.platform)) { reject(unavailable()); return; }
    const command = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    execFile(command, [url], { signal, timeout: 4000, windowsHide: true, maxBuffer: 4096 }, error => error ? reject(unavailable()) : resolveOpen());
  });
}
/** Root-owned local control channel. It only opens an official entry, never returns it. */
export async function startBrowserEntry(ctx, config, { open, timeoutMs = 5000 } = {}) {
  if (config.mode !== 'web' || ctx.get('loader') === undefined || !ctx.get('webServer') || !ctx.get('webApp')) return undefined;
  if (hosts.has(ctx)) return hosts.get(ctx);
  const expectedOrigin = new URL(ctx.get('webServer').getOrigin()).origin;
  const endpoint = await browserEntryEndpoint({ dataRoot: config.dataRoot, pid: process.pid }, { create: true });
  // A stale socket/file is preserved. Binding must fail rather than deleting it.
  try { await lstat(endpoint.path); throw invalid(); } catch (error) { if (error.code !== 'ENOENT') throw invalid(); }
  const lifetime = new AbortController(), sockets = new Set();
  let busy = false, stopped = false, opening, lastOpen = 0;
  const server = createServer({ allowHalfOpen: true }, socket => {
    if (stopped || sockets.size >= 8) { socket.destroy(); return; }
    sockets.add(socket);
    socket.setTimeout(Math.min(timeoutMs, 5000), () => socket.destroy());
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    let request = Buffer.alloc(0), handled = false;
    const reject = () => { handled = true; socket.end('{"status":"rejected"}\n'); };
    socket.on('data', bytes => {
      if (handled) { socket.destroy(); return; }
      request = Buffer.concat([request, bytes]);
      if (request.length > Buffer.byteLength(REQUEST) || !Buffer.from(REQUEST).subarray(0, request.length).equals(request)) reject();
    });
    socket.once('end', () => {
      if (handled) return;
      handled = true;
      if (request.toString() !== REQUEST || busy || Date.now() - lastOpen < 750) { socket.end('{"status":"rejected"}\n'); return; }
      busy = true; lastOpen = Date.now();
      opening = openNativeBrowserEntry(ctx, { open, signal: lifetime.signal, expectedOrigin });
      void opening.then(() => {
        if (!stopped) socket.end(JSON.stringify({ status: 'opened', pid: endpoint.pid, profile: endpoint.profile }) + '\n');
      }, () => { if (!stopped) socket.end('{"status":"unavailable"}\n'); }).finally(() => { busy = false; });
    });
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', () => reject(invalid()));
    server.listen(endpoint.path, resolveListen);
  });
  try { await chmod(endpoint.path, 0o600); await socketIdentity(endpoint); }
  catch { await new Promise(resolveClose => server.close(resolveClose)); throw invalid(); }
  const stop = async () => {
    if (stopped) return;
    stopped = true; lifetime.abort();
    for (const socket of sockets) socket.destroy();
    await Promise.allSettled([new Promise(resolveClose => server.close(resolveClose)), opening]);
    hosts.delete(ctx);
  };
  const handle = { stop, endpoint: { path: endpoint.path, pid: endpoint.pid, profile: endpoint.profile } };
  hosts.set(ctx, handle);
  server.on('error', () => { void stop(); });
  try { ctx.effect(() => stop); }
  catch { await stop(); throw invalid(); }
  return handle;
}
async function exchangeEntry(endpoint, identity, before, { signal, assertLive, connect }) {
  return new Promise((resolveResponse, reject) => {
    let socket, data = Buffer.alloc(0), sent = false, settled = false;
    const finish = (error, response) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      socket?.destroy();
      if (error) {
        const retryable = !sent && !signal.aborted && (error[STARTING] || ['ENOENT', 'ECONNREFUSED'].includes(error.code));
        reject(retryable ? starting(error.code) : unavailable());
      } else resolveResponse(response);
    };
    const onAbort = () => finish(unavailable());
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      assertLive();
      socket = connect(endpoint.path);
      socket.once('error', error => finish(error));
      socket.once('close', () => finish(unavailable()));
      socket.once('connect', async () => {
        try {
          // Recheck every private parent and the exact inode after connecting.
          // No bytes are sent until both the endpoint and deadline still match.
          const current = await browserEntryEndpoint(identity);
          if (current.path !== endpoint.path || await socketIdentity(current) !== before) throw invalid();
          assertLive();
          sent = true; // An error from end() may occur after a partial send.
          socket.end(REQUEST);
        } catch (error) { finish(error); }
      });
      socket.on('data', bytes => {
        data = Buffer.concat([data, bytes]);
        if (data.length > MAX_REPLY) finish(unavailable());
      });
      socket.once('end', () => finish(undefined, data.toString()));
    } catch (error) { finish(error); }
  });
}
/** Only call after verifying the process is the exact desktop release. */
export async function requestBrowserEntry(identity, { timeoutMs = 6000, connect = createConnection } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw unavailable();
  const budget = Math.min(timeoutMs, 6000), deadline = performance.now() + budget;
  const lifetime = new AbortController();
  const assertLive = () => { if (lifetime.signal.aborted || performance.now() >= deadline) throw unavailable(); };
  let timer;
  // A single wall-clock budget includes preflight, startup retries, connecting,
  // and all response bytes. Streaming small chunks cannot extend this deadline.
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { lifetime.abort(); reject(unavailable()); }, budget);
  });
  const perform = async () => {
    for (;;) {
      assertLive();
      try {
        const endpoint = await browserEntryEndpoint(identity);
        let before;
        try { before = await socketIdentity(endpoint); }
        catch (error) { if (error.code === 'ENOENT') throw starting(error.code); throw error; }
        assertLive();
        const response = await exchangeEntry(endpoint, identity, before, { signal: lifetime.signal, assertLive, connect });
        assertLive();
        const expected = JSON.stringify({ status: 'opened', pid: endpoint.pid, profile: endpoint.profile }) + '\n';
        if (response !== expected) throw unavailable();
        return { status: 'opened', pid: endpoint.pid };
      } catch (error) {
        assertLive();
        if (!error[STARTING]) throw unavailable();
        await delay(Math.min(50, Math.max(1, deadline - performance.now())), undefined, { signal: lifetime.signal });
      }
    }
  };
  try { return await Promise.race([perform(), expired]); }
  catch { throw unavailable(); }
  finally { clearTimeout(timer); lifetime.abort(); }
}
