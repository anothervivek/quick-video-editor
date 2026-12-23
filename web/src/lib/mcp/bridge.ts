// The page's end of the MCP command bridge (server/mcp/bridge.js): receive
// tool calls over SSE, run them against the editor, post the results back.

import { activity, beginEdit } from './activity';
import { Args, ToolCtx, getTool, manifest, runTool } from './registry';
import { readResource } from './resources';

interface Call { id: string; kind: 'tool' | 'resource'; name: string; args: Args; client: string; dirs: ToolCtx['dirs'] }

let bridgeId: string | null = null;
let source: EventSource | null = null;
const running = new Map<string, AbortController>();

const post = (what: string, body: unknown) => {
  if (!bridgeId) return Promise.resolve();
  return fetch(`/api/mcp/bridge/${bridgeId}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(() => undefined, () => undefined);
};

async function handle(call: Call) {
  const ctl = new AbortController();
  running.set(call.id, ctl);
  let last = 0;
  const ctx: ToolCtx = {
    client: call.client || 'Assistant',
    dirs: call.dirs,
    signal: ctl.signal,
    progress(p, message) {
      const now = performance.now();
      if (now - last < 250 && p < 1) return;
      last = now;
      post('progress', { id: call.id, progress: Math.round(p * 1000) / 1000, total: 1, message });
    },
  };
  try {
    if (call.kind === 'resource') {
      post('result', { id: call.id, ok: true, result: readResource(call.name) });
      return;
    }
    const tool = getTool(call.name);
    const finish = tool && !tool.readOnly ? beginEdit(ctx.client, call.name, tool.label?.(call.args ?? {}) ?? tool.title) : null;
    const result = await runTool(call.name, call.args ?? {}, ctx);
    finish?.(!result.isError);
    post('result', { id: call.id, ok: true, result });
  } catch (err) {
    post('result', { id: call.id, ok: false, error: (err as Error).message });
  } finally {
    running.delete(call.id);
  }
}

/** Connect to the server's bridge (reconnects by itself). Safe to call once at startup. */
export function startBridge() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/mcp/bridge');
  source.addEventListener('hello', (e) => {
    bridgeId = JSON.parse((e as MessageEvent).data).id;
    activity.set({ linked: true });
    post('manifest', { tools: manifest() });
  });
  source.addEventListener('call', (e) => { handle(JSON.parse((e as MessageEvent).data)); });
  source.addEventListener('cancel', (e) => { running.get(JSON.parse((e as MessageEvent).data).id)?.abort(); });
  source.onerror = () => { activity.set({ linked: false }); };
}
