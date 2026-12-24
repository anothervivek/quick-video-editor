import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, Clapperboard, Film, Grid2x2, Mic, Waves } from 'lucide-react';
import { PanelHead } from '../library/PanelHead';
import { editor, toast, useEditor } from '../../lib/editor';
import { useStore } from '../../lib/store';
import { api } from '../../lib/api';
import { seek } from '../../lib/actions';
import { proxyUrlFor } from '../../lib/proxy';
import { registerActions } from '../../lib/keymap';
import { Clip, MulticamGroup, clipDur } from '../../lib/project';
import {
  angleLabel, angles, createMulticam, groupTimeAt, liveMulticams, multicamCuts, multicamStore, renameAngle, segmentAt, setMulticamAudio, setPieceAngle,
  switchAngle, syncByAudio, syncable,
} from '../../lib/multicam/multicam';
import { WideToggle } from '../transcript/WideToggle';
import './MulticamPanel.css';
import { keys } from '../../lib/platform';

// Keys 1-9 cut to a camera wherever the playhead is over a multicam (the panel need not be open).
registerActions(Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`camera${n + 1}`, () => {
  const s = editor.get();
  const at = groupTimeAt(s.project, s.time);
  if (!at) return false;
  const cams = angles(at.group);
  if (n >= cams.length) return false;
  const err = switchAngle(cams[n], { cut: s.playing });
  if (err) toast(err);
  return true;
}])));

const fmtOffset = (s: number) => (Number.isFinite(s) ? `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(2)} s` : '—');
const confLabel = (c: number) => (c >= 0.7 ? 'high' : c >= 0.4 ? 'medium' : 'low');

export function MulticamPanel() {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const media = useEditor((s) => s.media);
  const lastSync = useStore(multicamStore, (s) => s.lastSync);
  const busy = useStore(multicamStore, (s) => s.busy);
  const groups = useMemo(() => liveMulticams(project), [project]);
  const [groupId, setGroupId] = useState<string | null>(null);
  const group = groups.find((g) => g.id === groupId) ?? groups[groups.length - 1];

  const picked = useMemo(() => project.clips.filter((c) => selection.includes(c.id) && (c.kind === 'video' || c.kind === 'audio') && c.media && !c.mc), [project, selection]);
  const check = useMemo(() => syncable(project, picked.map((c) => c.id)), [project, picked, media]);
  const withSound = picked.filter((c) => c.kind === 'audio' || media.find((m) => m.name === c.media)?.hasAudio);
  const [audioFrom, setAudioFrom] = useState<string>('');
  const audioPick = withSound.find((c) => c.id === audioFrom) ?? withSound.find((c) => c.kind === 'audio') ?? withSound[0];
  const videos = picked.filter((c) => c.kind === 'video');

  const doSync = async () => {
    try {
      const r = await syncByAudio(picked.map((c) => c.id));
      const weak = r.filter((x) => !x.ref && x.confidence < 0.4);
      toast(weak.length ? `Synced, but ${weak.length} clip${weak.length === 1 ? ' is' : 's are'} uncertain: check ${weak.map((w) => w.media).join(', ')}` : `Synced ${r.length} clips by their sound`);
    } catch (err) { toast((err as Error).message); }
  };
  const doCreate = () => {
    try {
      const id = createMulticam(picked.map((c) => c.id), audioPick?.id);
      setGroupId(id);
      toast('Multicam ready: play and press 1–' + Math.min(9, videos.length) + ' to cut between cameras');
    } catch (err) { toast((err as Error).message); }
  };

  return (
    <>
      <PanelHead title="Multicam"><WideToggle /></PanelHead>
      <div className="panel-body mc-panel">
        {group && <Monitor group={group} groups={groups} onGroup={setGroupId} />}

        <div className="mc-card">
          <div className="mc-title"><Waves size={15} /> <b>Sync by audio</b></div>
          <p className="hint">Select the clips of one moment (camera angles and a separate mic recording) and line them up by their sound.</p>
          <ClipList clips={picked} sync={lastSync} />
          {check.problem && picked.length > 0 && <p className="hint inline">{check.problem}</p>}
          <button className="btn primary full" disabled={!!check.problem || busy} onClick={doSync}>
            {busy ? <><span className="mc-spin" /> Listening…</> : <><AudioLines size={14} /> Sync {picked.length > 1 ? `${picked.length} clips` : 'clips'} by audio</>}
          </button>
        </div>

        <div className="mc-card">
          <div className="mc-title"><Grid2x2 size={15} /> <b>Create multicam</b></div>
          <p className="hint">Turn synced cameras into one multicam clip. Then play and switch angles live; each switch becomes a cut.</p>
          {withSound.length > 0 && (
            <label className="field">
              <span>Sound from</span>
              <select className="select" value={audioPick?.id ?? ''} onChange={(e) => setAudioFrom(e.target.value)}>
                {withSound.map((c) => <option key={c.id} value={c.id}>{c.kind === 'audio' ? '🎙 ' : '🎥 '}{c.media}</option>)}
              </select>
            </label>
          )}
          <button className="btn full" disabled={videos.length < 2} onClick={doCreate}><Clapperboard size={14} /> Create multicam{videos.length >= 2 ? ` (${videos.length} cameras)` : ''}</button>
          {videos.length < 2 && <p className="hint inline">Select at least two synced camera clips.</p>}
        </div>
      </div>
    </>
  );
}

function ClipList({ clips, sync }: { clips: Clip[]; sync: { clip: string; offset: number; confidence: number; ref: boolean }[] | null }) {
  if (!clips.length) return <div className="mc-empty">No clips selected. {keys('⌘-click')} clips on the timeline to pick them.</div>;
  return (
    <ul className="mc-list">
      {clips.map((c) => {
        const r = sync?.find((x) => x.clip === c.id);
        return (
          <li key={c.id}>
            {c.kind === 'audio' ? <Mic size={13} /> : <Film size={13} />}
            <span className="mc-name" title={c.media}>{c.media}</span>
            {r && (r.ref ? <span className="mc-badge ref">reference</span> : (
              <>
                <span className="mc-off">{fmtOffset(r.offset)}</span>
                <span className={'mc-badge ' + confLabel(r.confidence)} title={`Match confidence ${Math.round(r.confidence * 100)}%`}>{confLabel(r.confidence)}</span>
              </>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The angle grid: every camera playing in step with the playhead; click (or 1–9) to switch. */
function Monitor({ group, groups, onGroup }: { group: MulticamGroup; groups: MulticamGroup[]; onGroup: (id: string) => void }) {
  const project = useEditor((s) => s.project);
  const playing = useEditor((s) => s.playing);
  const cams = angles(group);
  const vids = useRef<(HTMLVideoElement | null)[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [active, setActive] = useState<number | null>(null);
  const [onGroupHere, setHere] = useState(false);
  const cuts = useMemo(() => multicamCuts(project, group.id), [project, group.id]);
  const [editing, setEditing] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    for (const i of cams) {
      const m = group.sources[i].media;
      if (urls[m]) continue;
      const proxy = proxyUrlFor(m);
      if (proxy) setUrls((u) => ({ ...u, [m]: proxy }));
      else api.prepare(m).then(({ url }) => { if (live) setUrls((u) => ({ ...u, [m]: url })); }).catch(() => {});
    }
    return () => { live = false; };
  }, [group.id, cams.join(',')]);

  // Keep every angle on the group's clock at the playhead: while playing, and after each change or finished seek when paused.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const s = editor.get();
      raf = s.playing ? requestAnimationFrame(tick) : 0;
      const at = groupTimeAt(s.project, s.time);
      const here = !!at && at.group.id === group.id;
      setHere(here);
      setActive(here ? at!.piece.mc!.source : null);
      cams.forEach((src, k) => {
        const v = vids.current[k];
        if (!v || !here || v.readyState < 1) { if (v && !v.paused) v.pause(); return; }
        const target = at!.g - group.sources[src].zero + 0.01; // a third of a frame in, so seeks land inside the frame
        const inRange = target >= 0 && target <= (v.duration || Infinity);
        v.style.opacity = inRange ? '1' : '0.15';
        if (!inRange) { if (!v.paused) v.pause(); return; }
        if (s.playing) {
          if (v.paused) { v.currentTime = target; v.play().catch(() => {}); }
          else if (Math.abs(v.currentTime - target) > 0.12) v.currentTime = target;
        } else {
          if (!v.paused) v.pause();
          if (!v.seeking && Math.abs(v.currentTime - target) > 0.03) v.currentTime = target;
        }
      });
    };
    const wake = () => { raf ||= requestAnimationFrame(tick); };
    wake();
    const unsub = editor.subscribe(wake);
    const els = vids.current.filter((v): v is HTMLVideoElement => !!v);
    for (const v of els) for (const e of ['loadedmetadata', 'seeked']) v.addEventListener(e, wake);
    return () => {
      unsub();
      cancelAnimationFrame(raf);
      for (const v of els) { for (const e of ['loadedmetadata', 'seeked']) v.removeEventListener(e, wake); v.pause(); }
    };
  }, [group.id, cams.join(','), urls]);

  const pick = (src: number) => {
    const s = editor.get();
    // Paused with one multicam part selected: that part changes angle.
    const sel = s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0] && c.mc?.group === group.id && c.kind === 'video') : undefined;
    if (!s.playing && sel) { const err = setPieceAngle(sel.id, src); if (err) toast(err); return; }
    if (!groupTimeAt(s.project, s.time)) {
      // Jump onto the multicam first.
      const first = cuts[0];
      if (first) seek(first.start + 0.001);
      return;
    }
    const err = switchAngle(src, { cut: s.playing });
    if (err) toast(err);
  };

  const piece = active !== null ? segmentAt(project, editor.get().time) : undefined;
  const cols = cams.length <= 1 ? 1 : cams.length <= 4 ? 2 : 3;

  return (
    <div className="mc-monitor">
      <div className="mc-monitor-head">
        {groups.length > 1 ? (
          <select className="select" value={group.id} onChange={(e) => onGroup(e.target.value)}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
        ) : <b>{group.name}</b>}
        <span className={'mc-live' + (playing && onGroupHere ? ' on' : '')}>{playing && onGroupHere ? 'LIVE · cuts as you switch' : `${cuts.length} part${cuts.length === 1 ? '' : 's'}`}</span>
      </div>
      <div className="mc-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {cams.map((src, k) => {
          const s = group.sources[src];
          return (
            <button key={src} className={'mc-tile' + (active === src ? ' on' : '') + (playing && active === src ? ' live' : '')} onClick={() => pick(src)} title={`${s.label} (${k + 1})`}>
              <video ref={(el) => { vids.current[k] = el; }} src={urls[s.media]} muted playsInline preload="auto" />
              <span className="mc-key">{k + 1}</span>
              {editing === src ? (
                <input className="mc-label-edit" autoFocus defaultValue={s.label} onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { renameAngle(group.id, src, (e.target as HTMLInputElement).value); setEditing(null); } if (e.key === 'Escape') setEditing(null); }}
                  onBlur={(e) => { renameAngle(group.id, src, e.target.value); setEditing(null); }} />
              ) : (
                <span className="mc-label" onDoubleClick={(e) => { e.stopPropagation(); setEditing(src); }}>{s.label}</span>
              )}
              {active === src && <span className="mc-check"><Check size={11} /></span>}
            </button>
          );
        })}
      </div>
      {!onGroupHere && <p className="hint inline mc-off-hint">Move the playhead over the multicam clip to see the angles.</p>}
      <div className="mc-row">
        <label className="mc-sound">
          <AudioLines size={13} />
          <select className="select" value={group.audio} onChange={(e) => { const err = setMulticamAudio(group.id, Number(e.target.value)); if (err) toast(err); }}>
            {group.audio < 0 && <option value={-1}>No sound</option>}
            {group.sources.map((s, i) => (s.kind === 'audio' || i === group.audio || project.clips.some((c) => c.mc?.group === group.id && c.kind === 'audio')) && <option key={i} value={i}>{s.label}</option>)}
          </select>
        </label>
        {piece && <span className="mc-piece">This part: <b>{angleLabel(group, piece.mc!.source)}</b> · {clipDur(piece).toFixed(1)} s</span>}
      </div>
      <p className="hint inline">Play and press <kbd>1</kbd>–<kbd>{Math.min(9, cams.length)}</kbd> (or click an angle) to cut live. Paused, a click changes the angle of the selected part (or the part under the playhead).</p>
    </div>
  );
}
