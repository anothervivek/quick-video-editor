import { memo, useEffect, useRef, useState } from 'react';
import { Activity, Diamond, Repeat, Snowflake, Sparkles, Type } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { seek } from '../../lib/actions';
import { api, MediaItem } from '../../lib/api';
import { Clip, clipDur } from '../../lib/project';
import { keyframeTimes, sourceTimeAt } from '../../lib/anim';
import { loadSticker, stickerById, stickerCanvas } from '../../lib/stickers';
import { effectName } from '../../lib/timeline-actions';
import { stabOf } from '../../lib/stabilize';
import { fmtTime } from '../Controls';
import { Stabilize } from '../Icons';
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
}

export function clipLabel(c: Clip): string {
  if (c.kind === 'text') return c.text?.content.split('\n')[0] || 'Text';
  if (c.kind === 'sticker') { const d = stickerById(c.sticker ?? ''); return d && !d.emoji ? d.name : 'Sticker'; }
  if (c.kind === 'effect') return effectName(c);
  return c.media ?? '';
}

const fmtSpeed = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 100) / 100).toString() + '×';

export const ClipBlock = memo(function ClipBlock({ clip, pps, selected, focus, item, height, h }: Props) {
  const stab = useEditor((s) => s.stab);
  const rev = useEditor((s) => (clip.reverse && clip.media ? s.rev[clip.media] : undefined));
  const st = stabOf(clip, stab);
  const dur = clipDur(clip);
  const w = Math.max(2, dur * pps);
  const label = clipLabel(clip);
  const inner = height - 4;
  const narrow = w < 44;
  const kfs = focus ? keyframeTimes(clip).filter((t) => t >= -1e-3 && t <= dur + 1e-3) : [];
  const timed = (clip.kind === 'video' || clip.kind === 'audio') && !clip.freeze;
  const speedBadge = timed && (clip.curve && clip.curve.length >= 2 ? 'curve' : Math.abs((clip.speed || 1) - 1) > 1e-3 ? fmtSpeed(clip.speed) : null);
  const tip = [label, fmtTime(dur), speedBadge === 'curve' ? 'speed curve' : speedBadge, clip.reverse && 'reversed', clip.freeze && 'freeze frame'].filter(Boolean).join(' · ');

  return (
    <div
      className={`tl-clip ${clip.kind}` + (selected ? ' on' : '') + (item?.error ? ' bad' : '') + (clip.freeze ? ' freeze' : '') + (narrow ? ' narrow' : '')}
      style={{ left: clip.start * pps, width: w }}
      onPointerDown={(e) => h.current.move(e, clip)}
      onDoubleClick={(e) => { e.stopPropagation(); h.current.open(clip); }}
      onContextMenu={(e) => h.current.menu(e, clip)}
      title={tip}
    >
      {clip.kind === 'video' && item && <Filmstrip clip={clip} item={item} pps={pps} width={w} h={inner} />}
      {clip.kind === 'image' && item && <div className="tl-image" style={{ backgroundImage: `url(${api.thumbUrl(item.name)})` }} />}
      {clip.kind === 'audio' && item && <Waveform clip={clip} pps={pps} width={w} />}
      {clip.kind === 'sticker' && clip.sticker && <StickerStrip id={clip.sticker} width={w} h={inner} />}
      {clip.fadeIn > 0 && <i className="tl-fade in" style={{ width: Math.min(w, clip.fadeIn * pps) }} />}
      {clip.fadeOut > 0 && <i className="tl-fade out" style={{ width: Math.min(w, clip.fadeOut * pps) }} />}
      <span className="tl-label">
        {clip.kind === 'text' && <Type size={11} strokeWidth={2} />}
        {clip.kind === 'effect' && <Sparkles size={11} strokeWidth={2} />}
        {label}
      </span>
      {!narrow && (speedBadge || clip.reverse || clip.freeze || st) && (
        <span className="tlx-badges">
          {clip.freeze && <span className="tlx-badge" title="Freeze frame"><Snowflake size={10} strokeWidth={2.2} /></span>}
          {speedBadge === 'curve' && <span className="tlx-badge" title="Speed curve"><Activity size={10} strokeWidth={2.2} /></span>}
          {speedBadge && speedBadge !== 'curve' && <span className="tlx-badge num" title="Speed">{speedBadge}</span>}
          {clip.reverse && (
            <span className={'tlx-badge' + (rev?.state === 'error' ? ' bad' : '')} title={rev?.state === 'running' ? 'Preparing the reversed copy…' : 'Reversed'}>
              <Repeat size={10} strokeWidth={2.2} />
              {rev?.state === 'running' && <span className="num">{Math.round(rev.progress * 100)}%</span>}
            </span>
          )}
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
          onClick={(e) => { e.stopPropagation(); seek(clip.start + t + 1e-4); }}
        ><Diamond size={9} strokeWidth={2.4} /></button>
      ))}
      {focus && clip.kind !== 'effect' && w > 40 && (
        <>
          <span className="tlx-fadeh in" style={{ left: Math.min(w - 10, clip.fadeIn * pps) }} title="Drag to fade in" onPointerDown={(e) => h.current.fade(e, clip, 'in')} />
          <span className="tlx-fadeh out" style={{ right: Math.min(w - 10, clip.fadeOut * pps) }} title="Drag to fade out" onPointerDown={(e) => h.current.fade(e, clip, 'out')} />
        </>
      )}
      <div className="tl-trim l" onPointerDown={(e) => h.current.trim(e, clip, 'l')} />
      <div className="tl-trim r" onPointerDown={(e) => h.current.trim(e, clip, 'r')} />
    </div>
  );
});

/** Filmstrip tiles at the clip's aspect ratio, each showing the source frame under it (speed, reverse and freeze aware). */
function Filmstrip({ clip, item, pps, width, h }: { clip: Clip; item: MediaItem; pps: number; width: number; h: number }) {
  const tileW = Math.max(24, h * ((item.width || 16) / (item.height || 9)));
  const count = Math.min(300, Math.ceil(width / tileW));
  const url = api.filmstripUrl(item.name);
  const tiles = [];
  for (let i = 0; i < count; i++) {
    const src = sourceTimeAt(clip, ((i + 0.5) * tileW) / pps);
    const frame = Math.min(STRIP_FRAMES - 1, Math.max(0, Math.floor((src / Math.max(item.duration, 0.01)) * STRIP_FRAMES)));
    tiles.push(
      <i key={i} style={{ left: i * tileW, width: tileW, backgroundImage: `url(${url})`, backgroundSize: `${STRIP_FRAMES * tileW}px 100%`, backgroundPosition: `${-frame * tileW}px 0` }} />,
    );
  }
  return <div className="tl-strip">{tiles}</div>;
}

const peaksCache = new Map<string, Promise<{ rate: number; peaks: number[] }>>();

/** Waveform of the source under each pixel (speed and reverse aware). */
function Waveform({ clip, pps, width }: { clip: Clip; pps: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<{ rate: number; peaks: number[] } | null>(null);
  useEffect(() => {
    if (!clip.media) return;
    let p = peaksCache.get(clip.media);
    if (!p) { p = api.waveform(clip.media); peaksCache.set(clip.media, p); }
    let live = true;
    p.then((d) => live && setData(d)).catch(() => {});
    return () => { live = false; };
  }, [clip.media]);
  useEffect(() => {
    const c = ref.current;
    if (!c || !data) return;
    const W = Math.min(4096, Math.ceil(width));
    const H = 40;
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const secPerPx = clipDur(clip) / W;
    let a = sourceTimeAt(clip, 0);
    for (let x = 0; x < W; x++) {
      const b = sourceTimeAt(clip, (x + 1) * secPerPx);
      const lo = Math.max(0, Math.floor(Math.min(a, b) * data.rate)), hi = Math.floor(Math.max(a, b) * data.rate);
      let m = 0;
      for (let i = lo; i <= hi && i < data.peaks.length; i++) m = Math.max(m, data.peaks[i] ?? 0);
      const bh = Math.max(1, m * H * clip.volume / 100);
      ctx.fillRect(x, (H - Math.min(H, bh)) / 2, 1, Math.min(H, bh));
      a = b;
    }
  }, [data, width, clip.in, clip.out, clip.volume, clip.speed, clip.curve, clip.reverse, pps]);
  return <canvas ref={ref} className="tl-wave" />;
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
function StickerStrip({ id, width, h }: { id: string; width: number; h: number }) {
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
  const n = Math.min(60, Math.max(1, Math.floor((width - 8) / step) || 1));
  return (
    <div className="tlx-stk">
      {Array.from({ length: n }, (_, i) => <img key={i} src={url} alt="" style={{ left: 8 + i * step, width: size, height: size }} />)}
    </div>
  );
}
