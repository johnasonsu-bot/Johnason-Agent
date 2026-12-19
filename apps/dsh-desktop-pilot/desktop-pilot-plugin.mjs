import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { checkCancellation, exactRecord, PROPOSAL_TTL_MS, REQUEST_ID, receiptValue, validProposal } from './contracts.mjs';
import { validateRoot, withMailbox } from './mailbox.mjs';

export const name = 'johnason-desktop-pilot';
export const inject = ['tools'];
export const DEFAULT_ROOT = join(homedir(), 'Library/Application Support/DSH Native Pilot');

function readReceipt(mailbox, requestId) {
  try {
    const record = mailbox.read(`${requestId}.json`);
    if (record === undefined) return { kind: 'missing' };
    return { kind: 'terminal', value: receiptValue(record, requestId) };
  } catch {
    return { kind: 'invalid', value: { requestId, status: 'unverified' } };
  }
}

export function createBridge(root = DEFAULT_ROOT) {
  validateRoot(root);
  return {
    propose(args, exec) {
      checkCancellation(exec);
      if (!exactRecord(args, [])) throw new Error('No arguments permitted');
      return withMailbox(root, mailbox => mailbox.lock(() => {
        checkCancellation(exec);
        const previous = mailbox.read('proposal.json');
        if (previous !== undefined) {
          if (!validProposal(previous)) throw new Error('Invalid existing proposal; manual review required');
          const receipt = readReceipt(mailbox, previous.requestId);
          if (receipt.kind === 'invalid') return { requestId: previous.requestId, status: 'busy', reason: 'invalid_receipt' };
          if (receipt.kind === 'missing' && Date.now() < previous.expiresAt) {
            return { requestId: previous.requestId, status: 'busy', reason: 'awaiting_native_confirmation' };
          }
        }
        checkCancellation(exec);
        const requestId = randomUUID(), createdAt = Date.now();
        const proposal = { schemaVersion: 1, requestId, action: 'toggle_fixture', createdAt, expiresAt: createdAt + PROPOSAL_TTL_MS };
        const temporary = `.proposal-${requestId}.json`;
        mailbox.create(temporary, proposal);
        checkCancellation(exec);
        if (previous !== undefined) mailbox.move('proposal.json', `.archived-proposal-${previous.requestId}-${randomUUID()}.json`);
        checkCancellation(exec);
        mailbox.move(temporary, 'proposal.json');
        return { requestId, status: 'awaiting_native_confirmation', expiresAt: proposal.expiresAt };
      }));
    },
    result(args, exec) {
      checkCancellation(exec);
      if (!exactRecord(args, ['requestId']) || typeof args.requestId !== 'string' || !REQUEST_ID.test(args.requestId)) {
        throw new Error('A UUIDv4 requestId is required');
      }
      try {
        return withMailbox(root, mailbox => {
          checkCancellation(exec);
          const receipt = readReceipt(mailbox, args.requestId);
          if (receipt.kind !== 'missing') return receipt.value;
          const proposal = mailbox.read('proposal.json');
          if (proposal !== undefined && !validProposal(proposal)) return { requestId: args.requestId, status: 'unverified' };
          const expired = proposal?.requestId === args.requestId && Date.now() >= proposal.expiresAt;
          return { requestId: args.requestId, status: expired ? 'expired' : 'pending' };
        });
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        return { requestId: args.requestId, status: 'unverified' };
      }
    },
  };
}

const requestIdSchema = { type: 'string', description: 'The lowercase UUIDv4 returned by propose.' };
const objectSchema = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const outputSchema = {
  oneOf: [
    objectSchema({ requestId: requestIdSchema, status: { type: 'string', const: 'awaiting_native_confirmation' }, expiresAt: { type: 'integer' } }),
    objectSchema({ requestId: requestIdSchema, status: { type: 'string', const: 'busy' }, reason: { type: 'string', enum: ['invalid_receipt', 'awaiting_native_confirmation'] } }),
    objectSchema({ requestId: requestIdSchema, status: { type: 'string', const: 'verified' }, value: { type: 'boolean' } }),
    objectSchema({ requestId: requestIdSchema, status: { type: 'string', enum: ['unverified', 'stopped', 'rejected', 'pending', 'expired'] } }),
  ],
};

export function apply(ctx, config = {}) {
  if (!exactRecord(config, [], ['enabled', 'root']) || (config.enabled !== undefined && typeof config.enabled !== 'boolean')) {
    throw new Error('Invalid desktop pilot configuration');
  }
  if (config.enabled !== true) return;
  const bridge = createBridge(config.root);
  for (const [suffix, description, properties] of [
    ['propose', 'Propose one toggle of the fixed DSH fixture. Only the native panel can obtain human confirmation and act. Busy means the previous proposal remains active. Never retry automatically.', {}],
    ['result', 'Read the fixed fixture receipt. Only verified with a boolean value is success. Pending, expired and unverified are not success; never replay an action automatically.', { requestId: requestIdSchema }],
  ]) {
    ctx.tools.register({
      name: `dsh_desktop_pilot_${suffix}`, description,
      parameters: objectSchema(properties),
      output: { schema: outputSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) { return bridge[suffix](args, exec); },
    });
  }
}
