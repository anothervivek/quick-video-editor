// The command assistants start with every chat (server/mcp-stdio.mjs): it answers for the closed
// editor, and opens it only when a tool is really used. The editor here is the real server with
// a stand-in for its window.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-stdio-'));
const discovery = path.join(box, 'mcp.json'), about = path.join(box, 'mcp-about.json'), starts = path.join(box, 'starts');
const env = { ...process.env, QVE_DATA: path.join(box, 'data'), QVE_MCP_DISCOVERY: discovery, QVE_CLAUDE_DESKTOP_CONFIG: path.join(box, 'claude.json'), NO_OPEN: '1', PORT: '0', STARTS: starts };
const editor = path.join(box, 'editor.mjs');
fs.writeFileSync(editor, `
import fs from 'node:fs';
fs.appendFileSync(process.env.STARTS, process.pid + '\\n');
const { startServer } = await import(${JSON.stringify(new URL('../../server/index.js', import.meta.url).href)});
await startServer({ port: 0 });
const at = new URL(JSON.parse(fs.readFileSync(process.env.QVE_MCP_DISCOVERY, 'utf8')).url).origin;
const say = (id, what, body) => fetch(at + '/api/mcp/bridge/' + id + '/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const tool = (name) => ({ name, title: name, description: 'The ' + name + ' tool.', inputSchema: { type: 'object', properties: {} } });
const stream = (await fetch(at + '/api/mcp/bridge')).body.pipeThrough(new TextDecoderStream());
let buf = '', me;
for await (const s of stream) {
  buf += s;
  for (let i; (i = buf.indexOf('\\n\\n')) >= 0; buf = buf.slice(i + 2)) {
    const [, event, data] = /event: (\\w+)\\ndata: (.*)/.exec(buf.slice(0, i)) ?? [];
    if (event === 'hello') { me = JSON.parse(data).id; await say(me, 'manifest', { tools: ['describe_timeline', 'get_clip', 'color_wheels'].map(tool) }); }
    if (event === 'call') { const c = JSON.parse(data); say(me, 'result', { id: c.id, ok: true, result: { content: [{ type: 'text', text: 'did ' + c.name }] } }); }
  }
}
`);

const started = () => { try { return fs.readFileSync(starts, 'utf8').trim().split('\n').map(Number); } catch { return []; } };
const until = async (what, ms = 20_000) => { for (const t0 = Date.now(); !what();) { assert.ok(Date.now() - t0 < ms, `waited for ${what}`); await new Promise((r) => setTimeout(r, 30)); } };
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const quit = async () => { for (const p of started()) if (!gone(p)) process.kill(p); await until(() => started().every(gone)); };

const chats = [];
/** A chat: its own bridge, as an assistant starts it. */
function chat() {
  const p = spawn(process.execPath, [path.join(ROOT, 'server/mcp-stdio.mjs')], { env: { ...env, QVE_MCP_LAUNCH: `"${process.execPath}" "${editor}"`, QVE_MCP_WAIT: '30' }, stdio: ['pipe', 'pipe', 'ignore'] });
  chats.push(p);
  const got = [], waiting = new Map();
  let buf = '', n = 0;
  p.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i)); got.push(m); waiting.get(m.id)?.(m); }
  });
  const tell = (method, params) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  const ask = (method, params = {}) => new Promise((r) => { waiting.set(++n, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  return {
    got, tell, ask,
    call: async (name) => (await ask('tools/call', { name, arguments: {} })).result?.content[0].text,
    async hello(protocolVersion = '2025-06-18') {
      const r = await ask('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
      tell('notifications/initialized');
      return r.result;
    },
    async lists() { return [await ask('tools/list'), await ask('prompts/list'), await ask('resources/list')].map((r) => r.result); },
  };
}
after(async () => { for (const p of chats) p.kill(); await quit(); fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

let open; // what a chat is told while the editor is open
test('before the editor has ever said what it can do, a chat opens it', async () => {
  const c = chat();
  const hello = await c.hello();
  await until(() => fs.existsSync(about));
  open = [hello, ...await c.lists()];
  assert.equal(started().length, 1);
  assert.deepEqual(open[1].tools.map((t) => t.name).filter((n) => !/^(import_media|find_tools|run_tool)$/.test(n)), ['describe_timeline', 'get_clip'], 'the core tools');
  await quit();
});

test('a chat that does not use the editor leaves it closed, and is told the same', async () => {
  const c = chat();
  assert.deepEqual([await c.hello(), ...await c.lists()], open);
  assert.deepEqual((await c.ask('ping')).result, {});
  assert.equal((await c.ask('resources/templates/list')).error.code, -32601);
  c.tell('notifications/roots/list_changed');
  await c.ask('ping');
  assert.equal((await chat().hello('1999-01-01')).protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
  for (const v of SUPPORTED_PROTOCOL_VERSIONS) assert.equal((await chat().hello(v)).protocolVersion, v);
  assert.equal(started().length, 1, 'not opened again');
});

test('using tools opens it once, and quitting it does not bring it back', async () => {
  const c = chat();
  await c.hello();
  assert.deepEqual(await Promise.all(['describe_timeline', 'get_clip', 'describe_timeline'].map(c.call)), ['did describe_timeline', 'did get_clip', 'did describe_timeline']);
  assert.equal(started().length, 2, 'three calls at once open one editor');
  assert.ok(!c.got.some((m) => String(m.id).startsWith('qve-')), 'our own messages stay here');
  const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8'));
  const { clients } = await (await fetch(new URL('/api/mcp/status', url))).json();
  assert.equal(token.length > 30 && clients.length, 1, 'they share one session');
  assert.deepEqual(await c.lists(), open.slice(1));
  await quit();
  assert.deepEqual(await c.lists(), open.slice(1));
  await new Promise((r) => setTimeout(r, 2500)); // the standing stream tries again every 2 s
  assert.equal(started().length, 2);
});

test('after an update the chat hears that the tools may have changed', async () => {
  const old = JSON.parse(fs.readFileSync(about, 'utf8'));
  fs.writeFileSync(about, JSON.stringify({ ...old, app: '0.0.1' }));
  const c = chat();
  await c.hello();
  assert.equal(await c.call('get_clip'), 'did get_clip');
  assert.ok(c.got.some((m) => m.method === 'notifications/tools/list_changed'));
  await until(() => JSON.parse(fs.readFileSync(about, 'utf8')).app === old.app);
});
