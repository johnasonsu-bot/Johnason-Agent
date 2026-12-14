import { isDeepStrictEqual } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { VaultStore } from './vault-store.mjs';
import { installVaultUi } from './vault-ui.mjs';
import { BROWSER_SESSION_RECORD_KEY, browserSessionRecord } from './browser-session-record.mjs';
import { isBrowserLoginRecordKey, browserLoginRecords } from './browser-login-record.mjs';

import { CredentialProvider, credentialRef, parseCredentialKey, rootContext, Service, LlmError } from '../../platform/credential-api.mjs';

function jsonValue(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value)) throw new TypeError('Record must contain JSON values');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError('Record must contain JSON objects');
  seen.add(value);
  for (const item of Object.values(value)) jsonValue(item, seen);
  if (Object.getOwnPropertySymbols(value).length || (Array.isArray(value) && Object.keys(value).length !== value.length)) throw new TypeError('Record must contain JSON values');
  seen.delete(value);
}

function validateRecord(record) {
  jsonValue(record);
  if (!record || Array.isArray(record) || typeof record !== 'object') throw new TypeError('Invalid credential record');
  if (record.kind === 'grant' && Object.hasOwn(record, 'payload') && Object.keys(record).every(k => ['kind', 'payload'].includes(k))) return;
  if (record.kind !== 'api-key' || Object.keys(record).some(k => !['kind', 'key', 'env'].includes(k))) throw new TypeError('Invalid credential record');
  if (record.key !== undefined && (typeof record.key !== 'string' || record.key.length === 0)) throw new TypeError('Invalid credential record');
  if (record.env !== undefined) {
    if (!record.env || Array.isArray(record.env) || typeof record.env !== 'object') throw new TypeError('Invalid credential record');
    for (const [ref, value] of Object.entries(record.env)) {
      credentialRef(ref);
      if (typeof value !== 'string') throw new TypeError('Invalid credential record');
    }
  }
}

/** Encrypted credentials with process-local signing and revocation metadata for native browser startup. */
export default class VaultCredentials extends CredentialProvider {
  constructor(ctx, config) {
    super(ctx);
    if (!config?.path || !['web', 'headless'].includes(config.mode)) throw new Error('Vault path and mode are required');
    this.config = config;
    this.vault = new VaultStore(config.path);
    this.browserSession = config.mode === 'web' ? browserSessionRecord(rootContext(ctx)) : undefined;
    this.browserLogins = config.mode === 'web' ? browserLoginRecords(rootContext(ctx)) : undefined;
  }

  async* [Service.init]() {
    yield () => this.vault.lock();
    if (this.config.mode === 'web') {
      this.ctx.inject(['webServer'], ctx => installVaultUi(ctx, this.vault));
    } else {
      await unlockTerminal(this.vault);
    }
  }

  async resolve(ref) {
    credentialRef(ref);
    // pi-ai requires a non-empty transport key even when loopback Ollama does
    // not authenticate. This public placeholder is not a user credential.
    if (this.config.localOllama === true && ref === 'JOHNASON_OLLAMA_LOCAL_PLACEHOLDER') {
      return { value: 'local-ollama-no-auth', source: 'unauthenticated-loopback' };
    }
    let data;
    try {
      data = await this.vault.read();
    } catch (error) {
      // Native model adapters preserve LlmError codes but wrap ordinary errors
      // as transport failures, which would hide the user's required action.
      if (error?.code === 'VAULT_LOCKED') {
        throw new LlmError('Vault 已锁定，请打开 /vault 解锁后重试。', error.code, { cause: error });
      }
      if (error?.code === 'VAULT_NOT_INITIALIZED') {
        throw new LlmError('Vault 尚未初始化，请打开 /vault 初始化并配置模型凭据后重试。', error.code, { cause: error });
      }
      throw error;
    }
    const value = data.refs[ref];
    return typeof value === 'string' && value.length ? { value, source: 'vault' } : undefined;
  }
  async describe(ref) {
    credentialRef(ref);
    if (this.config.localOllama === true && ref === 'JOHNASON_OLLAMA_LOCAL_PLACEHOLDER') {
      return { configured: true, writable: false, source: 'unauthenticated-loopback' };
    }
    if ((await this.vault.status()).locked) return { configured: false, writable: false };
    const resolved = await this.resolve(ref);
    return { configured: Boolean(resolved), ...resolved && { source: 'vault' }, writable: true };
  }
  async set(ref, value) {
    credentialRef(ref);
    if (typeof value !== 'string' || !value.length) throw new TypeError('Credential value must be non-empty');
    let changed = false;
    await this.vault.update(data => { changed = data.refs[ref] !== value; Object.defineProperty(data.refs, ref, { value, enumerable: true, writable: true, configurable: true }); return data; });
    if (changed) this.notifyUpdated(ref);
  }
  async unset(ref) {
    credentialRef(ref);
    let changed = false;
    await this.vault.update(data => { changed = Object.hasOwn(data.refs, ref); delete data.refs[ref]; return data; });
    if (changed) this.notifyUpdated(ref);
  }
  async readRecord(key) {
    parseCredentialKey(key);
    if (key === BROWSER_SESSION_RECORD_KEY && this.browserSession) return this.browserSession.read();
    if (isBrowserLoginRecordKey(key) && this.browserLogins) return this.browserLogins.read(key);
    const record = (await this.vault.read()).records[key];
    if (record !== undefined) validateRecord(record);
    return record;
  }
  async describeRecord(key) {
    parseCredentialKey(key);
    if (key === BROWSER_SESSION_RECORD_KEY && this.browserSession) {
      const record = await this.browserSession.read();
      return { configured: record !== undefined, ...record && { kind: record.kind }, writable: true };
    }
    if (isBrowserLoginRecordKey(key) && this.browserLogins) {
      const record = await this.browserLogins.read(key);
      return { configured: record !== undefined, ...record && { kind: record.kind }, writable: true };
    }
    if ((await this.vault.status()).locked) return { configured: false, writable: false };
    const record = await this.readRecord(key);
    return { configured: record !== undefined, ...record && { kind: record.kind }, writable: true };
  }
  async listRecords() {
    if ((await this.vault.status()).locked) return [];
    return Object.entries((await this.vault.read()).records).map(([key, record]) => {
      parseCredentialKey(key); validateRecord(record); return { key, kind: record.kind };
    });
  }
  async modifyRecord(key, mutate) {
    parseCredentialKey(key);
    if (key === BROWSER_SESSION_RECORD_KEY && this.browserSession) {
      const result = await this.browserSession.modify(mutate);
      if (result.changed) this.notifyRecordUpdated(key);
      return result.record;
    }
    if (isBrowserLoginRecordKey(key) && this.browserLogins) {
      const result = await this.browserLogins.modify(key, mutate);
      if (result.changed) this.notifyRecordUpdated(key);
      return result.record;
    }
    let result, changed = false;
    await this.vault.update(async data => {
      const current = data.records[key];
      if (current !== undefined) validateRecord(current);
      const replacement = await mutate(structuredClone(current));
      if (replacement !== undefined) {
        validateRecord(replacement);
        changed = !isDeepStrictEqual(current, replacement);
        data.records[key] = structuredClone(replacement);
      }
      result = data.records[key];
      return data;
    });
    if (changed) this.notifyRecordUpdated(key);
    return result;
  }
  async deleteRecord(key) {
    parseCredentialKey(key);
    if (key === BROWSER_SESSION_RECORD_KEY && this.browserSession) {
      if (await this.browserSession.clear()) this.notifyRecordUpdated(key);
      return;
    }
    if (isBrowserLoginRecordKey(key) && this.browserLogins) {
      if (await this.browserLogins.clear(key)) this.notifyRecordUpdated(key);
      return;
    }
    let changed = false;
    await this.vault.update(data => { changed = Object.hasOwn(data.records, key); delete data.records[key]; return data; });
    if (changed) this.notifyRecordUpdated(key);
  }
}

/** Read a master password without echo; never accept arguments or redirected input. */
export async function passwordPrompt(label) {
  const input = process.stdin, output = process.stderr;
  if (!input.isTTY || !output.isTTY) throw new Error('Vault is locked. Use the local Web /vault unlock page; headless requires its own interactive terminal unlock.');
  output.write(label);
  const wasRaw = input.isRaw;
  input.setRawMode(true); input.resume();
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let value = '';
    const finish = (error) => {
      input.off('data', onData); input.setRawMode(wasRaw); input.pause(); output.write('\n');
      decoder.end();
      if (error) reject(error); else resolve(value);
      value = '';
    };
    const onData = chunk => {
      for (const char of decoder.write(chunk)) {
        if (char === '\u0003' || char === '\u0004') { finish(new Error('Unlock cancelled')); return; }
        if (char === '\r' || char === '\n') { finish(); return; }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ' && value.length < 4096) value += char;
      }
    };
    input.on('data', onData);
  });
}

async function unlockTerminal(vault) {
  const status = await vault.status();
  let password = await passwordPrompt(status.initialized ? 'Vault master password: ' : 'Create vault master password: ');
  try {
    if (!password) throw new Error('Master password must not be empty');
    if (status.initialized) await vault.unlock(password);
    else {
      let confirmation = await passwordPrompt('Confirm master password: ');
      if (password !== confirmation) throw new Error('Passwords do not match');
      confirmation = '';
      await vault.initialize(password);
    }
  } finally { password = ''; }
}
