#!/usr/bin/env node
// Quick Video Editor MCP stdio bridge. MCP clients that launch a command
// (Claude Desktop, Claude Code) run this; it finds the running editor through
// the discovery file (mcp/discovery.mjs) and relays JSON-RPC messages between
// stdin/stdout and the editor's Streamable HTTP endpoint (/mcp, bearer token).
//
// Clients start this with every chat, whether or not it is about video. So while
// the editor is closed, hellos and lists are answered here, from what the editor
// last said about itself; it opens when an assistant really uses it (USES).
//
// No dependencies on purpose: in the packaged app this file and
// mcp/discovery.mjs sit outside the asar archive and run with the app's own
// runtime:
//   ELECTRON_RUN_AS_NODE=1 "/Applications/Quick Video Editor.app/Contents/MacOS/Quick Video Editor" \
//     "/Applications/Quick Video Editor.app/Contents/Resources/app.asar.unpacked/server/mcp-stdio.mjs"
// On Windows the same with "%LOCALAPPDATA%\\Programs\\quick-video-editor\\Quick Video Editor.exe"
// and its resources\\app.asar.unpacked folder.
// From source: node server/mcp-stdio.mjs
//
// Env: QVE_MCP_DISCOVERY (discovery file), QVE_MCP_LAUNCH (shell command that
// starts the editor, instead of opening the installed app), QVE_MCP_WAIT (seconds to wait for it, default 90).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readDiscovery, readAbout, pidAlive, discoveryFile } from './mcp/discovery.mjs';

const WAIT_S = Number(process.env.QVE_MCP_WAIT) || 90;
const log = (...a) => process.stderr.write(`[quick-video-editor mcp] ${a.join(' ')}\n`);
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Requests that need the editor itself; the others don't open it. */
const USES = ['tools/call', 'prompts/get', 'resources/read'];
/** Protocol versions of the editor's MCP library, newest first (tests/unit/mcp-stdio.test.mjs compares them). */
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];

let conn = null; // { url, token }
let connecting = null; // { start, done }: calls that arrive together share one
let toldVersion = null; // the editor's version in an answer given while it was closed
let sessionId = null;
let protocolVersion = null;
let initMessage = null;
let initializedSent = false;
let reinitN = 0;
const suppress = new Set(); // ids of our own re-initialize requests
let readyResolve;
const ready = new Promise((r) => { readyResolve = r; });
let getStream = null;
let closing = false;

// ---------------------------------------------------------------- finding the app

async function alive(info) {
  if (!info || !pidAlive(info.pid)) return false;
  try {
    // Any HTTP answer (400 without a session) means the server is up.
    await fetch(info.url, { method: 'GET', headers: { Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}

let launchedAt = 0;
// The bridge itself runs with ELECTRON_RUN_AS_NODE=1; the editor it starts must not
// inherit it, or the app binary would run as plain Node and exit.
const { ELECTRON_RUN_AS_NODE: _asNode, ...launchEnv } = process.env;

function launchApp() {
  if (Date.now() - launchedAt < 120_000) return;
  launchedAt = Date.now();
  if (process.env.QVE_MCP_LAUNCH) {
    log('starting the editor:', process.env.QVE_MCP_LAUNCH);
    spawn(process.env.QVE_MCP_LAUNCH, { shell: true, detached: true, stdio: 'ignore', windowsHide: true, env: launchEnv }).unref();
    return;
  }
  if (process.platform === 'win32') {
    // Running with the app's own runtime: start that very program, else the one the installer put in its usual place.
    const own = /^(electron|node)\.exe$/i.test(path.basename(process.execPath)) ? null : process.execPath;
    const exe = own ?? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'quick-video-editor', 'Quick Video Editor.exe');
    if (!fs.existsSync(exe)) { log('Quick Video Editor is not running; open it first.'); return; }
    log('starting the editor:', exe);
    spawn(exe, [], { detached: true, stdio: 'ignore', env: launchEnv }).unref();
    return;
  }
  if (process.platform !== 'darwin') { log('Quick Video Editor is not running; open it first.'); return; }
  // Running with the app's own runtime: open that very app bundle.
  const bundle = /^(.*?\.app)\/Contents\/MacOS\//.exec(process.execPath)?.[1];
  const args = bundle && !/Electron\.app$/.test(bundle) ? [bundle] : ['-a', 'Quick Video Editor'];
  log('starting the editor: open', ...args);
  spawn('open', args, { detached: true, stdio: 'ignore', env: launchEnv }).unref();
}

async function discover(start) {
  let info = readDiscovery();
  if (await alive(info)) return info;
  if (!start) return null;
  launchApp();
  const t0 = Date.now();
  while (Date.now() - t0 < WAIT_S * 1000) {
    await sleep(700);
    info = readDiscovery();
    if (await alive(info)) return info;
  }
  return null;
}

/** Reach the editor and open a session there; start: open the editor if it is closed. */
async function connect(msg, start) {
  while (connecting) {
    const c = connecting;
    if (await c.done) return true;
    if (c.start || !start) return false;
  }
  if (conn) return true;
  const mine = { start };
  mine.done = (async () => {
    try {
      const info = await discover(start);
      if (!info) return false;
      conn = info;
      if (msg.method !== 'initialize' && !sessionId) await reinitialize();
      return true;
    } finally { connecting = null; }
  })();
  connecting = mine;
  return mine.done;
}

/** Answer for the closed editor. False: nothing is known about it yet, so it has to open. */
function answerClosed(msg) {
  if (msg.id === undefined || !msg.method) return true; // a notification, or a reply to a question of an editor that quit
  if (msg.method === 'ping') { write({ jsonrpc: '2.0', id: msg.id, result: {} }); return true; }
  const about = readAbout();
  if (!about) return false;
  let result = about.answers[msg.method];
  if (!result) { write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }); return true; }
  if (msg.method === 'initialize') {
    const asked = msg.params?.protocolVersion;
    result = { protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], ...result };
  }
  toldVersion = about.app;
  write({ jsonrpc: '2.0', id: msg.id, result });
  return true;
}

// ---------------------------------------------------------------- relaying

function headers(extra = {}) {
  const h = { Authorization: `Bearer ${conn.token}`, ...extra };
  if (sessionId) h['Mcp-Session-Id'] = sessionId;
  if (protocolVersion) h['Mcp-Protocol-Version'] = protocolVersion;
  return h;
}

function deliver(msg) {
  const list = Array.isArray(msg) ? msg : [msg];
  for (const m of list) {
    if (m && m.id !== undefined && suppress.has(m.id)) {
      suppress.delete(m.id);
      if (m.result?.protocolVersion) protocolVersion = m.result.protocolVersion;
      // The editor was updated since we answered for it: its tools may be others now.
      if (toldVersion && m.result?.serverInfo && m.result.serverInfo.version !== toldVersion) write({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      toldVersion = null;
      continue;
    }
    if (m?.result?.protocolVersion && m.result.serverInfo) protocolVersion = m.result.protocolVersion;
    write(m);
  }
}

/** Read an SSE response body, delivering each message. */
async function readSse(res) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let m;
    while ((m = /\r?\n\r?\n/.exec(buf))) {
      const raw = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      const data = raw.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data.trim()) continue;
      try { deliver(JSON.parse(data)); } catch (e) { log('bad event:', e.message); }
    }
  }
}

const fail = (msg, message) => { if (msg.id !== undefined && !suppress.has(msg.id)) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } }); };

async function post(msg, retry = true) {
  if (!conn || connecting) {
    const uses = USES.includes(msg.method);
    if (!(await connect(msg, uses))) {
      if (!uses && answerClosed(msg)) return;
      if (uses || !(await connect(msg, true))) return fail(msg, `Quick Video Editor is not running and could not be started (looked for ${discoveryFile()}). Open the app and try again.`);
    }
  }
  return relay(msg, retry);
}

async function relay(msg, retry) {
  const used = conn;
  /** That editor is gone; unless another call has already found the next one. */
  const forget = () => { if (conn === used) { conn = null; sessionId = null; } };
  let res;
  try {
    res = await fetch(used.url, {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }),
      body: JSON.stringify(msg),
    });
  } catch {
    // The app quit or restarted: find it again (or start it) and retry once.
    forget();
    if (retry) return post(msg, false);
    return fail(msg, 'Lost the connection to Quick Video Editor');
  }
  if ((res.status === 404 && sessionId) || res.status === 401) {
    // Session gone (app restarted) or token regenerated: start over.
    await res.text().catch(() => {});
    forget();
    if (retry) return post(msg, false);
    return fail(msg, res.status === 401 ? 'Quick Video Editor refused the token; copy the setup again from Settings → AI assistants' : 'Session expired');
  }
  if (msg.method === 'initialize' && res.headers.get('mcp-session-id')) {
    sessionId = res.headers.get('mcp-session-id');
    startGetStream();
  }
  if (res.status === 202) { await res.text().catch(() => {}); return; }
  const type = res.headers.get('content-type') || '';
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try { const j = await res.json(); message = j.error?.message || j.error || message; } catch { /* not JSON */ }
    return fail(msg, String(message));
  }
  if (type.includes('text/event-stream')) return readSse(res);
  const text = await res.text();
  if (text.trim()) deliver(JSON.parse(text));
}

/** New session after the app restarted: replay the client's initialize quietly. */
async function reinitialize() {
  if (!initMessage) return;
  const id = `qve-reinit-${++reinitN}`;
  suppress.add(id);
  await relay({ ...initMessage, id }, false);
  if (initializedSent) await relay({ jsonrpc: '2.0', method: 'notifications/initialized' }, false);
}

/** Server-initiated messages (tool list changes) arrive on a standing GET stream. */
function startGetStream() {
  getStream?.abort();
  const ctl = new AbortController();
  getStream = ctl;
  const mySession = sessionId;
  (async () => {
    while (!ctl.signal.aborted && !closing && sessionId === mySession && conn) {
      try {
        const res = await fetch(conn.url, { method: 'GET', headers: headers({ Accept: 'text/event-stream' }), signal: ctl.signal });
        if (res.status === 405 || res.status === 404) return; // no stream, or a session of an editor that quit
        if (res.ok && (res.headers.get('content-type') || '').includes('text/event-stream')) await readSse(res);
        else await res.text().catch(() => {});
      } catch { /* reconnect below */ }
      await sleep(2000);
    }
  })();
}

// ---------------------------------------------------------------- stdin

async function handle(msg) {
  if (msg.method === 'initialize') {
    initMessage = msg;
    await post(msg);
    readyResolve();
    return;
  }
  await ready;
  if (msg.method === 'notifications/initialized') initializedSent = true;
  await post(msg);
}

let inbuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  inbuf += chunk;
  let i;
  while ((i = inbuf.indexOf('\n')) >= 0) {
    const line = inbuf.slice(0, i).trim();
    inbuf = inbuf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { log('ignored a line that is not JSON'); continue; }
    handle(msg).catch((e) => { log(e.stack || e.message); fail(msg, e.message); });
  }
});
process.stdin.on('end', async () => {
  closing = true;
  getStream?.abort();
  if (conn && sessionId) {
    await fetch(conn.url, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(2000) }).catch(() => {});
  }
  process.exit(0);
});
