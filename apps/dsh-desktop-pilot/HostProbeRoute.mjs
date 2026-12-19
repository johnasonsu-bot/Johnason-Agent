// Test-only profile plugin. Deliberately excluded from the production bundle.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

export const name = 'desktop-pilot-synthetic-host-probe';
export const inject = ['tools', 'webServer'];
export const PROBE_PATH = '/__dsh_desktop_pilot_synthetic_probe';

export function apply(ctx) {
  let requestId, running = false, checkpoint = 'start', failureCode;
  const execute = async (suffix, args, signal) => {
    const callId = randomUUID();
    const batch = await ctx.tools.execute({ signal, calls: [{ type: 'tool-call', id: callId,
      name: `dsh_desktop_pilot_${suffix}`, arguments: JSON.stringify(args) }] });
    assert.equal(batch.results.length, 1);
    assert.equal(batch.results[0].callId, callId);
    return batch.results[0].result;
  };
  const call = async (suffix, args, signal = new AbortController().signal) => {
    checkpoint = suffix;
    const result = await execute(suffix, args, signal);
    if (result.isError) {
      const code = result.error?.info?.code;
      failureCode = typeof code === 'string' && /^[A-Z_]{1,80}$/.test(code) ? code : 'TOOL_FAILURE';
      throw new Error('Probe tool invocation failed');
    }
    assert.deepEqual(JSON.parse(result.content[0].text), result.value);
    return result.value;
  };
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: PROBE_PATH,
    async handler(req, res) {
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      if (req.method !== 'POST') { res.writeHead(405); res.end('{"error":"POST required"}'); return; }
      if (running) { res.writeHead(409); res.end('{"error":"Probe busy"}'); return; }
      running = true;
      try {
        if (!requestId) {
          checkpoint = 'cancellation';
          const cancelled = await execute('propose', {}, AbortSignal.abort());
          assert.equal(cancelled.isError, true);
          const proposal = await call('propose', {});
          requestId = proposal.requestId;
          const busy = await call('propose', {});
          const result = await call('result', { requestId });
          res.end(JSON.stringify({ synthetic: true, phase: 'proposal', cancelled: true, proposal, busy, result }));
        } else {
          const result = await call('result', { requestId });
          res.end(JSON.stringify({ synthetic: true, phase: 'receipt', result }));
        }
      } catch {
        res.writeHead(500); res.end(JSON.stringify({ error: 'Synthetic host probe failed', checkpoint, ...(failureCode ? { code: failureCode } : {}) }));
      } finally { running = false; }
    },
  }));
}
