import { useEffect, useRef, useState } from 'react';
import { Bot, Clock3, CopyPlus, History, LifeBuoy, RotateCcw, Save, ShieldAlert, Trash2, X } from 'lucide-react';
import { toast, useEditor } from '../../lib/editor';
import { Project, normalizeProject, projectDuration } from '../../lib/project';
import {
  REASON_LABEL, VersionData, VersionEntry, VersionReason, deleteVersion, drawSchematic, listVersions, loadVersion, projectKey,
  restoreAsCopy, restoreVersion, setVersionInterval, snapshotNow, useVersions, versionThumbUrl, versions,
} from '../../lib/versions';
import { openProject } from '../topbar/projectFiles';
import { Segmented, fmtTime } from '../Controls';
import './Versions.css';

const REASON_ICON: Record<VersionReason, React.ReactNode> = {
  auto: <Clock3 size={12} />, manual: <Save size={12} />, 'before-risky': <ShieldAlert size={12} />, 'before-restore': <RotateCcw size={12} />,
  assistant: <Bot size={12} />, recovered: <LifeBuoy size={12} />,
};

const day = (at: number) => {
  const d = new Date(at), now = new Date();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ago = (at: number) => {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};

export const openVersions = () => { versions.set({ open: true }); listVersions().catch((e) => toast(e.message)); };

/** Version history: every autosave and safety copy of this project, to preview and restore. */
export function VersionsPanel() {
  const list = useVersions((s) => s.list);
  const loading = useVersions((s) => s.loading);
  const key = useVersions((s) => s.key);
  const minutes = useVersions((s) => s.minutes);
  const saving = useVersions((s) => s.saving);
  const project = useEditor((s) => s.project);
  const [sel, setSel] = useState<string | null>(null);
  const [data, setData] = useState<VersionData | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const close = () => versions.set({ open: false });

  useEffect(() => { if (key !== projectKey(project)) listVersions(projectKey(project)).catch(() => {}); }, [project.name]);
  useEffect(() => { if (!sel && list.length) setSel(list[0].id); }, [list, sel]);
  useEffect(() => {
    setData(null);
    setCopied(null);
    if (!sel) return;
    let dead = false;
    loadVersion(sel, key).then((d) => { if (!dead) setData(d); }).catch(() => {});
    return () => { dead = true; };
  }, [sel, key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const v = list.find((x) => x.id === sel) ?? null;
  const groups: { day: string; items: VersionEntry[] }[] = [];
  for (const it of list) {
    const d = day(it.at);
    if (groups[groups.length - 1]?.day !== d) groups.push({ day: d, items: [] });
    groups[groups.length - 1].items.push(it);
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal versions-modal" data-testid="versions-panel">
        <header>
          <h2><History size={15} /> Versions</h2>
          <div className="row">
            <span className="dim small">Autosave every</span>
            <Segmented value={minutes} onChange={setVersionInterval} options={[{ value: 2, label: '2 min' }, { value: 5, label: '5 min' }, { value: 10, label: '10 min' }, { value: 15, label: '15 min' }]} />
            <button className="btn sm" disabled={saving || !project.clips.length} onClick={() => run(async () => { await snapshotNow('manual'); toast('Saved a version of the edit'); })}><Save size={12} /> Save version now</button>
            <button className="icon-btn" onClick={close} title="Close (Esc)"><X size={16} /></button>
          </div>
        </header>

        <div className="versions-body">
          <div className="versions-list">
            {loading && !list.length && <p className="hint inline">Loading…</p>}
            {!loading && !list.length && (
              <div className="versions-empty">
                <Clock3 size={22} />
                <p>No versions of {key === '_session' ? 'this edit' : `“${key}”`} yet.</p>
                <p className="hint inline">A version is saved every {minutes} minutes while you edit, and before big changes such as deleting across tracks or an assistant's batch edit.</p>
              </div>
            )}
            {groups.map((g) => (
              <div key={g.day} className="versions-group">
                <div className="versions-day">{g.day}</div>
                {g.items.map((it) => (
                  <button key={it.id} className={'version-row' + (it.id === sel ? ' on' : '')} onClick={() => setSel(it.id)} data-version={it.id}>
                    <span className="version-thumb">{it.thumb ? <img src={versionThumbUrl(it, key)} alt="" loading="lazy" draggable={false} /> : <History size={14} />}</span>
                    <span className="version-meta">
                      <span className="version-time"><b className="num">{clock(it.at)}</b><span className="dim small">{ago(it.at)}</span></span>
                      <span className={'version-reason r-' + it.reason}>{REASON_ICON[it.reason]} {it.label || REASON_LABEL[it.reason] || it.reason}</span>
                      <span className="dim small num">{it.clips} clip{it.clips === 1 ? '' : 's'} · {fmtTime(it.duration)}</span>
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div className="version-preview">
            {v ? (
              <>
                <div className="version-big">
                  {v.thumb ? <img src={versionThumbUrl(v, key)} alt="" draggable={false} /> : <div className="dim">No picture</div>}
                </div>
                <Schematic project={data ? normalizeProject(data.data.project) : null} />
                <div className="version-facts">
                  <div><span>Saved</span><b>{new Date(v.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b></div>
                  <div><span>Why</span><b>{v.label || REASON_LABEL[v.reason]}</b></div>
                  <div><span>Clips</span><b className="num">{v.clips}</b></div>
                  <div><span>Length</span><b className="num">{fmtTime(v.duration)}</b></div>
                  <div><span>Canvas</span><b className="num">{v.w}×{v.h}</b></div>
                  {data && <div><span>Compared to now</span><b>{diffText(data.data.project, project)}</b></div>}
                </div>
                <div className="version-actions">
                  <button className="icon-btn" title="Delete this version" disabled={busy} onClick={() => run(async () => { await deleteVersion(v.id, key); setSel(null); })}><Trash2 size={14} /></button>
                  <span className="grow" />
                  <button className="btn" disabled={busy} onClick={() => run(async () => { const name = await restoreAsCopy(v.id, key); setCopied(name); toast(`Saved as the project “${name}”`); })} title="Save this version as a new project file; your current edit stays as it is">
                    <CopyPlus size={13} /> Restore as copy
                  </button>
                  <button className="btn primary" disabled={busy} onClick={() => run(async () => { await restoreVersion(v.id, key); close(); })} data-testid="version-restore" title="Replace the edit with this version (undo with ⌘Z)">
                    <RotateCcw size={13} /> Restore
                  </button>
                </div>
                {copied && (
                  <div className="version-copied">
                    Saved as <b>{copied}</b>.
                    <button className="btn ghost sm" onClick={() => run(async () => { await snapshotNow('before-restore', 'Before opening a restored copy'); await openProject(copied); close(); })}>Open it now</button>
                  </div>
                )}
                <p className="hint inline">Restoring keeps your current edit as a version first, so nothing is lost.</p>
              </>
            ) : (
              <div className="versions-empty"><History size={22} /><p className="dim">Pick a version to preview it.</p></div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function diffText(a: Project, b: Project): string {
  const ca = a.clips?.length ?? 0, cb = b.clips.length;
  const da = projectDuration(normalizeProject(a)), db = projectDuration(b);
  const parts: string[] = [];
  if (ca !== cb) parts.push(`${Math.abs(cb - ca)} ${cb > ca ? 'fewer' : 'more'} clip${Math.abs(cb - ca) > 1 ? 's' : ''}`);
  if (Math.abs(da - db) > 0.05) parts.push(`${fmtTime(Math.abs(db - da))} ${db > da ? 'shorter' : 'longer'}`);
  return parts.length ? parts.join(', ') : 'Same length and clip count';
}

/** The version's timeline, drawn small. */
function Schematic({ project }: { project: Project | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 360, h = cv.clientHeight || 70;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (project) drawSchematic(ctx, project, w, h);
    else { ctx.fillStyle = '#121215'; ctx.fillRect(0, 0, w, h); }
  }, [project]);
  return <canvas ref={ref} className="version-schematic" aria-label="Timeline of this version" />;
}
