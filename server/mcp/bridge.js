// Command bridge between the MCP server (here, in Node) and the editor page,
// where the project lives. The page opens an SSE stream (GET /api/mcp/bridge),
// receives commands on it and posts results back. Works the same in the
// desktop app and in a browser tab; the newest connected page gets commands.
//
//   GET  /api/mcp/bridge                 SSE: 'hello' {id}, 'call' {id, kind, name, args, client, dirs}, 'cancel' {id}
//   POST /api/mcp/bridge/:bid/manifest   {tools: [...]} the page's tool list
//   POST /api/mcp/bridge/:bid/result     {id, ok, result | error}
//   POST /api/mcp/bridge/:bid/progress   {id, progress, total?, message?}
//
// The bridge id is only sent on the SSE stream, which other sites can't read
// (no CORS headers), so only the editor page can answer commands.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { DIRS } from '../paths.js';

const MANIFEST_FILE = () => path.join(DIRS.cache, 'mcp-tools.json');
const WAIT_FOR_PAGE_MS = 45_000;

export function createBridge({ onNeedWindow, onManifest } = {}) {
  const pages = new Map(); // bid -> { id, res, at }
  const pending = new Map(); // call id -> { bid, resolve, reject, onProgress, timer }
  const waiters = new Set();
  let manifest = null;
  let fresh = false; // a page of this run sent its tool list
  let waitedFresh = false;
  try { manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE(), 'utf8')); } catch { /* first run */ }

  const newest = () => [...pages.values()].sort((a, b) => b.at - a.at)[0] ?? null;

  function send(page, event, data) {
    page.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Wait (opening the window if needed) until a page is connected. */
  async function page() {
    const p = newest();
    if (p) return p;
    try { onNeedWindow?.(); } catch { /* best effort */ }
    return new Promise((resolve, reject) => {
      const w = { resolve, timer: setTimeout(() => { waiters.delete(w); reject(new Error('The Quick Video Editor window is not open. Open the app and try again.')); }, WAIT_FOR_PAGE_MS) };
      waiters.add(w);
    });
  }

  /**
   * Run a command in the page. kind: 'tool' | 'resource'. Resolves with the
   * page's result. onProgress(progress, total, message) gets progress posts.
   */
  async function call(kind, name, args, { client = 'Assistant', onProgress, signal, timeoutMs = 15 * 60_000 } = {}) {
    const p = await page();
    const id = crypto.randomBytes(8).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${name} took too long`)); }, timeoutMs);
      pending.set(id, { bid: p.id, resolve, reject, onProgress, timer });
      signal?.addEventListener('abort', () => {
        const pg = pages.get(p.id);
        if (pg) send(pg, 'cancel', { id });
      }, { once: true });
      send(p, 'call', { id, kind, name, args: args ?? {}, client, dirs: { exports: DIRS.exports, media: DIRS.media } });
    });
  }

  function settle(id, fn) {
    const c = pending.get(id);
    if (!c) return false;
    pending.delete(id);
    clearTimeout(c.timer);
    fn(c);
    return true;
  }

  function register(app, guard) {
    app.get('/api/mcp/bridge', guard, (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const pg = { id: crypto.randomBytes(16).toString('hex'), res, at: Date.now() };
      pages.set(pg.id, pg);
      send(pg, 'hello', { id: pg.id });
      for (const w of waiters) { clearTimeout(w.timer); w.resolve(pg); }
      waiters.clear();
      const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      req.on('close', () => {
        clearInterval(ping);
        pages.delete(pg.id);
        // Calls the page was running can't finish now (reload, window closed).
        for (const [id, c] of pending) if (c.bid === pg.id) settle(id, (x) => x.reject(new Error('The editor window was closed or reloaded while running this')));
      });
    });

    const own = (req, res, next) => (pages.has(req.params.bid) ? next() : res.status(403).json({ error: 'Unknown bridge' }));
    const body = express.json({ limit: '64mb' });

    app.post('/api/mcp/bridge/:bid/manifest', guard, own, body, (req, res) => {
      const next = { tools: Array.isArray(req.body?.tools) ? req.body.tools : [], resources: req.body?.resources ?? [] };
      const changed = JSON.stringify(next) !== JSON.stringify(manifest);
      manifest = next;
      fresh = true;
      if (changed) {
        try { fs.writeFileSync(MANIFEST_FILE(), JSON.stringify(next)); } catch { /* cache only */ }
      }
      onManifest?.(changed);
      res.json({ ok: true });
    });

    app.post('/api/mcp/bridge/:bid/result', guard, own, body, (req, res) => {
      const { id, ok, result, error } = req.body ?? {};
      settle(id, (c) => (ok ? c.resolve(result) : c.reject(new Error(String(error || 'Failed')))));
      res.json({ ok: true });
    });

    app.post('/api/mcp/bridge/:bid/progress', guard, own, body, (req, res) => {
      const c = pending.get(req.body?.id);
      if (c?.onProgress) try { c.onProgress(Number(req.body.progress) || 0, req.body.total, req.body.message); } catch { /* client gone */ }
      res.json({ ok: true });
    });
  }

  return {
    register,
    call,
    get manifest() { return manifest; },
    get connected() { return pages.size > 0; },
    /**
     * The tool list from this run's page. The cached list can be from an older
     * version, so the first listing waits a little for the page to send its own.
     */
    async freshManifest(ms = 10_000) {
      if (!fresh && !waitedFresh) {
        waitedFresh = true;
        const t0 = Date.now();
        while (!fresh && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
      }
      return manifest;
    },
    /** Wait for the page's tool list (first run, before the page ever connected). */
    async waitManifest() {
      if (manifest) return manifest;
      await page().catch(() => null);
      const t0 = Date.now();
      while (!manifest && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 100));
      return manifest;
    },
  };
}
