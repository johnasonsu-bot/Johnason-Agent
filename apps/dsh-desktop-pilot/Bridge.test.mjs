import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createBridge, apply } from './desktop-pilot-plugin.mjs';
import { parseRecord } from './contracts.mjs';

const evidence = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-pilot-node-')));
console.log(`Retained isolated Node evidence: ${evidence}`);
let serial = 0;
function fixture() {
  const root = join(evidence, `case-${++serial}`);
  mkdirSync(root, { mode: 0o700 });
  return { root, bridge: createBridge(root) };
}
function write(root, name, value) {
  writeFileSync(join(root, name), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
}
function receipt(root, requestId, status, rest = {}) { write(root, `${requestId}.json`, { schemaVersion: 1, requestId, status, ...rest }); }

test('bundle is opt-in and registers only the two lossless tools', async () => {
  const { root } = fixture(), tools = [];
  const ctx = { tools: { register(tool) { tools.push(tool); } } };
  apply(ctx, { root });
  apply(ctx, { root, enabled: false });
  assert.deepEqual(tools, []);
  apply(ctx, { root, enabled: true });
  assert.deepEqual(tools.map(tool => tool.name), ['dsh_desktop_pilot_propose', 'dsh_desktop_pilot_result']);
  const proposal = await tools[0].execute({}, { signal: new AbortController().signal });
  assert.equal(proposal.status, 'awaiting_native_confirmation');
  assert.deepEqual(JSON.parse(tools[0].output.render({}, proposal)[0].text), proposal);
  assert.ok(tools.every(tool => tool.output.schema.oneOf.length > 0));
  assert.equal((await tools[1].execute({ requestId: proposal.requestId })).status, 'pending');
  const raw = JSON.parse(readFileSync(join(root, 'proposal.json')));
  assert.deepEqual(Object.keys(raw), ['schemaVersion', 'requestId', 'action', 'createdAt', 'expiresAt']);
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.action, 'toggle_fixture');
  assert.equal(raw.expiresAt - raw.createdAt, 120000);
});

test('rejects unsupported arguments and non-JSON objects without creating proposals', () => {
  const { root, bridge } = fixture();
  for (const args of [null, [], { app: 'Safari' }, { x: undefined }, new Date(), Object.create({ inherited: true }), { [Symbol('hidden')]: true }]) {
    assert.throws(() => bridge.propose(args));
  }
  const getter = Object.defineProperty({}, 'x', { enumerable: true, get() { throw Error('must not run'); } });
  assert.throws(() => bridge.propose(getter));
  for (const args of [null, [], { requestId: '../../secret' }, { requestId: '00000000-0000-4000-8000-000000000000', extra: true }]) {
    assert.throws(() => bridge.result(args));
  }
  assert.equal(existsSync(join(root, 'proposal.json')), false);
});

test('already-cancelled tool execution creates no mailbox files', async () => {
  const { root, bridge } = fixture(), controller = new AbortController();
  controller.abort();
  assert.throws(() => bridge.propose({}, { signal: controller.signal }), { name: 'AbortError' });
  const tools = [];
  apply({ tools: { register(tool) { tools.push(tool); } } }, { enabled: true, root });
  await assert.rejects(tools[0].execute({}, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(readdirSync(root), []);
});

test('an active proposal returns busy across bridge instances without replacing it', () => {
  const { root, bridge } = fixture();
  const first = bridge.propose({}), before = readFileSync(join(root, 'proposal.json'), 'utf8');
  const second = createBridge(root).propose({});
  assert.deepEqual(second, { requestId: first.requestId, status: 'busy', reason: 'awaiting_native_confirmation' });
  assert.equal(readFileSync(join(root, 'proposal.json'), 'utf8'), before);
});

test('terminal receipts are retained and a new explicit proposal archives the old one', () => {
  const { root, bridge } = fixture(), first = bridge.propose({});
  receipt(root, first.requestId, 'verified', { value: false });
  assert.deepEqual(bridge.result({ requestId: first.requestId }), { requestId: first.requestId, status: 'verified', value: false });
  const second = bridge.propose({});
  assert.notEqual(second.requestId, first.requestId);
  assert.ok(readdirSync(root).some(file => file.startsWith(`.archived-proposal-${first.requestId}-`)));
  assert.ok(existsSync(join(root, `${first.requestId}.json`)));
  assert.equal(bridge.result({ requestId: second.requestId }).status, 'pending');
});

test('expiry is not success and reading never resubmits a proposal', () => {
  const { root, bridge } = fixture(), first = bridge.propose({});
  const proposal = JSON.parse(readFileSync(join(root, 'proposal.json')));
  proposal.createdAt = Date.now() - 130000; proposal.expiresAt = proposal.createdAt + 120000;
  write(root, 'proposal.json', proposal);
  assert.equal(bridge.result({ requestId: first.requestId }).status, 'expired');
  assert.equal(JSON.parse(readFileSync(join(root, 'proposal.json'))).requestId, first.requestId);
  const next = bridge.propose({});
  assert.notEqual(next.requestId, first.requestId);
});

test('missing verified value downgrades to unverified; all valid terminal statuses read back', () => {
  for (const status of ['verified', 'unverified', 'rejected', 'stopped']) {
    const { root, bridge } = fixture(), proposal = bridge.propose({});
    receipt(root, proposal.requestId, status);
    assert.equal(bridge.result({ requestId: proposal.requestId }).status, status === 'verified' ? 'unverified' : status);
  }
});

test('malformed, unknown-key and mismatched receipts fail closed and keep the slot busy', () => {
  for (const mutate of [
    record => ({ ...record, extra: true }), record => ({ ...record, requestId: 'wrong' }),
    record => ({ ...record, value: 'true' }), record => ({ ...record, schemaVersion: 2 }),
    record => ({ ...record, status: 'success' }), () => '[]', () => '{', () => ' '.repeat(4097),
    record => JSON.stringify(record).replace('"schemaVersion":1', '"schemaVersion":2,"schemaVersion":1'),
  ]) {
    const { root, bridge } = fixture(), proposal = bridge.propose({});
    write(root, `${proposal.requestId}.json`, mutate({ schemaVersion: 1, requestId: proposal.requestId, status: 'verified', value: true }));
    assert.equal(bridge.result({ requestId: proposal.requestId }).status, 'unverified');
    assert.deepEqual(bridge.propose({}), { requestId: proposal.requestId, status: 'busy', reason: 'invalid_receipt' });
  }
});

test('strict parser rejects duplicate escaped keys, nested values, invalid UTF-8 and trailing content', () => {
  for (const text of ['{"a":1,"a":2}', '{"a":{}}', '{"a":[]}', '{"a":1,}', '{"a":1} {"b":2}', '{"a":1}junk}', '{"a":1,\u00a0"b":2}', '\u000b{"a":1}']) {
    assert.throws(() => parseRecord(Buffer.from(text)));
  }
  assert.throws(() => parseRecord(Buffer.from([0x7b, 0xff, 0x7d])));
  assert.throws(() => parseRecord(Buffer.from('{"a":1,"\\u0061":2}')));
});

test('unsafe mailbox paths and directory permissions are rejected', () => {
  assert.throws(() => createBridge('relative'));
  assert.throws(() => createBridge('/'));
  assert.throws(() => createBridge(`${evidence}/../escape`));
  const { root } = fixture(); chmodSync(root, 0o755);
  assert.throws(() => createBridge(root).propose({}));
  const target = fixture(), link = join(evidence, 'mailbox-link');
  symlinkSync(target.root, link);
  assert.throws(() => createBridge(link).propose({}));
  assert.throws(() => createBridge(join(link, 'nested')).propose({}));
  assert.equal(existsSync(join(target.root, 'nested')), false);
});

test('symlink, hardlink, directory and permissive receipts cannot verify', () => {
  for (const type of ['symlink', 'hardlink', 'directory', 'permissive']) {
    const { root, bridge } = fixture(), proposal = bridge.propose({});
    const path = join(root, `${proposal.requestId}.json`);
    const data = { schemaVersion: 1, requestId: proposal.requestId, status: 'verified', value: true };
    if (type === 'directory') mkdirSync(path, { mode: 0o700 });
    else if (type === 'permissive') { write(root, `${proposal.requestId}.json`, data); chmodSync(path, 0o644); }
    else {
      write(root, 'target.json', data);
      (type === 'symlink' ? symlinkSync : linkSync)(join(root, 'target.json'), path);
    }
    assert.equal(bridge.result({ requestId: proposal.requestId }).status, 'unverified');
    assert.equal(bridge.propose({}).status, 'busy');
  }
});

test('an existing writer lock fails closed and is never removed automatically', () => {
  const { root, bridge } = fixture();
  write(root, '.proposal-lock', { lockId: 'crashed-writer' });
  assert.throws(() => bridge.propose({}), /busy/);
  assert.equal(existsSync(join(root, 'proposal.json')), false);
  assert.equal(existsSync(join(root, '.proposal-lock')), true);
});

test('concurrent processes publish at most one active proposal', async () => {
  const { root } = fixture();
  const module = new URL('./desktop-pilot-plugin.mjs', import.meta.url).href;
  const script = `const {createBridge}=await import(process.argv[1]);try{process.stdout.write(JSON.stringify(createBridge(process.argv[2]).propose({})));}catch{process.stdout.write(JSON.stringify({status:'lock_busy'}));}`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, module, root], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { errors += bytes; });
    child.on('error', reject);
    child.on('exit', code => {
      try { assert.equal(code, 0, errors); resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
  });
  const results = await Promise.all([run(), run(), run(), run()]);
  const published = results.filter(value => value.status === 'awaiting_native_confirmation');
  assert.equal(published.length, 1);
  assert.equal(JSON.parse(readFileSync(join(root, 'proposal.json'))).requestId, published[0].requestId);
  assert.ok(results.every(value => ['awaiting_native_confirmation', 'busy', 'lock_busy'].includes(value.status)));
});
