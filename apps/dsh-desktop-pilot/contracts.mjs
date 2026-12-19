export const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const PROPOSAL_TTL_MS = 120000;
export const MAX_RECORD_BYTES = 4096;
const TERMINAL = new Set(['verified', 'unverified', 'stopped', 'rejected']);

/** Reject accessors, symbols, inherited fields and values JSON would silently lose. */
export function exactRecord(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Reflect.ownKeys(value);
  return required.every(key => keys.includes(key)) && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === 'string' && [...required, ...optional].includes(key)
      && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
  });
}

/** These records are flat. Reject duplicate keys instead of JSON.parse's last-key wins. */
export function parseRecord(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  JSON.parse(text); // Enforce JSON grammar (including its four permitted whitespace characters).
  const string = '"(?:[^"\\\\\\x00-\\x1f]|\\\\(?:["\\\\/bfnrt]|u[0-9a-fA-F]{4}))*"';
  const entry = new RegExp(`\\s*(${string})\\s*:\\s*(${string}|true|false|null|-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)\\s*`, 'y');
  const input = text.trim();
  if (!input.startsWith('{') || !input.endsWith('}')) throw new Error('Invalid mailbox record');
  let offset = 1;
  const record = Object.create(null);
  while (offset < input.length - 1) {
    if (/^\s*$/.test(input.slice(offset, -1))) break;
    entry.lastIndex = offset;
    const match = entry.exec(input);
    if (!match) throw new Error('Invalid mailbox record');
    const key = JSON.parse(match[1]);
    if (Object.hasOwn(record, key)) throw new Error('Duplicate mailbox key');
    record[key] = JSON.parse(match[2]);
    offset = entry.lastIndex;
    if (input[offset] === '}') {
      if (offset !== input.length - 1) throw new Error('Invalid mailbox record');
      break;
    }
    if (input[offset] !== ',' || /^\s*}$/.test(input.slice(offset + 1))) throw new Error('Invalid mailbox record');
    offset += 1;
  }
  return record;
}

export function validProposal(value) {
  return exactRecord(value, ['schemaVersion', 'requestId', 'action', 'createdAt', 'expiresAt'])
    && value.schemaVersion === 1 && REQUEST_ID.test(value.requestId) && typeof value.requestId === 'string'
    && value.action === 'toggle_fixture' && Number.isSafeInteger(value.createdAt) && value.createdAt > 0
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt === value.createdAt + PROPOSAL_TTL_MS;
}

export function receiptValue(value, requestId) {
  if (!exactRecord(value, ['schemaVersion', 'requestId', 'status'], ['value'])
    || value.schemaVersion !== 1 || value.requestId !== requestId || !TERMINAL.has(value.status)
    || (Object.hasOwn(value, 'value') && typeof value.value !== 'boolean')) throw new Error('Invalid receipt');
  const status = value.status === 'verified' && typeof value.value !== 'boolean' ? 'unverified' : value.status;
  return { requestId, status, ...(status === 'verified' ? { value: value.value } : {}) };
}

export function checkCancellation(exec) {
  if (exec?.signal?.aborted) {
    const error = new Error('Desktop pilot tool call cancelled');
    error.name = 'AbortError';
    throw error;
  }
}
