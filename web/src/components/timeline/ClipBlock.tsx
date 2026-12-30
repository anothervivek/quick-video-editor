import { memo, useEffect, useState } from 'react';
import { Activity, Aperture, AudioLines, Box, Diamond, EyeOff, Layers, Link2, Repeat, Snowflake, Sparkles, Type, VolumeX, History } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { seek } from '../../lib/actions';
import { api, MediaItem } from '../../lib/api';
import { Clip, Sequence, clipDur, clipEnd, atSpeed, remapped, soundless } from '../../lib/project';
import { ALT_KEY } from '../../lib/keymap';
import { colorById } from '../../lib/track-tools';
import { keyframeTimes, sourceTimeAt } from '../../lib/anim';
import { loadSticker, stickerById, stickerCanvas } from '../../lib/stickers';
import { effectName } from '../../lib/timeline-actions';
import { effectNames } from '../../lib/shader-defs';
import { stabOf } from '../../lib/stabilize';
import { SmoothBadge } from '../inspector/SmoothSlowMo';
import { fmtTime } from '../Controls';
import { Stabilize } from '../Icons';
import { useClipBeats } from '../../lib/audio/beatgrid';
import { Waveform } from './Waveform';
import { ModelThumb } from '../ModelThumb';
import { VolumeLine } from './VolumeLine';
import { useAudioView } from '../../lib/audio/actions';
import { audioOf, fxDef } from '../../lib/audio/fx';
import './Timeline.css';

const STRIP_FRAMES = 30; // matches server/media.js

/** Gesture handlers owned by the timeline (a ref, so clip blocks can stay memoized). */
export interface ClipHandlers {
  move: (e: React.PointerEvent, c: Clip) => void;
  trim: (e: React.PointerEvent, c: Clip, side: 'l' | 'r') => void;
  fade: (e: React.PointerEvent, c: Clip, side: 'in' | 'out') => void;
  menu: (e: React.MouseEvent, c: Clip) => void;
  open: (c: Clip) => void;
}

interface Props {
  clip: Clip;
  pps: number;
  selected: boolean;
  /** The only selected clip: shows keyframes and fade handles. */
  focus: boolean;
  item?: MediaItem;
  height: number;
  h: React.MutableRefObject<ClipHandlers>;
  /** On a locked track: shown, but not editable. */
  locked?: boolean;
  /** Kind 'compound': its nested timeline (name and the mini view inside the block). */
  seq?: Sequence;
  /** The part in view, in px from the clip's start; 0..Infinity when all of it is. Only that is drawn. */
  from: number;
  to: number;
  /** Zoom that waveforms are drawn at (follows `pps` when zooming stops). */
  drawPps: number;
}

/** Below this width a clip is just its color: nothing inside could be seen or grabbed. */
const BARE_W = 10;

export function clipLabel(c: Clip): string {
  if (c.kind === 'text') return c.text?.content.split('\n')[0] || 'Text';
  if (c.kind === 'sticker') { const d = stickerById(c.sticker ?? ''); return d && !d.emoji ? d.name : 'Sticker'; }
  if (c.kind === 'effect' || c.kind === 'shader') return effectName(c);
  if (c.kind === 'compound') return 'Compound clip';
  return c.media ?? '';
}

const fmtSpeed = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 100) / 100).toString() + '×';

export const ClipBlock = memo(function ClipBlock({ clip, pps, selected, focus, item, height, h, locked, seq, from, to, drawPps }: Props) {
  const stab = useEditor((s) => s.stab);
  const tall = useAudioView((s) => s.tall);
  const rev = useEditor((s) => (clip.reverse && clip.media ? s.rev[clip.media] : undefined));
  const st = stabOf(clip, stab);
  const dur = clipDur(clip);
  const w = Math.max(2, dur * pps);
  to = Math.min(to, w);
  const shaderName = useEditor((s) => s.project.shaders?.[clip.effect?.id ?? '']?.name); // follows a rename
  const label = shaderName ?? (clip.kind === 'compound' ? seq?.name ?? 'Compound clip' : clipLabel(clip));
  const color = colorById(clip.color);
  const inner = height - 4;
  const narrow = w < 44;
  const kfs = focus ? keyframeTimes(clip).filter((t) => t >= -1e-3 && t <= dur + 1e-3 && t * pps >= from && t * pps <= to) : [];
  const remap = remapped(clip);
  const speedBadge = atSpeed(clip) && (clip.curve && clip.curve.length >= 2 ? 'curve' : Math.abs((clip.speed || 1) - 1) > 1e-3 ? fmtSpeed(clip.speed) : null);
  const tip = [label, fmtTime(dur), speedBadge === 'curve' ? 'speed curve' : speedBadge, clip.reverse && 'reversed', clip.freeze && 'freeze frame', remap && 'time remap',
    clip.disabled && 'disabled', clip.group && `grouped (${ALT_KEY}-click to pick one part)`, clip.kind === 'compound' && 'double-click to open', locked && 'track locked'].filter(Boolean).join(' · ');

  return (
    <div
      className={`tl-clip ${clip.kind}` + (selected ? ' on' : '') + (item?.error ? ' bad' : '') + (clip.freeze ? ' freeze' : '') + (narrow ? ' narrow' : '')
        + (clip.disabled ? ' disabled' : '') + (locked ? ' locked' : '') + (color ? ' labeled' : '') + (clip.group ? ' grouped' : '')}
      style={{ left: clip.start * pps, width: w, ...(color ? { ['--label' as string]: color.hex } : {}) }}
      onPointerDown={(e) => h.current.move(e, clip)}
      onDoubleClick={(e) => { e.stopPropagation(); h.current.open(clip); }}
      onContextMenu={(e) => h.current.menu(e, clip)}
      title={tip}
      data-clip={clip.id}
    >
      {w >= BARE_W && <>
      {clip.kind === 'video' && item && <Filmstrip clip={clip} item={item} pps={pps} from={from} to={to} h={inner} />}
      {clip.kind === 'image' && item && <div className="tl-image" style={{ backgroundImage: `url(${api.thumbUrl(item.name)})` }} />}
      {clip.kind === 'model' && item && !item.error && w > 60 && <ModelThumb name={item.name} className="tl-model" />}
      {clip.kind === 'audio' && item && <Waveform clip={clip} pps={pps} drawPps={drawPps} from={from} to={to} height={Math.max(8, inner - 18)} />}
      {clip.kind === 'audio' && item && <BeatTicks clip={clip} pps={pps} from={from} to={to} duration={item.duration} />}
      {clip.kind === 'video' && item?.hasAudio && !soundless(clip) && <Waveform clip={clip} pps={pps} drawPps={drawPps} from={from} to={to} height={tall ? 30 : 15} band={tall ? 30 : 15} />}
      {clip.kind === 'sticker' && clip.sticker && <StickerStrip id={clip.sticker} width={w} from={from} to={to} h={inner} />}
      {clip.kind === 'compound' && seq && <NestView clip={clip} seq={seq} pps={pps} from={from} to={to} h={inner} />}
      {color && <i className="tlx-label-bar" />}
      {clip.fadeIn > 0 && <i className="tl-fade in" style={{ width: Math.min(w, clip.fadeIn * pps) }} />}
      {clip.fadeOut > 0 && <i className="tl-fade out" style={{ width: Math.min(w, clip.fadeOut * pps) }} />}
      <span className="tl-label">
        {clip.kind === 'text' && <Type size={11} strokeWidth={2} />}
        {clip.kind === 'model' && <Box size={11} strokeWidth={2} />}
        {clip.kind === 'effect' && <Sparkles size={11} strokeWidth={2} />}
        {clip.kind === 'shader' && <Aperture size={11} strokeWidth={2} />}
        {clip.kind === 'compound' && <Layers size={11} strokeWidth={2} />}
        {clip.group && <Link2 size={10} strokeWidth={2.2} className="tlx-group-ico" />}
        {clip.disabled && <EyeOff size={11} strokeWidth={2} />}
        {label}
      </span>
      {!narrow && (speedBadge || remap || clip.reverse || clip.freeze || st || (clip.smooth && clip.smooth !== 'off') || audioOf(clip).mute || audioOf(clip).fx.length > 0 || clip.effects.length > 0) && (
        <span className="tlx-badges">
          {clip.effects.length > 0 && clip.kind !== 'effect' && (
            <span className="tlx-badge tlx-fx-badge" title={'Effects: ' + effectNames(editor.get().project, clip).join(', ')}>
              <Sparkles size={10} strokeWidth={2.2} />{clip.effects.length > 1 && <span className="num">{clip.effects.length}</span>}
            </span>
          )}
          {audioOf(clip).mute && <span className="tlx-badge" title="Clip muted"><VolumeX size={10} strokeWidth={2.2} /></span>}
          {audioOf(clip).fx.some((e) => e.on) && <span className="tlx-badge ax-fx-badge" title={'Audio effects: ' + audioOf(clip).fx.filter((e) => e.on).map((e) => fxDef(e.id)?.name ?? e.id).join(', ')}><AudioLines size={10} strokeWidth={2.2} /></span>}
          {clip.freeze && <span className="tlx-badge" title="Freeze frame"><Snowflake size={10} strokeWidth={2.2} /></span>}
          {remap && <span className="tlx-badge" title="Time remap"><History size={10} strokeWidth={2.2} /></span>}
          {speedBadge === 'curve' && <span className="tlx-badge" title="Speed curve"><Activity size={10} strokeWidth={2.2} /></span>}
          {speedBadge && speedBadge !== 'curve' && <span className="tlx-badge num" title="Speed">{speedBadge}</span>}
          {clip.reverse && (
            <span className={'tlx-badge' + (rev?.state === 'error' ? ' bad' : '')} title={rev?.state === 'running' ? 'Preparing the reversed copy…' : 'Reversed'}>
              <Repeat size={10} strokeWidth={2.2} />
              {rev?.state === 'running' && <span className="num">{Math.round(rev.progress * 100)}%</span>}
            </span>
          )}
          <SmoothBadge clip={clip} />
          {st && (
            <span className={'tlx-badge' + (st.state === 'error' ? ' bad' : '')} title={st.state === 'done' ? 'Stabilized' : st.state === 'error' ? 'Stabilization failed' : 'Stabilizing…'}>
              <Stabilize width={10} height={10} />
              {st.state === 'running' && <span className="num">{Math.round(st.progress * 100)}%</span>}
            </span>
          )}
        </span>
      )}
      {kfs.map((t) => (
        <button
          key={t}
          className="tlx-kf"
          style={{ left: t * pps }}
          title={`Keyframe at ${fmtTime(clip.start + t)} · click to go there`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); seek(clip.start + t); }}
        ><Diamond size={9} strokeWidth={2.4} /></button>
      ))}
      {focus && !locked && w > 50 && inner >= 28 && (clip.kind === 'audio' || (clip.kind === 'video' && item?.hasAudio && !soundless(clip))) && !audioOf(clip).mute && (
        <VolumeLine clip={clip} pps={pps} height={inner} from={from} to={to} onMove={(e) => h.current.move(e, clip)} />
      )}
      {focus && clip.kind !== 'effect' && w > 40 && (
        <>
          <span className="tlx-fadeh in" style={{ left: Math.min(w - 10, clip.fadeIn * pps) }} title="Drag to fade in" onPointerDown={(e) => h.current.fade(e, clip, 'in')} />
          <span className="tlx-fadeh out" style={{ right: Math.min(w - 10, clip.fadeOut * pps) }} title="Drag to fade out" onPointerDown={(e) => h.current.fade(e, clip, 'out')} />
        </>
      )}
      {!locked && <div className="tl-trim l" onPointerDown={(e) => h.current.trim(e, clip, 'l')} />}
      {!locked && <div className="tl-trim r" onPointerDown={(e) => h.current.trim(e, clip, 'r')} />}
      </>}
    </div>
  );
});

const NEST_COLORS: Record<string, string> = { video: '#3d7ea6', image: '#3f8f6b', text: '#c9a227', audio: '#2f9e6e', sticker: '#b0559a', effect: '#7d55c7', compound: '#5a6a8a', shader: '#7d55c7', model: '#4a86a8' };

/** A compound clip's content in miniature: one thin row per nested track. */
function NestView({ clip, seq, pps, from, to, h }: { clip: Clip; seq: Sequence; pps: number; from: number; to: number; h: number }) {
  const rows = seq.tracks.length || 1;
  const top = 16, avail = Math.max(6, h - top - 3);
  const rh = Math.max(2, Math.min(9, avail / rows - 1));
  return (
    <div className="tlx-nest">
      {seq.clips.map((n) => {
        const a = Math.max(n.start, clip.in), b = Math.min(clipEnd(n), clip.out);
        if (b <= a || (b - clip.in) * pps < from || (a - clip.in) * pps > to) return null;
        const row = Math.max(0, seq.tracks.findIndex((t) => t.id === n.track));
        return <i key={n.id} style={{ left: (a - clip.in) * pps, width: Math.max(1, (b - a) * pps - 1), top: top + row * (rh + 1), height: rh, background: NEST_COLORS[n.kind] ?? '#666', opacity: n.disabled ? 0.35 : 0.9 }} />;
      })}
    </div>
  );
}

/** Filmstrip tiles at the clip's aspect ratio, each showing the source frame under it (speed, reverse and freeze aware). */
function Filmstrip({ clip, item, pps, from, to, h }: { clip: Clip; item: MediaItem; pps: number; from: number; to: number; h: number }) {
  const tileW = Math.max(24, h * ((item.width || 16) / (item.height || 9)));
  const url = api.filmstripUrl(item.name);
  const tiles = [];
  for (let i = Math.floor(from / tileW); i * tileW < to; i++) {
    const src = sourceTimeAt(clip, ((i + 0.5) * tileW) / pps);
    const frame = Math.min(STRIP_FRAMES - 1, Math.max(0, Math.floor((src / Math.max(item.duration, 0.01)) * STRIP_FRAMES)));
    tiles.push(<i key={i} style={{ left: i * tileW, backgroundPosition: `${-frame * tileW}px 0` }} />);
  }
  return <div className="tl-strip tlx-strip" style={{ ['--tile' as string]: `${tileW}px`, ['--strip' as string]: `url("${url}")`, ['--strip-w' as string]: `${STRIP_FRAMES * tileW}px` }}>{tiles}</div>;
}

const stickerThumbs = new Map<string, string>();

function stickerThumb(id: string): string | null {
  const hit = stickerThumbs.get(id);
  if (hit) return hit;
  const cv = stickerCanvas(id);
  if (!cv) return null;
  const small = document.createElement('canvas');
  small.width = small.height = 64;
  // Keep the art's shape (template shapes are not square).
  const k = 64 / Math.max(cv.width, cv.height);
  small.getContext('2d')!.drawImage(cv, (64 - cv.width * k) / 2, (64 - cv.height * k) / 2, cv.width * k, cv.height * k);
  const url = small.toDataURL('image/png');
  stickerThumbs.set(id, url);
  return url;
}

/** The sticker art repeated along the clip, like a filmstrip. */
function StickerStrip({ id, width, from, to, h }: { id: string; width: number; from: number; to: number; h: number }) {
  const [url, setUrl] = useState(() => stickerThumb(id));
  useEffect(() => {
    if (url) return;
    let live = true;
    loadSticker(id).then(() => { if (live) setUrl(stickerThumb(id)); });
    return () => { live = false; };
  }, [id, url]);
  if (!url) return null;
  const size = Math.max(16, h - 18);
  const step = size * 2.4;
  const n = Math.max(1, Math.floor((width - 8) / step) || 1);
  const shown: number[] = [];
  for (let i = Math.max(0, Math.floor((from - 8 - size) / step)); i < n && i * step < to; i++) shown.push(i);
  return (
    <div className="tlx-stk">
      {shown.map((i) => <img key={i} src={url} alt="" style={{ left: 8 + i * step, width: size, height: size }} />)}
    </div>
  );
}

/** The music's beat as ticks (taller on every 4th beat). Thins out when zoomed far out. */
function BeatTicks({ clip, pps, from, to, duration }: { clip: Clip; pps: number; from: number; to: number; duration: number }) {
  const { times, bpm } = useClipBeats(clip, duration);
  if (!times.length) return null;
  const gap = (60 / Math.max(1, bpm)) * pps; // px between beats
  const step = gap >= 5 ? 1 : gap * 4 >= 5 ? 4 : 0;
  if (!step) return null;
  return (
    <div className="tl-beats" title={`${Math.round(bpm)} BPM`}>
      {times.map((t, i) => (i % step || (t - clip.start) * pps < from || (t - clip.start) * pps > to ? null : <i key={i} className={i % 4 === 0 ? 'bar' : undefined} style={{ left: (t - clip.start) * pps }} />))}
    </div>
  );
}
