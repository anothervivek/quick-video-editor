import { Fragment, ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  AudioWaveform, BetweenHorizontalStart, Command, Copy, Crop, FlipHorizontal2, Flag, Gauge, Group, History, Layers, Link2, Link2Off, Magnet,
  Maximize2, MoreHorizontal, MousePointer2, MousePointerClick, Repeat, RotateCw, Scissors, ScissorsLineDashed, SlidersVertical, Snowflake,
  Trash2, Unlink, ZoomIn, ZoomOut,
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
import { MasterLevel } from '../audio/MasterLevel';
import { useMenu } from '../focus';
import { useSettings } from '../../lib/settings';
import { toggleMixer, toggleTall, useAudioView } from '../../lib/audio/actions';
import { TOOLS, EditTool, setTool, useTool } from '../../lib/trim-tools';
import { shortcutLabel } from '../../lib/keymap';
import { groupClips, ungroupClips } from '../../lib/groups';
import { makeCompound } from '../../lib/compound';
import { toggleHistory, togglePalette, useEditingUi } from '../../lib/history';
import '../timeline/editing.css';
import './Timeline.css';

/** Icon button with a tooltip that names the tool and its shortcut. */
export function Tool({ icon, label, keys, onClick, disabled, on, wide, radio, menu, children }: {
  icon: ReactNode; label: string; keys?: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean; on?: boolean; wide?: boolean;
  /** One of a set. */
  radio?: boolean;
  /** Opens a menu; whether it is open. */
  menu?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      className={'tlx-tool' + (on || menu ? ' on' : '') + (wide ? ' wide' : '')} onClick={onClick} disabled={disabled} aria-label={label}
      role={radio ? 'radio' : undefined} aria-checked={radio ? !!on : undefined}
      aria-pressed={radio || menu !== undefined ? undefined : on} aria-expanded={menu}
    >
      {icon}
      {children}
      <span className="tlx-tip" role="tooltip">{label}{keys && <kbd>{keys}</kbd>}</span>
    </button>
  );
}

const MIN_PPS = 2;
const MAX_PPS = 600;

interface Item {
  id: string;
  icon: ReactNode;
  /** The tooltip. What comes before a ":" or "(" is the name in the More menu. */
  label: string;
  keys?: string;
  on?: boolean;
  off?: boolean;
  /** Gets the button that was pressed. */
  run: (el: Element) => void;
  /** Text beside the icon. */
  val?: string;
}

// Widths in Timeline.css, to know what fits before drawing it.
const TOOL_W = 29; // with its gap
const EDIT_W = 27;
const VAL_W = 40; // the speed beside its icon, at its longest
const GROUP_W = 3; // padding
const SLIDER_W = 99;
const METER_W = 67;
const CHAR_W = 7.3; // one digit of the time

/** What leaves the bar first when it is too narrow. The time is also under the preview and the zoom bar is below; the tools go into the More menu. */
const FIRST_OUT = [
  'time', 'slider', 'meter', 'compound', 'ungroup', 'group', 'tall', 'splitAll', 'palette', 'rotate', 'hover', 'linkage', 'rippleDelete',
  'freeze', 'mirror', 'history', 'reverse', 'stabilize', 'marker', 'ripple', 'crop', 'mixer', 'duplicate', 'speed',
];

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
  const tool = useTool();
  const historyOpen = useEditingUi((st) => st.history);
  const mixer = useAudioView((s) => s.mixer);
  const tall = useAudioView((s) => s.tall);
  useSettings((s) => s.keymap); // the tooltips show the current keys

  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1400);
  useLayoutEffect(() => {
    const measure = () => setWidth(bar.current!.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar.current!);
    return () => ro.disconnect();
  }, []);

  const sel = project.clips.filter((c) => selection.includes(c.id));
  const hasSel = sel.length > 0;
  const timed = sel.filter(timedSource);
  const visual = sel.filter((c) => c.kind !== 'audio' && c.kind !== 'effect');
  const one = sel.length === 1 ? sel[0] : undefined;
  const video = one?.kind === 'video' ? one : undefined;
  const hasVideo = project.clips.some((c) => c.kind === 'video');
  const speedLabel = timed.length ? (timed[0].curve && timed[0].curve.length >= 2 ? 'Curve' : `${+(timed[0].speed || 1).toFixed(2)}×`) : null;
  const lnz = Math.log(MAX_PPS) - Math.log(MIN_PPS);

  const left: Item[][] = [
    [
      { id: 'split', icon: <Scissors size={15} />, label: 'Split at the playhead', keys: shortcutLabel('split'), run: splitAtPlayhead, off: !project.clips.length },
      { id: 'delete', icon: <Trash2 size={15} />, label: ripple ? 'Delete and close the gap' : 'Delete', keys: shortcutLabel('delete'), run: () => removeClips(), off: !hasSel },
      { id: 'duplicate', icon: <Copy size={15} />, label: 'Duplicate', keys: shortcutLabel('duplicate'), run: () => duplicateClips(), off: !hasSel },
    ],
    [
      { id: 'freeze', icon: <Snowflake size={15} />, label: 'Freeze frame (3 s still at the playhead)', run: freezeFrame, off: !hasVideo },
      { id: 'reverse', icon: <Repeat size={15} />, label: 'Reverse', on: timed.length > 0 && timed.every((c) => c.reverse), run: () => toggleReverse(), off: !timed.length },
      { id: 'mirror', icon: <FlipHorizontal2 size={15} />, label: 'Mirror', on: visual.length > 0 && visual.every((c) => c.flipH), run: () => toggleMirror(), off: !visual.length },
      { id: 'rotate', icon: <RotateCw size={15} />, label: 'Rotate 90°', run: () => rotate90(), off: !visual.length },
      { id: 'crop', icon: <Crop size={15} />, label: 'Crop', run: () => openCrop(visual[0]?.id), off: visual.length !== 1 || visual[0].kind === 'text' },
      { id: 'speed', icon: <Gauge size={15} />, label: 'Speed', val: speedLabel ?? '1×', on: !!speedAt, run: (el) => setSpeedAt(speedAt ? null : anchorOf(el)), off: !timed.length },
      ...(video ? [{
        id: 'stabilize', icon: <Stabilize width={15} height={15} />, label: 'Stabilize', on: video.stabilize !== 'off',
        run: () => { updateClip(video.id, { stabilize: video.stabilize === 'off' ? 'recommended' : 'off' }); editor.set({ rightTab: 'clip' }); },
      }] : []),
    ],
    [
      { id: 'splitAll', icon: <ScissorsLineDashed size={15} />, label: 'Split all tracks at the playhead', keys: shortcutLabel('splitAll'), run: splitAll, off: !project.clips.length },
      { id: 'rippleDelete', icon: <BetweenHorizontalStart size={15} />, label: 'Delete and close the gap', keys: shortcutLabel('rippleDelete'), run: () => removeClips(undefined, true), off: !hasSel },
      { id: 'marker', icon: <Flag size={15} />, label: 'Add a marker', keys: shortcutLabel('marker'), run: () => addMarker() },
    ],
    [
      { id: 'group', icon: <Group size={15} />, label: 'Group clips', keys: shortcutLabel('group'), run: () => groupClips(), off: sel.length < 2 },
      { id: 'ungroup', icon: <Link2Off size={15} />, label: 'Ungroup', keys: shortcutLabel('ungroup'), run: () => ungroupClips(), off: !sel.some((c) => c.group) },
      { id: 'compound', icon: <Layers size={15} />, label: 'Make compound clip (nest the selection)', keys: shortcutLabel('compound'), run: () => makeCompound(), off: !hasSel },
    ],
  ];
  const right: Item[][] = [
    [
      { id: 'history', icon: <History size={15} />, label: 'History: every step, click to go back', keys: shortcutLabel('history'), on: historyOpen, run: () => toggleHistory() },
      { id: 'palette', icon: <Command size={15} />, label: 'Command palette: search and run anything', keys: shortcutLabel('palette'), run: () => togglePalette(true) },
    ],
    [
      { id: 'hover', icon: <MousePointerClick size={15} />, label: 'Hover preview: show the frame under the pointer', on: hoverScrub, run: () => setHoverScrub(!hoverScrub) },
      { id: 'snapping', icon: <Magnet size={15} />, label: 'Snapping', keys: shortcutLabel('snapping'), on: snapping, run: () => editor.set({ snapping: !snapping }) },
      { id: 'ripple', icon: <MainMagnet />, label: ripple ? 'Main track magnet on: clips stay together' : 'Main track magnet off: gaps are kept', on: ripple, run: () => editor.set({ ripple: !ripple }) },
      { id: 'linkage', icon: linkage ? <Link2 size={15} /> : <Unlink size={15} />, label: linkage ? 'Linkage on: overlays move with the main track' : 'Linkage off', on: linkage, run: () => editor.set({ linkage: !linkage }) },
    ],
    [
      { id: 'mixer', icon: <SlidersVertical size={15} />, label: 'Mixer: track levels, pan, solo and meters', on: mixer, run: toggleMixer },
      { id: 'tall', icon: <AudioWaveform size={15} />, label: tall ? 'Smaller waveforms' : 'Bigger waveforms (taller tracks)', on: tall, run: toggleTall },
    ],
  ];

  // Take things off, least needed first, until the rest fits.
  let hidden = new Set<string>();
  const needed = () => {
    const sep = hidden.size ? 7 : 13;
    const groups = [...left, ...right].map((g) => g.filter((t) => !hidden.has(t.id))).filter((g) => g.length);
    let w = 20 + 8 + GROUP_W + TOOLS.length * EDIT_W + GROUP_W + 3 * TOOL_W; // padding, the middle, edit tools, zoom
    for (const g of groups) w += GROUP_W + g.length * TOOL_W + sep;
    if (!video && !hidden.has('stabilize')) w += TOOL_W; // keeps its room, so picking a clip moves nothing into the menu
    if (!hidden.has('speed')) w += VAL_W;
    if (!hidden.has('meter')) w += METER_W;
    if (!hidden.has('slider')) w += SLIDER_W;
    if (!hidden.has('time')) w += (2 * fmtTime(duration, project.canvas.fps).length + 3) * CHAR_W + sep;
    if (hidden.size > 3) w += GROUP_W + TOOL_W + sep; // the More button
    return w;
  };
  for (let n = 1; needed() > width && n <= FIRST_OUT.length; n++) hidden = new Set(FIRST_OUT.slice(0, n));

  const shown = (groups: Item[][]) => groups.map((g) => g.filter((t) => !hidden.has(t.id))).filter((g) => g.length);
  const more = [...left, ...right].map((g) => g.filter((t) => hidden.has(t.id))).filter((g) => g.length);
  const draw = (t: Item) => (
    <Tool key={t.id} icon={t.icon} label={t.label} keys={t.keys} on={t.on} disabled={t.off} wide={!!t.val} onClick={(e) => t.run(e.currentTarget)}>
      {t.val && <span className="tlx-tool-val num">{t.val}</span>}
    </Tool>
  );

  return (
    <div className={'timeline-head tlx-bar' + (hidden.size ? ' tight' : '')} ref={bar}>
      <div className="tlx-group-row">
        {shown(left).map((g, i) => (
          <Fragment key={g[0].id}>
            {i > 0 && <span className="tl-sep" />}
            <div className="tlx-group">{g.map(draw)}</div>
          </Fragment>
        ))}
        {more.length > 0 && <><span className="tl-sep" /><MoreTools groups={more} /></>}
      </div>

      <div className="tlx-group-row">
        <div className="ed-tools" role="radiogroup" aria-label="Edit tool">
          {TOOLS.map((t) => (
            <Tool key={t.id} radio icon={<ToolIcon id={t.id} />} label={`${t.label}: ${t.hint}`} keys={shortcutLabel(t.action)} on={tool === t.id} onClick={() => setTool(t.id)} />
          ))}
        </div>
        <span className="tl-sep" />
        {shown(right).map((g) => (
          <Fragment key={g[g.length - 1].id}>
            <div className="tlx-group">
              {g.map(draw)}
              {g.some((t) => t.id === 'mixer') && !hidden.has('meter') && <MasterLevel />}
            </div>
            <span className="tl-sep" />
          </Fragment>
        ))}
        {!hidden.has('time') && <><PlayTime fps={project.canvas.fps} duration={duration} /><span className="tl-sep" /></>}
        <div className="tlx-group">
          <Tool icon={<ZoomOut size={15} />} label="Zoom out" keys={shortcutLabel('zoomOut')} onClick={() => onZoom(pps / 1.5)} />
          {!hidden.has('slider') && (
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
          )}
          <Tool icon={<ZoomIn size={15} />} label="Zoom in" keys={shortcutLabel('zoomIn')} onClick={() => onZoom(pps * 1.5)} />
          <Tool icon={<Maximize2 size={14} />} label="Zoom to fit" keys={shortcutLabel('zoomFit')} on={fitted} onClick={onFit} />
        </div>
      </div>
      {speedAt && <SpeedPopover anchor={speedAt} clips={timed} onClose={() => setSpeedAt(null)} />}
    </div>
  );
}

/** The tools that don't fit, by name. */
function MoreTools({ groups }: { groups: Item[][] }) {
  const [open, setOpen] = useState(false);
  const ref = useMenu(open, () => setOpen(false));
  return (
    <div className="tlx-group ratio-menu more-menu" ref={ref}>
      <Tool icon={<MoreHorizontal size={15} />} label="More tools" menu={open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="menu">
          {groups.map((g, i) => (
            <Fragment key={g[0].id}>
              {i > 0 && <div className="menu-sep" />}
              {g.map((t) => (
                <button key={t.id} className={'file-item' + (t.on ? ' on' : '')} disabled={t.off} aria-pressed={t.on} onClick={() => { t.run(ref.current!); setOpen(false); }}>
                  {t.icon}<span>{t.label.split(/[:(]/)[0].trim()}{t.val && ` ${t.val}`}</span>{t.keys ? <kbd>{t.keys}</kbd> : <i />}
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** Icons for the edit tools (ours). */
export function ToolIcon({ id }: { id: EditTool }) {
  const p = { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (id === 'select') return <MousePointer2 size={15} />;
  if (id === 'ripple') return <svg {...p}><path d="M8 4v16h3" /><path d="M13 12h8M18 9l3 3-3 3" /><path d="M3 8v8" opacity=".5" /></svg>;
  if (id === 'roll') return <svg {...p}><path d="M9 4v16M15 4v16" /><path d="M2 12h4M4.5 10 6 12l-1.5 2M22 12h-4M19.5 10 18 12l1.5 2" /></svg>;
  if (id === 'slip') return <svg {...p}><path d="M3 5v14M21 5v14" /><path d="M7 12h10M9.5 9.5 7 12l2.5 2.5M14.5 9.5 17 12l-2.5 2.5" /></svg>;
  return <svg {...p}><rect x="8" y="6" width="8" height="12" rx="1.5" /><path d="M1.5 12h4M3.5 10l-2 2 2 2M22.5 12h-4M20.5 10l2 2-2 2" /></svg>;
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
