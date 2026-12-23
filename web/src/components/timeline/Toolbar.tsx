import { ReactNode, useState } from 'react';
import {
  BetweenHorizontalStart, Copy, Crop, FlipHorizontal2, Flag, Gauge, Link2, Magnet, Maximize2, MousePointerClick, Repeat, RotateCw,
  Scissors, ScissorsLineDashed, Snowflake, Trash2, ZoomIn, ZoomOut, Unlink,
} from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { duplicateClips, splitAtPlayhead, updateClip } from '../../lib/actions';
import { Clip, clipDur } from '../../lib/project';
import {
  SPEED_PRESETS, addMarker, freezeFrame, openCrop, removeClips, rotate90, setSpeed, splitAll, timedSource, toggleMirror, toggleReverse,
} from '../../lib/timeline-actions';
import { Switch, fmtTime } from '../Controls';
import { Stabilize } from '../Icons';
import { Anchor, Popover, anchorOf } from './Popover';
import { AudioToolbar } from '../audio/AudioToolbar';
import './Timeline.css';

/** Icon button with a tooltip that names the tool and its shortcut. */
export function Tool({ icon, label, keys, onClick, disabled, on, wide, children }: {
  icon: ReactNode; label: string; keys?: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean; on?: boolean; wide?: boolean; children?: ReactNode;
}) {
  return (
    <button className={'tlx-tool' + (on ? ' on' : '') + (wide ? ' wide' : '')} onClick={onClick} disabled={disabled} aria-label={label}>
      {icon}
      {children}
      <span className="tlx-tip" role="tooltip">{label}{keys && <kbd>{keys}</kbd>}</span>
    </button>
  );
}

const MIN_PPS = 2;
const MAX_PPS = 600;

export function Toolbar({ pps, fitted, onZoom, onFit, hoverScrub, setHoverScrub, duration }: {
  pps: number; fitted: boolean; onZoom: (pps: number) => void; onFit: () => void;
  hoverScrub: boolean; setHoverScrub: (v: boolean) => void; duration: number;
}) {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const snapping = useEditor((s) => s.snapping);
  const ripple = useEditor((s) => s.ripple);
  const linkage = useEditor((s) => s.linkage);
  const [speedAt, setSpeedAt] = useState<Anchor | null>(null);

  const sel = project.clips.filter((c) => selection.includes(c.id));
  const hasSel = sel.length > 0;
  const timed = sel.filter(timedSource);
  const visual = sel.filter((c) => c.kind !== 'audio' && c.kind !== 'effect');
  const one = sel.length === 1 ? sel[0] : undefined;
  const video = one?.kind === 'video' ? one : undefined;
  const hasVideo = project.clips.some((c) => c.kind === 'video');
  const speedLabel = timed.length ? (timed[0].curve && timed[0].curve.length >= 2 ? 'Curve' : `${+(timed[0].speed || 1).toFixed(2)}×`) : null;
  const lnz = Math.log(MAX_PPS) - Math.log(MIN_PPS);

  return (
    <div className="timeline-head tlx-bar">
      <div className="tlx-group-row">
        <div className="tlx-group">
          <Tool icon={<Scissors size={15} />} label="Split at the playhead" keys="⌘B · S" onClick={splitAtPlayhead} disabled={!project.clips.length} />
          <Tool icon={<Trash2 size={15} />} label={ripple ? 'Delete and close the gap' : 'Delete'} keys="⌫" onClick={() => removeClips()} disabled={!hasSel} />
          <Tool icon={<Copy size={15} />} label="Duplicate" keys="⌘D" onClick={() => duplicateClips()} disabled={!hasSel} />
        </div>
        <span className="tl-sep" />
        <div className="tlx-group">
          <Tool icon={<Snowflake size={15} />} label="Freeze frame (3 s still at the playhead)" onClick={freezeFrame} disabled={!hasVideo} />
          <Tool icon={<Repeat size={15} />} label="Reverse" on={timed.length > 0 && timed.every((c) => c.reverse)} onClick={() => toggleReverse()} disabled={!timed.length} />
          <Tool icon={<FlipHorizontal2 size={15} />} label="Mirror" on={visual.length > 0 && visual.every((c) => c.flipH)} onClick={() => toggleMirror()} disabled={!visual.length} />
          <Tool icon={<RotateCw size={15} />} label="Rotate 90°" onClick={() => rotate90()} disabled={!visual.length} />
          <Tool icon={<Crop size={15} />} label="Crop" onClick={() => openCrop(visual[0]?.id)} disabled={visual.length !== 1 || visual[0].kind === 'text'} />
          <Tool icon={<Gauge size={15} />} label="Speed" wide on={!!speedAt} onClick={(e) => setSpeedAt(speedAt ? null : anchorOf(e.currentTarget))} disabled={!timed.length}>
            <span className="tlx-tool-val num">{speedLabel ?? '1×'}</span>
          </Tool>
          {video && (
            <Tool
              icon={<Stabilize width={15} height={15} />}
              label="Stabilize"
              on={video.stabilize !== 'off'}
              onClick={() => { updateClip(video.id, { stabilize: video.stabilize === 'off' ? 'recommended' : 'off' }); editor.set({ rightTab: 'clip' }); }}
            />
          )}
        </div>
        <span className="tl-sep" />
        <div className="tlx-group">
          <Tool icon={<ScissorsLineDashed size={15} />} label="Split all tracks at the playhead" keys="⌘⇧B" onClick={splitAll} disabled={!project.clips.length} />
          <Tool icon={<BetweenHorizontalStart size={15} />} label="Delete and close the gap" keys="⌘⇧D" onClick={() => removeClips(undefined, true)} disabled={!hasSel} />
          <Tool icon={<Flag size={15} />} label="Add a marker" keys="M" onClick={() => addMarker()} />
        </div>
      </div>

      <div className="tlx-group-row">
        <div className="tlx-group">
          <Tool icon={<MousePointerClick size={15} />} label="Hover preview: show the frame under the pointer" on={hoverScrub} onClick={() => setHoverScrub(!hoverScrub)} />
          <Tool icon={<Magnet size={15} />} label="Snapping" keys="N" on={snapping} onClick={() => editor.set({ snapping: !snapping })} />
          <Tool
            icon={<MainMagnet />}
            label={ripple ? 'Main track magnet on: clips stay together' : 'Main track magnet off: gaps are kept'}
            on={ripple}
            onClick={() => editor.set({ ripple: !ripple })}
          />
          <Tool
            icon={linkage ? <Link2 size={15} /> : <Unlink size={15} />}
            label={linkage ? 'Linkage on: overlays move with the main track' : 'Linkage off'}
            on={linkage}
            onClick={() => editor.set({ linkage: !linkage })}
          />
        </div>
        <span className="tl-sep" />
        <AudioToolbar />
        <span className="tl-sep" />
        <PlayTime fps={project.canvas.fps} duration={duration} />
        <span className="tl-sep" />
        <div className="tlx-group">
          <Tool icon={<ZoomOut size={15} />} label="Zoom out" keys="⌘−" onClick={() => onZoom(pps / 1.5)} />
          <input
            type="range"
            className="tl-zoom"
            min={Math.log(MIN_PPS)}
            max={Math.log(MAX_PPS)}
            step={0.01}
            value={Math.log(pps)}
            onChange={(e) => onZoom(Math.exp(Number(e.target.value)))}
            style={{ ['--from' as string]: '0%', ['--to' as string]: `${((Math.log(pps) - Math.log(MIN_PPS)) / lnz) * 100}%` }}
            aria-label="Zoom"
          />
          <Tool icon={<ZoomIn size={15} />} label="Zoom in" keys="⌘+" onClick={() => onZoom(pps * 1.5)} />
          <Tool icon={<Maximize2 size={14} />} label="Zoom to fit" keys="⇧Z" on={fitted} onClick={onFit} />
        </div>
      </div>
      {speedAt && <SpeedPopover anchor={speedAt} clips={timed} onClose={() => setSpeedAt(null)} />}
    </div>
  );
}

/** Magnet over a filmstrip: the main-track magnet. */
function MainMagnet() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 3v6a5 5 0 0 0 10 0V3" /><path d="M7 6h3M14 6h3" /><rect x="3" y="16" width="18" height="5" rx="1" /><path d="M9 16v5M15 16v5" />
    </svg>
  );
}

function PlayTime({ fps, duration }: { fps: number; duration: number }) {
  const time = useEditor((s) => s.time);
  return (
    <span className="timecode">
      {fmtTime(time, fps)} <span className="dim">/ {fmtTime(duration, fps)}</span>
    </span>
  );
}

export function SpeedPopover({ anchor, clips, onClose }: { anchor: Anchor; clips: Clip[]; onClose: () => void }) {
  const live = useEditor((s) => s.project.clips);
  const now = clips.map((c) => live.find((x) => x.id === c.id)).filter((c): c is Clip => !!c);
  const first = now[0];
  const [custom, setCustom] = useState<string | null>(null);
  if (!first) return null;
  const ids = now.map((c) => c.id);
  const curve = !!first.curve && first.curve.length >= 2;
  const cur = first.speed || 1;
  const apply = (v: number) => { if (Number.isFinite(v) && v > 0) setSpeed(v, ids); };
  const commit = () => { if (custom !== null) apply(parseFloat(custom.replace(',', '.').replace(/[x×]/i, ''))); setCustom(null); };
  const dur = now.reduce((m, c) => m + clipDur(c), 0);
  return (
    <Popover anchor={anchor} onClose={onClose} className="tlx-speed">
      <header className="tlx-pop-head">
        <b>Speed</b>
        <span className="dim">{now.length > 1 ? `${now.length} clips · ` : ''}{fmtTime(dur)} long</span>
      </header>
      <div className="tlx-chips">
        {SPEED_PRESETS.map((v) => (
          <button key={v} className={'tlx-chip num' + (!curve && Math.abs(cur - v) < 1e-3 ? ' on' : '')} onClick={() => apply(v)}>{v}×</button>
        ))}
      </div>
      <label className="tlx-field">
        <span>Custom</span>
        <input
          className="tlx-input num"
          value={custom ?? String(+cur.toFixed(3))}
          onFocus={(e) => { setCustom(e.target.value); e.target.select(); }}
          onChange={(e) => setCustom(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setCustom(null); }}
        />
        <span className="dim">× (0.1–100)</span>
      </label>
      <div className="row space tlx-field">
        <span>Keep the voice pitch</span>
        <Switch label="Keep the voice pitch" checked={first.preservePitch} onChange={(v) => ids.forEach((id) => updateClip(id, { preservePitch: v }))} />
      </div>
      {curve && <p className="tlx-note">This clip uses a speed curve. Picking a speed here replaces it.</p>}
      <p className="tlx-note">The clip keeps its start; its length changes. {editor.get().ripple ? 'Later clips move with it.' : 'Later clips move only if they would overlap.'}</p>
    </Popover>
  );
}
