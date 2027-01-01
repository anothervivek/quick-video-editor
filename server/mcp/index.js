// MCP server: AI assistants (Claude Desktop, Claude Code, any MCP client) drive
// the open editor. Streamable HTTP at /mcp on the app's own server (localhost
// only, bearer token, own-origin only); clients that launch a command use the
// stdio bridge (server/mcp-stdio.mjs), which finds this server through the
// discovery file (mcp/discovery.mjs). Tools run in the editor page through the
// command bridge (mcp/bridge.js); their list comes from the page.
// See docs/MCP.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { DATA, DIRS, ROOT, uniquePath } from '../paths.js';
import { hostOk, originOk } from '../security.js';
import { writeAtomic } from '../files.js';
import { MEDIA_EXT } from '../media.js';
import { createBridge } from './bridge.js';
import { promptList, getPrompt } from './prompts.js';
import { appDataDir, discoveryFile, writeDiscovery, clearDiscovery, writeAbout } from './discovery.mjs';
import { readSettings, settingsEvents } from '../settings.js';

// A build that sits beside the real app (electron/main.mjs) is set up under its own name.
export const SERVER_NAME = process.env.QVE_BESIDE ? 'quick-video-editor-fx' : 'quick-video-editor';

/** The MCP library takes a fifth of a second to load, so it waits until an assistant connects. */
let sdk = null;
const loadSdk = () => (sdk ??= Promise.all([
  import('@modelcontextprotocol/sdk/server/index.js'),
  import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
  import('@modelcontextprotocol/sdk/types.js'),
]).then((all) => Object.assign({}, ...all)));
const TOKEN_FILE = path.join(DATA, '.mcp-token');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

const INSTRUCTIONS = `Quick Video Editor is a desktop video editor that is open on the user's screen; your tool calls edit the open project live and the user watches.
- Start with describe_timeline (readable) or get_project (JSON) to learn track and clip ids. Times are seconds on the timeline unless a field says otherwise; positions x/y are 0..1 of the canvas (0.5 = center).
- Every edit tool is one undo step (the user can press Cmd+Z, or you can call undo).
- Look at your work: render_frame returns the composed frame at a time; render_contact_sheet shows several.
- Library ids (effects, transitions, text looks, templates, layouts, audio effects, export presets) come from the list_* tools; don't guess them.
- Long jobs (captions, filler-word cuts, auto reframe, stabilize, export) report progress; if a job is still running when the tool returns, poll get_job_status / get_export_status with the job id.
- Any look, transition or generated scene the libraries don't have can be written as a shader: read shader_guide, then create_shader. Its params are sliders the user can change and keyframe.
- Many edits at once: apply_edit runs a list of tool calls as one undo step (all or nothing); set_keyframes_batch takes beat times and sampled curves.
- Local files are brought in with import_media (absolute paths); they are copied into the editor's media folder.`;

const LEAN_NOTE = `
- Only the core tools are listed. Many more exist (color, audio mixing, keyframes, shaders, comparing with a reference, transcript editing, multicam, templates, versions, review, projects): find_tools searches them, run_tool runs one.`;

/** Tools always listed in lean mode: enough for most edits. */
const CORE = [
  'describe_timeline', 'get_clip', 'list_media', 'import_media', 'add_to_timeline', 'split_clip', 'trim_clip', 'move_clip',
  'delete_clips', 'set_clip_properties', 'add_text', 'apply_effect', 'apply_transition', 'generate_captions', 'remove_silences',
  'shorten_pauses', 'create_shader', 'set_keyframes_batch', 'apply_edit', 'render_frame', 'export', 'get_export_status', 'get_job_status', 'seek', 'undo',
];

/** One compact line per tool: name(arg*, arg?) - first sentence. */
function signature(t) {
  const props = t.inputSchema?.properties ?? {};
  const req = new Set(t.inputSchema?.required ?? []);
  const type = (s) => (s?.enum ? s.enum.slice(0, 6).join('|') + (s.enum.length > 6 ? '|…' : '') : s?.type === 'array' ? `${s.items?.type ?? 'any'}[]` : s?.type ?? 'any');
  const args = Object.entries(props).map(([k, v]) => `${k}${req.has(k) ? '' : '?'}:${type(v)}`).join(', ');
  const first = String(t.description || '').split(/(?<=\.)\s/)[0].slice(0, 160);
  return `${t.name}(${args}) - ${first}`;
}

const META = [
  {
    name: 'find_tools',
    title: 'Find more tools',
    description: 'Search the editor\'s other tools by what you want to do ("color", "keyframe", "music", "transcript", "template", "version") and get one line each: name(args, ?=optional) - what it does. Pass names to get their full input schemas. Then call them with run_tool.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match against tool names and descriptions (empty: list every tool name)' },
        names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names to get full schemas for' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'run_tool',
    title: 'Run a tool',
    description: 'Run any editor tool by name (from find_tools) with its arguments. Same result as calling it directly.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Tool name' }, arguments: { type: 'object', description: 'Its arguments' } },
      required: ['name'],
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  },
];

const SAMPLE_RESOURCES = [
  { uri: 'qve://project', name: 'project', title: 'Open project (JSON)', description: 'The open edit: canvas, tracks, clips, markers', mimeType: 'application/json' },
  { uri: 'qve://timeline', name: 'timeline', title: 'Timeline summary', description: 'A readable summary of the tracks and clips', mimeType: 'text/plain' },
  { uri: 'qve://media', name: 'media', title: 'Media library', description: 'Imported media files with duration, size and kind', mimeType: 'application/json' },
];

// ---------------------------------------------------------------- token

function readToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t.length >= 32) return t;
  } catch { /* none yet */ }
  return regenerateToken();
}

function regenerateToken() {
  const t = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  return t;
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- client config

/** How an MCP client launches the stdio bridge with this install. */
export function stdioLaunch() {
  // In the packaged app the script lives outside the asar archive (package.json asarUnpack).
  const root = ROOT.replace(/app\.asar(?=$|[\\/])/, 'app.asar.unpacked');
  const script = path.join(root, 'server', 'mcp-stdio.mjs');
  const env = {};
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  if (process.env.QVE_MCP_DISCOVERY) env.QVE_MCP_DISCOVERY = path.resolve(process.env.QVE_MCP_DISCOVERY);
  return { command: process.execPath, args: [script], ...(Object.keys(env).length ? { env } : {}) };
}

const claudeDesktopFile = () => process.env.QVE_CLAUDE_DESKTOP_CONFIG
  || path.join(appDataDir(), 'Claude', 'claude_desktop_config.json');

/** Quote for the shell the user pastes into: a Mac / Linux shell, or PowerShell and cmd alike. */
const shq = (s) => (process.platform === 'win32' ? `"${s}"` : `'${String(s).replace(/'/g, `'\\''`)}'`);

function clientConfigs(port, token) {
  const launch = stdioLaunch();
  const desktop = { mcpServers: { [SERVER_NAME]: launch } };
  // Windows shells mangle quotes inside JSON, so there the command is spelled out.
  const code = process.platform === 'win32'
    ? ['claude mcp add', SERVER_NAME, ...Object.entries(launch.env ?? {}).map(([k, v]) => `--env ${shq(`${k}=${v}`)}`), '--', shq(launch.command), ...launch.args.map(shq)].join(' ')
    : `claude mcp add-json ${SERVER_NAME} ${shq(JSON.stringify({ type: 'stdio', ...launch }))}`;
  const url = `http://127.0.0.1:${port}/mcp`;
  const http = `claude mcp add --transport http ${SERVER_NAME} ${url} --header ${shq(`Authorization: Bearer ${token}`)}`;
  return { launch, claudeDesktop: JSON.stringify(desktop, null, 2), claudeDesktopFile: claudeDesktopFile(), claudeCode: code, claudeCodeHttp: http, url };
}

/** Merge our entry into Claude Desktop's config (only when the user clicks the button). */
async function installClaudeDesktop() {
  const file = claudeDesktopFile();
  let config = {};
  let backup = null;
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '');
    try { config = raw.trim() ? JSON.parse(raw) : {}; } catch { throw Object.assign(new Error(`${file} is not valid JSON; fix it or add the snippet by hand`), { status: 409 }); }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Object.assign(new Error(`${file} has an unexpected shape; add the snippet by hand`), { status: 409 });
    backup = `${file}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const servers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
  config.mcpServers = { ...servers, [SERVER_NAME]: stdioLaunch() };
  await writeAtomic(fs.existsSync(file) ? fs.realpathSync(file) : file, JSON.stringify(config, null, 2) + '\n');
  return { file, backup };
}

function claudeDesktopInstalled() {
  try {
    const entry = JSON.parse(fs.readFileSync(claudeDesktopFile(), 'utf8'))?.mcpServers?.[SERVER_NAME];
    const want = stdioLaunch();
    return entry ? (entry.command === want.command && JSON.stringify(entry.args) === JSON.stringify(want.args) ? 'current' : 'different') : 'no';
  } catch {
    return 'no';
  }
}

// ---------------------------------------------------------------- server

const clientLabel = (info) => {
  const n = String(info?.name || '');
  if (/claude[-_ ]?code/i.test(n)) return 'Claude Code';
  if (/claude/i.test(n)) return 'Claude';
  return n ? n.replace(/[-_]+/g, ' ') : 'Assistant';
};

/**
 * Add the MCP routes to the app. `onNeedWindow` opens the editor window when a
 * call arrives and no page is connected. Call started(port) once listening.
 */
export function registerMcp(app, { onNeedWindow } = {}) {
  let token = readToken();
  let port = 0;
  // Snapshot runs (development aid) don't announce themselves unless told where.
  const announce = !process.env.QVE_SNAPSHOT || !!process.env.QVE_MCP_DISCOVERY;
  const sessions = new Map(); // id -> { transport, server, client, connectedAt, lastSeen, calls }
  const recent = []; // last tool calls, newest first

  const toolsChanged = () => { for (const s of sessions.values()) s.server.sendToolListChanged().catch(() => {}); };
  const bridge = createBridge({ onNeedWindow, onManifest: (changed) => { describe(); if (changed) toolsChanged(); } });
  settingsEvents.on('change', (next, prev) => { if ((next.mcpLean !== false) !== (prev.mcpLean !== false)) { describe(); toolsChanged(); } });

  // ---- request checks
  /** The editor page's own calls (same origin, right host; security.js checks every route already). */
  const pageGuard = (req, res, next) => (hostOk(req) && originOk(req) ? next() : res.status(403).json({ error: 'Forbidden' }));
  /** MCP clients: localhost host, no foreign browser origin, the bearer token. */
  const mcpGuard = (req, res, next) => {
    const deny = (status, message) => res.status(status).json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });
    if (!hostOk(req)) return deny(403, 'Forbidden host');
    if (!originOk(req)) return deny(403, 'Forbidden origin');
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    if (!m || !sameSecret(m[1].trim(), token)) {
      res.set('WWW-Authenticate', 'Bearer realm="Quick Video Editor"');
      return deny(401, 'Missing or wrong token. Copy the setup from Quick Video Editor → Settings → AI assistants.');
    }
    next();
  };

  // ---- tools that run here, not in the page
  const NATIVE = [{
    name: 'import_media',
    title: 'Import media files',
    description: 'Copy local video, photo, audio or 3D model (.glb) files into the editor\'s media library (the same as File → Import). Paths must be absolute (~ is allowed). Optionally put them on the timeline: videos, photos and 3D models go one after another at the end of the main video track, audio at `start`. Returns the media names to use with other tools.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Absolute paths of local files (.mp4, .mov, .png, .jpg, .mp3, .wav, .m4a, .glb, ...)' },
        add_to_timeline: { type: 'boolean', description: 'Also add them to the timeline (default false)' },
        start: { type: 'number', minimum: 0, description: 'Timeline time for audio files when add_to_timeline is true (default: playhead)' },
      },
      required: ['paths'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, ctx) {
      const names = [];
      const problems = [];
      for (const raw of args.paths ?? []) {
        const p = path.resolve(String(raw).replace(/^~(?=$|[\\/])/, () => os.homedir()));
        const ext = path.extname(p).toLowerCase();
        try {
          if (!MEDIA_EXT.has(ext)) throw new Error(`unsupported file type "${ext || 'none'}"`);
          const st = await fs.promises.stat(p);
          if (!st.isFile()) throw new Error('not a file');
          const dest = uniquePath(DIRS.media, path.basename(p, path.extname(p)), ext);
          await fs.promises.copyFile(p, dest);
          names.push(path.basename(dest));
        } catch (e) {
          problems.push(`${raw}: ${e.code === 'ENOENT' ? 'file not found' : e.message}`);
        }
      }
      if (!names.length) return { isError: true, content: [{ type: 'text', text: `Nothing imported. ${problems.join('; ')}` }] };
      return bridge.call('tool', '_after_import', { names, problems, add_to_timeline: !!args.add_to_timeline, start: args.start }, ctx);
    },
  }];

  const toolDefs = (m) => [...NATIVE.map(({ run, ...t }) => t), ...(m?.tools ?? []).filter((t) => !NATIVE.some((n) => n.name === t.name))];
  const allToolDefs = async () => toolDefs((await bridge.freshManifest()) ?? await bridge.waitManifest());
  const lean = () => readSettings().mcpLean !== false;
  const listed = (all) => (lean() ? [...all.filter((t) => CORE.includes(t.name)), ...META] : all);

  const serverInfo = { name: SERVER_NAME, title: 'Quick Video Editor', version: VERSION };
  const greeting = () => ({ capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} }, instructions: INSTRUCTIONS + (lean() ? LEAN_NOTE : '') });

  /** Leave these answers for the stdio bridge, which gives them while the editor is closed. */
  function describe() {
    if (!announce || !bridge.manifest) return;
    try {
      writeAbout({ app: VERSION, answers: {
        initialize: { ...greeting(), serverInfo },
        'tools/list': { tools: listed(toolDefs(bridge.manifest)) },
        'prompts/list': { prompts: promptList() },
        'resources/list': { resources: SAMPLE_RESOURCES },
      } });
    } catch (err) {
      console.error('MCP: could not write what the editor can do:', err.message);
    }
  }

  async function findTools(args) {
    const all = await allToolDefs();
    if (Array.isArray(args.names) && args.names.length) {
      const hit = all.filter((t) => args.names.includes(t.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      const miss = args.names.filter((n) => !hit.some((t) => t.name === n));
      return { content: [{ type: 'text', text: JSON.stringify(hit) + (miss.length ? `\nUnknown: ${miss.join(', ')}` : '') }] };
    }
    const words = String(args.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return { content: [{ type: 'text', text: `${all.length} tools: ${all.map((t) => t.name).join(', ')}` }] };
    const score = (t) => { const hay = `${t.name} ${t.title} ${t.description}`.toLowerCase(); return words.reduce((n, w) => n + (t.name.includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0), 0); };
    const hits = all.map((t) => [t, score(t)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t]) => signature(t));
    return { content: [{ type: 'text', text: hits.length ? hits.join('\n') : 'No match. Try other words, or an empty query for every tool name.' }] };
  }

  function remember(entry) {
    recent.unshift(entry);
    recent.length = Math.min(recent.length, 40);
  }

  function makeServer(session, { Server, CallToolRequestSchema, GetPromptRequestSchema, ListPromptsRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema }) {
    const server = new Server(serverInfo, greeting());
    server.oninitialized = () => { session.client = clientLabel(server.getClientVersion()); };

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed(await allToolDefs()) }));

    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const { name, arguments: args = {} } = req.params;
      const token = extra._meta?.progressToken;
      const onProgress = token === undefined ? undefined : (progress, total, message) => {
        extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress, ...(total ? { total } : {}), ...(message ? { message } : {}) } }).catch(() => {});
      };
      const ctx = { client: session.client || 'Assistant', onProgress, signal: extra.signal };
      const t0 = Date.now();
      session.lastSeen = t0;
      session.calls++;
      let result;
      try {
        let tool = name, input = args;
        if (name === 'find_tools') result = await findTools(args);
        else {
          if (name === 'run_tool') { tool = String(args.name || ''); input = args.arguments && typeof args.arguments === 'object' ? args.arguments : {}; if (!tool || tool === 'run_tool' || tool === 'find_tools') throw new Error('run_tool needs the name of another tool (see find_tools)'); }
          const native = NATIVE.find((t) => t.name === tool);
          result = native ? await native.run(input, ctx) : await bridge.call('tool', tool, input, ctx);
        }
        if (!result || !Array.isArray(result.content)) result = { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
      } catch (err) {
        result = { isError: true, content: [{ type: 'text', text: err.message }] };
      }
      const first = result.content.find((c) => c.type === 'text')?.text ?? (result.content[0]?.type === 'image' ? 'image' : '');
      remember({ at: t0, ms: Date.now() - t0, client: ctx.client, tool: name === 'run_tool' ? String(args.name || name) : name, ok: !result.isError, summary: first.split('\n')[0].slice(0, 160) });
      return result;
    });

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: SAMPLE_RESOURCES }));
    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      const uri = req.params.uri;
      if (!SAMPLE_RESOURCES.some((r) => r.uri === uri)) throw new Error(`Unknown resource ${uri}`);
      const r = await bridge.call('resource', uri, {}, { client: session.client || 'Assistant' });
      return { contents: [{ uri, mimeType: r.mimeType, text: r.text }] };
    });

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: promptList() }));
    server.setRequestHandler(GetPromptRequestSchema, async (req) => getPrompt(req.params.name, req.params.arguments ?? {}));
    return server;
  }

  // ---- Streamable HTTP endpoint
  app.all('/mcp', mcpGuard, express.json({ limit: '16mb' }), async (req, res) => {
    try {
      const sid = req.headers['mcp-session-id'];
      let s = sid ? sessions.get(String(sid)) : null;
      if (!s) {
        const lib = await loadSdk();
        const { StreamableHTTPServerTransport, isInitializeRequest } = lib;
        const body = req.body;
        const init = req.method === 'POST' && (Array.isArray(body) ? body.some(isInitializeRequest) : isInitializeRequest(body));
        if (!init) {
          return res.status(sid ? 404 : 400).json({ jsonrpc: '2.0', error: { code: -32000, message: sid ? 'Session not found (the editor restarted?); initialize again' : 'Send initialize first' }, id: null });
        }
        s = { transport: null, server: null, client: 'Assistant', connectedAt: Date.now(), lastSeen: Date.now(), calls: 0 };
        const session = s;
        s.transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => { sessions.set(id, session); },
        });
        s.transport.onclose = () => { if (s.transport.sessionId) sessions.delete(s.transport.sessionId); };
        s.server = makeServer(s, lib);
        await s.server.connect(s.transport);
      }
      s.lastSeen = Date.now();
      await s.transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('MCP:', err.message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: err.message }, id: null });
    }
  });

  // Forget clients that went away without saying so.
  const gc = setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.lastSeen > 6 * 3600_000) { sessions.delete(id); s.transport.close().catch(() => {}); }
  }, 600_000);
  gc.unref();

  // ---- editor page: command bridge, status, setup
  bridge.register(app, pageGuard);

  app.get('/api/mcp/status', pageGuard, (req, res) => {
    const now = Date.now();
    res.json({
      running: true,
      port,
      token,
      tokenFile: TOKEN_FILE,
      discoveryFile: discoveryFile(),
      pageConnected: bridge.connected,
      tools: (bridge.manifest?.tools?.length ?? 0) + NATIVE.length,
      lean: lean(),
      tokens: (() => {
        const all = toolDefs(bridge.manifest);
        const est = (list) => Math.round(JSON.stringify(list).length / 3.6);
        return { full: est(all), lean: est([...all.filter((t) => CORE.includes(t.name)), ...META]) };
      })(),
      clients: [...sessions.values()]
        .filter((s) => now - s.lastSeen < 30 * 60_000)
        .map((s) => ({ name: s.client, connectedAt: s.connectedAt, lastSeen: s.lastSeen, calls: s.calls })),
      recent,
      claudeDesktopInstalled: claudeDesktopInstalled(),
      ...clientConfigs(port, token),
    });
  });

  app.post('/api/mcp/token', pageGuard, (req, res) => {
    token = regenerateToken();
    for (const [id, s] of sessions) { sessions.delete(id); s.transport.close().catch(() => {}); }
    publish();
    res.json({ ok: true });
  });

  app.post('/api/mcp/claude-desktop', pageGuard, async (req, res) => {
    try { res.json(await installClaudeDesktop()); }
    catch (err) { res.status(err.status || 500).json({ error: err.message }); }
  });

  // ---- discovery file
  function publish() {
    if (!announce || !port) return;
    try {
      writeDiscovery({ version: 1, pid: process.pid, port, url: `http://127.0.0.1:${port}/mcp`, token, app: VERSION, dataDir: DATA, startedAt: new Date().toISOString() });
    } catch (err) {
      console.error('MCP: could not write the discovery file:', err.message);
    }
  }
  const cleanup = () => { if (announce) clearDiscovery(); };
  process.once('exit', cleanup);

  return {
    started(p) { port = p; publish(); console.log(`  MCP: http://127.0.0.1:${p}/mcp (token in ${TOKEN_FILE})`); },
    close() { cleanup(); for (const s of sessions.values()) s.transport.close().catch(() => {}); },
  };
}
