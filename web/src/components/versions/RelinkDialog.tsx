import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, FileSearch, FileVideo, FolderSearch, Link2, Music, Image as ImageIcon, X } from 'lucide-react';
import { toast, useEditor } from '../../lib/editor';
import {
  Candidate, MissingMedia, ScanResult, missingMedia, pickFolder, relinkFromFile, relinkFromPath, relinkMedia, relinkUi, scanMissing,
} from '../../lib/versions';
import { fmtTime } from '../Controls';
import './Versions.css';

const DESKTOP = new URLSearchParams(location.search).has('desktop');
const size = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(1)} MB`);

/** A top-bar chip while clips are offline. */
export function OfflineChip() {
  const offline = useEditor((s) => s.project.offline);
  const n = useMemo(() => new Set((offline ?? []).map((c) => c.media)).size, [offline]);
  if (!offline?.length) return null;
  return (
    <button className="offline-chip" onClick={() => relinkUi.set({ open: true })} title="Some media files are missing. Find them to bring the clips back." data-testid="offline-chip">
      <Link2 size={13} /> {n} missing file{n > 1 ? 's' : ''} · Relink
    </button>
  );
}

/** Relink missing media: list the missing files, suggest matches, let the user pick a file or folder. */
export function RelinkDialog() {
  const project = useEditor((s) => s.project);
  const missing = useMemo(() => missingMedia(project), [project]);
  const [results, setResults] = useState<Record<string, Candidate[]>>({});
  const [choice, setChoice] = useState<Record<string, Candidate | null>>({});
  const [scanning, setScanning] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileFor = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = () => relinkUi.set({ open: false });

  const absorb = (raw: ScanResult[]) => {
    // A file that already plays elsewhere in the edit is rarely the missing one: rank it lower, never pick it by itself.
    const used = new Set(project.clips.map((c) => c.media).filter(Boolean));
    const list = raw.map((x) => ({
      ...x,
      candidates: x.candidates
        .map((c) => (c.media && used.has(c.media) ? { ...c, score: c.score * 0.5, why: `${c.why}, already in this edit`, used: true } : c))
        .sort((a, b) => b.score - a.score),
    }));
    setResults((r) => {
      const next = { ...r };
      for (const x of list) {
        const merged = [...x.candidates, ...(next[x.name] ?? [])];
        const seen = new Set<string>();
        next[x.name] = merged.filter((c) => { const k = c.path ?? c.media ?? c.file; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => b.score - a.score).slice(0, 8);
      }
      return next;
    });
    setChoice((ch) => {
      const next = { ...ch };
      for (const x of list) if (!next[x.name] && x.candidates[0] && x.candidates[0].score >= 0.5 && !(x.candidates[0] as { used?: boolean }).used) next[x.name] = x.candidates[0];
      return next;
    });
  };
  const scan = async (f?: string) => {
    setScanning(true);
    try { absorb(await scanMissing(f, missing)); } catch (e) { toast((e as Error).message); } finally { setScanning(false); }
  };
  useEffect(() => { if (missing.length) scan(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => { if (!missing.length && !busy) { const t = setTimeout(close, 900); return () => clearTimeout(t); } }, [missing.length, busy]);

  const searchFolder = async () => {
    try {
      const f = await pickFolder();
      if (!f) return;
      setFolder(f);
      await scan(f);
    } catch (e) { toast((e as Error).message); }
  };

  const apply = async () => {
    setBusy(true);
    try {
      const lib: Record<string, string> = {};
      for (const m of missing) {
        const c = choice[m.name];
        if (!c) continue;
        if (c.media) lib[m.name] = c.media;
        else if (c.path) await relinkFromPath(m.name, c.path);
      }
      if (Object.keys(lib).length) relinkMedia(lib);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  const onFile = async (f: File | undefined) => {
    const target = fileFor.current;
    fileFor.current = null;
    if (!f || !target) return;
    setBusy(true);
    try { await relinkFromFile(target, f); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };

  const chosen = missing.filter((m) => choice[m.name]).length;
  const clips = missing.reduce((a, m) => a + m.clips, 0);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal relink-modal" data-testid="relink-dialog">
        <header>
          <h2><Link2 size={15} /> Relink missing media</h2>
          <button className="icon-btn" onClick={close} title="Close (Esc)"><X size={16} /></button>
        </header>
        {!missing.length ? (
          <div className="versions-empty"><Check size={22} /><p>Every clip has its media. All set.</p></div>
        ) : (
          <>
            <p className="hint">
              {missing.length} file{missing.length > 1 ? 's' : ''} this project uses {missing.length > 1 ? 'are' : 'is'} missing, so {clips} clip{clips > 1 ? 's are' : ' is'} offline.
              Pick the right file for each: matches are found by name and length.
            </p>
            <div className="relink-tools">
              {DESKTOP && <button className="btn sm" onClick={searchFolder} disabled={scanning}><FolderSearch size={13} /> Search a folder…</button>}
              <button className="btn ghost sm" onClick={() => scan(folder ?? undefined)} disabled={scanning}><FileSearch size={13} /> {scanning ? 'Searching…' : folder ? 'Search again' : 'Search the media library'}</button>
              {folder && <span className="dim small relink-folder" title={folder}>in {folder}</span>}
            </div>
            <div className="relink-list">
              {missing.map((m) => (
                <MissingRow key={m.name} m={m} candidates={results[m.name] ?? []} chosen={choice[m.name] ?? null}
                  onChoose={(c) => setChoice((ch) => ({ ...ch, [m.name]: c }))}
                  onPickFile={() => { fileFor.current = m.name; input.current?.click(); }} />
              ))}
            </div>
            <div className="row end">
              <button className="btn ghost" onClick={close}>Later</button>
              <button className="btn primary" onClick={apply} disabled={busy || !chosen} data-testid="relink-apply">{busy ? 'Relinking…' : chosen ? `Relink ${chosen} file${chosen === 1 ? '' : 's'}` : 'Pick a file to relink'}</button>
            </div>
          </>
        )}
        <input ref={input} type="file" hidden accept="video/*,image/*,audio/*,.mov,.mkv" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </div>
  );
}

function MissingRow({ m, candidates, chosen, onChoose, onPickFile }: { m: MissingMedia; candidates: Candidate[]; chosen: Candidate | null; onChoose: (c: Candidate | null) => void; onPickFile: () => void }) {
  const icon = m.kind === 'audio' ? <Music size={15} /> : m.kind === 'image' ? <ImageIcon size={15} /> : <FileVideo size={15} />;
  const key = (c: Candidate) => c.path ?? c.media ?? c.file;
  return (
    <div className="relink-row">
      <div className="relink-missing">
        <span className="relink-ico">{icon}</span>
        <div>
          <b title={m.name}>{m.name}</b>
          <span className="dim small">{m.clips} clip{m.clips > 1 ? 's' : ''}{m.minDur ? ` · needs ${fmtTime(m.minDur)}` : ''}</span>
        </div>
      </div>
      <div className="relink-pick">
        {candidates.length ? (
          <select className="select" value={chosen ? key(chosen) : ''} onChange={(e) => onChoose(candidates.find((c) => key(c) === e.target.value) ?? null)}>
            <option value="">Don't relink yet</option>
            {candidates.map((c) => (
              <option key={key(c)} value={key(c)}>{c.file} · {c.why}{c.duration ? ` · ${fmtTime(c.duration)}` : ''} · {size(c.size)}{c.path ? '' : ' · in library'}</option>
            ))}
          </select>
        ) : <span className="dim small relink-none">No match found yet</span>}
        <button className="btn ghost sm" onClick={onPickFile} title="Pick the file yourself">Choose file…</button>
      </div>
    </div>
  );
}
