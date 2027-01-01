// Settings → AI assistants (MCP): status, setup for Claude Desktop / Claude
// Code / other MCP clients, token, and the recent tool calls.

import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw, Sparkles } from 'lucide-react';
import { toast } from '../../lib/editor';
import { flushSettings, updateSettings } from '../../lib/settings';
import { Switch } from '../Controls';
import './McpSettings.css';
import { keys, thisComputer } from '../../lib/platform';

interface Status {
  running: boolean;
  port: number;
  token: string;
  pageConnected: boolean;
  tools: number;
  lean: boolean;
  tokens: { full: number; lean: number };
  clients: { name: string; connectedAt: number; lastSeen: number; calls: number }[];
  recent: { at: number; ms: number; client: string; tool: string; ok: boolean; summary: string }[];
  claudeDesktop: string;
  claudeDesktopFile: string;
  claudeDesktopInstalled: 'current' | 'different' | 'no';
  claudeCode: string;
  claudeCodeHttp: string;
  url: string;
  discoveryFile: string;
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

function CopyBlock({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }
    catch { toast('Couldn\'t copy. Select the text and copy it by hand.'); }
  };
  return (
    <div className="mcp-copy">
      <div className="mcp-copy-head">
        <span>{label}</span>
        <button className="btn ghost sm" onClick={copy}>{done ? <Check size={12} /> : <Copy size={12} />}{done ? 'Copied' : 'Copy'}</button>
      </div>
      <pre>{value}</pre>
      {hint && <p className="mcp-hint">{hint}</p>}
    </div>
  );
}

export function McpSettings() {
  const [st, setSt] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const load = () => fetch('/api/mcp/status').then((r) => r.json()).then((s) => { setSt(s); setError(null); }, (e) => setError(e.message));
  useEffect(() => {
    load();
    const t = window.setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);

  const install = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/mcp/claude-desktop', { method: 'POST' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      toast(`Added to Claude Desktop${j.backup ? ' (old config backed up)' : ''}. Restart Claude Desktop to use it.`);
      load();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const regenerate = async () => {
    if (!window.confirm('Make a new token? Clients set up over HTTP with the old token stop working until you paste the new one. The Claude Desktop / Claude Code setup keeps working (it reads the token itself).')) return;
    await fetch('/api/mcp/token', { method: 'POST' });
    toast('New token made');
    load();
  };

  if (!st) return <><h3>AI assistants (MCP)</h3><p className="dim">{error ? `The assistant server is not reachable: ${error}` : 'Loading…'}</p></>;
  const live = st.clients.filter((c) => Date.now() - c.lastSeen < 10 * 60_000);

  return (
    <div className="mcp-settings">
      <div className="mcp-hero">
        <span className="mcp-badge"><Sparkles size={16} /></span>
        <div>
          <h3>AI assistants (MCP)</h3>
          <p className="dim">Let Claude and other AI assistants edit with you. Ask for “cut the silences, add captions, put a lower third with my name, make it 9:16 and export for TikTok” and watch it happen here. Every change can be undone with {keys('⌘Z')}.</p>
        </div>
      </div>

      <div className="mcp-status">
        <span className={'mcp-dot' + (st.running && st.pageConnected ? ' on' : '')} />
        <b>{st.running ? 'Ready' : 'Not running'}</b>
        <span className="dim">· {st.tools} tools · local only, port {st.port}</span>
        <span className="mcp-spacer" />
        <span className="dim">{live.length ? live.map((c) => `${c.name} (${c.calls} call${c.calls === 1 ? '' : 's'}, ${ago(c.lastSeen)})`).join(' · ') : 'No assistant connected yet'}</span>
      </div>

      <div className="mcp-lean">
        <div>
          <b>Save tokens</b>
          <p className="dim">Assistants see {st.lean ? 'the' : ''} core tools and look up the rest when they need them: about {k(st.tokens.lean)} tokens to connect instead of {k(st.tokens.full)}. Turn off to list all {st.tools} tools.</p>
        </div>
        <Switch checked={st.lean} onChange={async (on) => { updateSettings({ mcpLean: on }); await flushSettings(); load(); }} label="Save tokens" />
      </div>

      <h4 className="mcp-sub">Claude Desktop</h4>
      <div className="set-row">
        <div className="set-label">
          <b>Add Quick Video Editor to Claude Desktop</b>
          <span>
            {st.claudeDesktopInstalled === 'current' ? 'Already added. Restart Claude Desktop if it doesn’t show the tools yet.'
              : st.claudeDesktopInstalled === 'different' ? 'Added before from another location; click to update it.'
                : 'Adds this app to Claude Desktop’s config (your other servers stay; the old file is backed up). Restart Claude Desktop afterwards.'}
          </span>
        </div>
        <div className="set-control">
          <button className="btn sm primary" onClick={install} disabled={busy}>{st.claudeDesktopInstalled === 'current' ? 'Add again' : st.claudeDesktopInstalled === 'different' ? 'Update' : 'Add to Claude Desktop'}</button>
        </div>
      </div>
      <CopyBlock label="Or paste into claude_desktop_config.json" value={st.claudeDesktop} hint={st.claudeDesktopFile} />

      <h4 className="mcp-sub">Claude Code</h4>
      <CopyBlock label="Run in a terminal" value={st.claudeCode} hint="Claude Code starts the bridge itself; Quick Video Editor opens when Claude uses one of its tools." />

      <h4 className="mcp-sub">Other MCP clients</h4>
      <CopyBlock label="Streamable HTTP (while the app is open)" value={showToken ? `${st.url}\nAuthorization: Bearer ${st.token}` : `${st.url}\nAuthorization: Bearer ••••••••••••`} hint={`Only programs on ${thisComputer} can connect, and only with the token. Web pages can’t reach it.`} />
      <div className="row mcp-token-row">
        <button className="btn ghost sm" onClick={() => setShowToken((v) => !v)}><KeyRound size={12} />{showToken ? 'Hide token' : 'Show token'}</button>
        <button className="btn ghost sm" onClick={regenerate}><RefreshCw size={12} />Regenerate token</button>
        {showToken && <CopyInline value={st.claudeCodeHttp} label="Copy Claude Code HTTP command" />}
      </div>

      <h4 className="mcp-sub">Recent assistant actions</h4>
      {st.recent.length ? (
        <div className="mcp-log">
          {st.recent.slice(0, 14).map((r, i) => (
            <div key={i} className={'mcp-log-row' + (r.ok ? '' : ' bad')}>
              <span className="mcp-log-time">{new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span className="mcp-log-tool">{r.tool}</span>
              <span className="mcp-log-sum">{r.summary}</span>
              <span className="mcp-log-ms">{r.ms < 1000 ? `${r.ms} ms` : `${(r.ms / 1000).toFixed(1)} s`}</span>
            </div>
          ))}
        </div>
      ) : <p className="dim mcp-hint">Nothing yet. Once an assistant is connected, its tool calls show up here.</p>}
    </div>
  );
}

function CopyInline({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn ghost sm" onClick={async () => { await navigator.clipboard.writeText(value).catch(() => {}); setDone(true); setTimeout(() => setDone(false), 1500); }}>
      {done ? <Check size={12} /> : <Copy size={12} />}{done ? 'Copied' : label}
    </button>
  );
}
