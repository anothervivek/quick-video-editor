import { useEffect, useMemo, useState } from 'react';
import { Info, Keyboard, MonitorPlay, Plus, RotateCcw, Settings2, Share, Sparkles, X } from 'lucide-react';
import { toast } from '../../lib/editor';
import { api } from '../../lib/api';
import { app, SettingsTab, useApp } from '../../lib/appState';
import { ACCENTS, flushSettings, updateSettings, useSettings } from '../../lib/settings';
import {
  ACTIONS, ActionGroup, allConflicts, bind, comboLabel, comboOf, conflictsWith, keysFor, pauseShortcuts, resetAllBindings, resetBinding, unbind,
} from '../../lib/keymap';
import { useProxies, runningProxies, PROXY_SIZE } from '../../lib/proxy';
import { QUALITY, setQuality, useView } from '../viewer/viewState';
import { Segmented } from '../Controls';
import { SITE_URL, FEEDBACK_EMAIL, feedbackHref, useAppVersion } from '../about/MadeBy';
import { McpSettings } from './McpSettings';
import './SettingsModal.css';

const TABS: { value: SettingsTab; label: string; icon: React.ReactNode }[] = [
  { value: 'general', label: 'General', icon: <Settings2 size={14} /> },
  { value: 'preview', label: 'Preview', icon: <MonitorPlay size={14} /> },
  { value: 'export', label: 'Export', icon: <Share size={14} /> },
  { value: 'shortcuts', label: 'Shortcuts', icon: <Keyboard size={14} /> },
  { value: 'assistants', label: 'AI assistants', icon: <Sparkles size={14} /> },
  { value: 'about', label: 'About', icon: <Info size={14} /> },
];

const close = () => { flushSettings(); app.set({ settingsOpen: false }); };

export function SettingsModal() {
  const tab = useApp((s) => s.settingsTab);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.kb-recording')) { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal settings-modal">
        <nav className="settings-nav">
          <h2>Settings</h2>
          {TABS.map((t) => (
            <button key={t.value} className={tab === t.value ? 'on' : ''} onClick={() => app.set({ settingsTab: t.value })}>{t.icon}<span>{t.label}</span></button>
          ))}
        </nav>
        <div className="settings-body">
          <button className="icon-btn settings-close" onClick={close} title="Close (Esc)"><X size={15} /></button>
          {tab === 'general' && <General />}
          {tab === 'preview' && <Preview />}
          {tab === 'export' && <ExportSettings />}
          {tab === 'shortcuts' && <Shortcuts />}
          {tab === 'assistants' && <McpSettings />}
          {tab === 'about' && <About />}
        </div>
      </div>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label"><b>{label}</b>{hint && <span>{hint}</span>}</div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function General() {
  const aspect = useSettings((s) => s.defaultAspect);
  const fps = useSettings((s) => s.defaultFps);
  const autosave = useSettings((s) => s.autosaveMinutes);
  const accent = useSettings((s) => s.accent);
  return (
    <>
      <h3>General</h3>
      <Row label="New project shape" hint="Used by File → New Project. Landscape follows your first clip until you pick a size.">
        <Segmented value={aspect} onChange={(v) => updateSettings({ defaultAspect: v })} options={[{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }, { value: '1:1', label: '1:1' }, { value: '4:5', label: '4:5' }]} />
      </Row>
      <Row label="New project frame rate">
        <Segmented value={fps} onChange={(v) => updateSettings({ defaultFps: v })} options={[24, 25, 30, 50, 60].map((f) => ({ value: f, label: String(f) }))} />
      </Row>
      <Row label="Autosave" hint="Your open edit is always kept between launches. This also saves the project file you saved with ⌘S.">
        <Segmented value={autosave} onChange={(v) => updateSettings({ autosaveMinutes: v })} options={[{ value: 0, label: 'Off' }, { value: 1, label: 'Every minute' }, { value: 5, label: '5 min' }, { value: 10, label: '10 min' }]} />
      </Row>
      <Row label="Accent color">
        <div className="accent-row">
          {ACCENTS.map((a) => (
            <button key={a.id} className={'accent-swatch' + (accent === a.id ? ' on' : '')} style={{ background: a.color }} title={a.label} onClick={() => updateSettings({ accent: a.id })} />
          ))}
        </div>
      </Row>
    </>
  );
}

function Preview() {
  const quality = useView((s) => s.quality);
  const policy = useSettings((s) => s.proxies);
  const status = useProxies((s) => s.status);
  const running = runningProxies(status);
  const ready = Object.entries(status).filter(([, st]) => st.state === 'done');
  return (
    <>
      <h3>Preview</h3>
      <Row label="Preview quality" hint="Lower quality plays heavy edits more smoothly. Export is always full quality.">
        <Segmented value={quality} onChange={setQuality} options={QUALITY.map((q) => ({ value: q.value, label: q.label }))} />
      </Row>
      <Row label="Proxy files" hint={`Light copies of big videos for smooth playback (${PROXY_SIZE[quality]} px at ${quality} quality). Only the preview uses them; exports use your original files.`}>
        <Segmented value={policy} onChange={(v) => updateSettings({ proxies: v })} options={[{ value: 'auto', label: 'For 4K and up' }, { value: 'always', label: 'For all videos' }, { value: 'off', label: 'Off' }]} />
      </Row>
      {(running.length > 0 || ready.length > 0) && (
        <div className="proxy-list">
          {running.map((r) => (
            <div key={r.name} className="proxy-item">
              <span className="clip-name">{r.name}</span>
              <div className="bar"><div style={{ width: `${Math.round(r.progress * 100)}%` }} /></div>
              <span className="num dim">{Math.round(r.progress * 100)}%</span>
            </div>
          ))}
          {ready.length > 0 && <p className="hint inline">{ready.length} proxy file{ready.length > 1 ? 's' : ''} ready. They live in the app's cache folder.</p>}
        </div>
      )}
    </>
  );
}

function ExportSettings() {
  const folder = useSettings((s) => s.exportFolder);
  const choose = async () => {
    const r = await fetch('/api/settings/choose-folder', { method: 'POST' }).then((x) => x.json()).catch(() => ({ path: null }));
    if (!r.path) return;
    updateSettings({ exportFolder: r.path });
    const err = await flushSettings();
    if (err) { toast(err); updateSettings({ exportFolder: '' }); }
  };
  return (
    <>
      <h3>Export</h3>
      <Row label="Save exports to" hint="Videos, audio, LUTs, frames and chapter files go here.">
        <div className="folder-pick">
          <code title={folder || 'exports folder next to your media'}>{folder || 'Quick Video Editor/exports'}</code>
          <div className="row">
            <button className="btn sm" onClick={choose}>Choose…</button>
            <button className="btn ghost sm" onClick={() => api.reveal('exports')}>Show</button>
            {folder && <button className="btn ghost sm" onClick={() => updateSettings({ exportFolder: '' })}>Use default</button>}
          </div>
        </div>
      </Row>
    </>
  );
}

const GROUPS: ActionGroup[] = ['Playback', 'Editing', 'Timeline', 'View', 'File'];

function Shortcuts() {
  const keymap = useSettings((s) => s.keymap);
  const [filter, setFilter] = useState('');
  const conflicts = useMemo(() => allConflicts(), [keymap]);
  const changed = Object.keys(keymap).length;
  const shown = ACTIONS.filter((a) => !filter || a.label.toLowerCase().includes(filter.toLowerCase()) || keysFor(a.id).some((k) => comboLabel(k).toLowerCase().includes(filter.toLowerCase())));
  return (
    <>
      <div className="row space">
        <h3>Keyboard shortcuts</h3>
        <button className="btn ghost sm" onClick={resetAllBindings} disabled={!changed}><RotateCcw size={12} /> Reset all</button>
      </div>
      <input className="text-input" placeholder="Search actions or keys" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      {conflicts.size > 0 && <p className="hint inline warn-text">{conflicts.size} key{conflicts.size > 1 ? 's are' : ' is'} used by more than one action; only the first one runs.</p>}
      <div className="kb-list">
        {GROUPS.map((g) => {
          const items = shown.filter((a) => a.group === g);
          if (!items.length) return null;
          return (
            <section key={g}>
              <h4>{g}</h4>
              {items.map((a) => <ShortcutRow key={a.id} id={a.id} label={a.label} custom={a.id in keymap} conflicts={conflicts} />)}
            </section>
          );
        })}
      </div>
      <p className="hint inline">Click a key to change it, or + to add another. Menu items show their usual keys.</p>
    </>
  );
}

function ShortcutRow({ id, label, custom, conflicts }: { id: string; label: string; custom: boolean; conflicts: Map<string, string[]> }) {
  const keys = keysFor(id);
  const [recording, setRecording] = useState<number | null>(null); // index being replaced; keys.length = adding
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (recording === null) return;
    pauseShortcuts(true);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setRecording(null); setPending(null); return; }
      const combo = comboOf(e);
      if (!combo) return;
      if (conflictsWith(combo, id).length) { setPending(combo); return; }
      bind(id, combo, recording);
      setRecording(null);
      setPending(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); pauseShortcuts(false); };
  }, [recording, id]);

  const others = pending ? conflictsWith(pending, id) : [];
  return (
    <div className={'kb-row' + (recording !== null ? ' kb-recording' : '')}>
      <span className="kb-label">{label}{custom && <i className="kb-custom" title="Changed from the default" />}</span>
      <div className="kb-keys">
        {keys.map((k, i) => (
          <span key={k} className={'kb-chip' + (conflicts.has(k) ? ' conflict' : '') + (recording === i ? ' rec' : '')}>
            <button onClick={() => { setRecording(i); setPending(null); }} title={conflicts.has(k) ? 'Also used by another action' : 'Click, then press the new key'}>{recording === i ? 'Press a key…' : comboLabel(k)}</button>
            <button className="kb-x" onClick={() => unbind(id, k)} title="Remove this key"><X size={10} /></button>
          </span>
        ))}
        {recording === keys.length
          ? <span className="kb-chip rec"><button>Press a key…</button></span>
          : <button className="kb-add" onClick={() => { setRecording(keys.length); setPending(null); }} title="Add a key"><Plus size={11} /></button>}
        {custom && <button className="kb-add" onClick={() => resetBinding(id)} title="Back to the default keys"><RotateCcw size={11} /></button>}
      </div>
      {pending && (
        <div className="kb-conflict">
          <span><kbd>{comboLabel(pending)}</kbd> is used by <b>{others.map((o) => o.label).join(', ')}</b>.</span>
          <div className="row">
            <button className="btn ghost sm" onClick={() => { setPending(null); setRecording(null); }}>Cancel</button>
            <button className="btn primary sm" onClick={() => { bind(id, pending, recording ?? undefined); setPending(null); setRecording(null); }}>Use it here</button>
          </div>
        </div>
      )}
    </div>
  );
}

interface UpdateInfo { configured: boolean; current: string; latest?: string; newer?: boolean; url: string; notes?: string; error?: string }

function About() {
  const version = useAppVersion();
  const updateUrl = useSettings((s) => s.updateUrl);
  const [draft, setDraft] = useState(updateUrl);
  const [check, setCheck] = useState<UpdateInfo | 'checking' | null>(null);
  useEffect(() => setDraft(updateUrl), [updateUrl]);
  const runCheck = async () => {
    setCheck('checking');
    await flushSettings();
    const r = await fetch('/api/update-check').then((x) => x.json()).catch((e) => ({ configured: true, current: version, url: '', error: e.message }));
    setCheck(r);
    if (!r.configured) window.open(r.url, '_blank');
  };
  return (
    <>
      <div className="about-hero">
        <span className="logo about-logo" />
        <div>
          <h3>Quick Video Editor</h3>
          <span className="dim">Version {version || '…'}</span>
        </div>
      </div>
      <div className="about-links">
        <p>Made with ❤️ by <a href={SITE_URL} target="_blank" rel="noreferrer">@anothervivek</a></p>
        <p>Feedback and anything else: <a href={feedbackHref(version)} target="_blank" rel="noreferrer">{FEEDBACK_EMAIL}</a></p>
        <p><a href={SITE_URL} target="_blank" rel="noreferrer">anothervivek.com</a></p>
      </div>
      <div className="row">
        <a className="btn sm" href={feedbackHref(version)} target="_blank" rel="noreferrer">Send feedback</a>
        <button className="btn ghost sm" onClick={() => { app.set({ settingsOpen: false, homeOpen: false, tourOpen: true }); }}>Take the guided tour</button>
      </div>

      <h3 className="about-sub">Updates</h3>
      <Row label="Version file URL" hint="Optional. A link to a file with the latest version number (JSON with a “version” field, or plain text). Leave empty to open the releases page instead.">
        <input className="text-input" placeholder="https://…/latest.json" value={draft} onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft.trim() !== updateUrl && updateSettings({ updateUrl: draft.trim() })}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </Row>
      <div className="row">
        <button className="btn sm" onClick={runCheck} disabled={check === 'checking'}>{check === 'checking' ? 'Checking…' : 'Check for updates'}</button>
        {check && check !== 'checking' && (
          <span className="small">
            {check.error ? <span className="warn-text">Couldn't check: {check.error}</span>
              : !check.configured ? <span className="dim">Opened the releases page.</span>
              : check.newer ? <>Version {check.latest} is available. <a href={check.url} target="_blank" rel="noreferrer">Download</a></>
              : <span className="dim">You're up to date ({check.current}).</span>}
          </span>
        )}
      </div>
    </>
  );
}
