import { isDeepStrictEqual } from 'node:util';

const roots = new WeakMap();
const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const fingerprint = value => /^[A-Za-z0-9_-]{43}$/.test(value)
  && Buffer.from(value, 'base64url').toString('base64url') === value;

/** Only the native Token provider's signer-realm digest can use startup storage. */
export const isBrowserLoginRecordKey = key => /^host-authentication-token\/device-credentials-[a-f0-9]{64}$/.test(key);

function validate(record) {
  const payload = record?.payload;
  if (!fields(record, ['kind', 'payload']) || record.kind !== 'grant'
    || !fields(payload, ['version', 'maxLifetimeMs', 'credentials']) || payload.version !== 1
    || !Number.isSafeInteger(payload.maxLifetimeMs) || payload.maxLifetimeMs < 0
    || payload.credentials === null || typeof payload.credentials !== 'object' || Array.isArray(payload.credentials)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(payload.credentials))) {
    throw new TypeError('Invalid browser login record');
  }
  for (const key of Reflect.ownKeys(payload.credentials)) {
    const row = payload.credentials[key];
    if (typeof key !== 'string' || !fingerprint(key)
      || !fields(row, ['deviceId', 'expiresAt', 'directory', 'revoked'])
      || typeof row.deviceId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(row.deviceId)
      || !Number.isSafeInteger(row.expiresAt) || row.expiresAt <= 0
      || typeof row.directory !== 'string' || typeof row.revoked !== 'boolean') {
      throw new TypeError('Invalid browser login record');
    }
  }
}

/** Keep hash-only device bindings with the process-local browser signer.
 * Plugin reloads share one application root; a new process loses both signer
 * and ledger, so its old cookies cannot regain access. Nothing is persisted.
 */
export function browserLoginRecords(root) {
  if (roots.has(root)) return roots.get(root);
  const records = new Map();
  let pending = Promise.resolve();
  const enqueue = (key, operation) => {
    if (!isBrowserLoginRecordKey(key)) throw new TypeError('Invalid browser login record key');
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  };
  const store = {
    read: key => enqueue(key, () => structuredClone(records.get(key))),
    modify: (key, mutate) => enqueue(key, async () => {
      const current = records.get(key);
      const replacement = await mutate(structuredClone(current));
      let changed = false;
      if (replacement !== undefined) {
        validate(replacement);
        changed = !isDeepStrictEqual(current, replacement);
        records.set(key, structuredClone(replacement));
      }
      return { record: structuredClone(records.get(key)), changed };
    }),
    clear: key => enqueue(key, () => records.delete(key)),
  };
  roots.set(root, store);
  return store;
}
