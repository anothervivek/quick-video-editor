import { useEffect, useRef, useState } from 'react';
import { editor, useEditor } from '../../lib/editor';
import { Clip, clipDur } from '../../lib/project';
import { sourceTimeAt } from '../../lib/anim';
import { audioOf } from '../../lib/audio/fx';
import { clipGainAt, normGain } from '../../lib/audio/mix';
import './Timeline.css';
import '../audio/audio.css';

interface Peaks { rate: number; peaks: number[] }
const cache = new Map<string, Promise<Peaks>>();

function peaksOf(media: string): Promise<Peaks> {
  let p = cache.get(media);
  if (!p) {
    p = fetch(`/api/media/${encodeURIComponent(media)}/peaks?rate=200`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('No waveform'))));
    p.catch(() => cache.delete(media));
    cache.set(media, p);
  }
  return p;
}

const TILE = 1024; // css px per canvas

const colors = new Map<string, string>();
/** The waveform's color from the stylesheet, looked up once per kind (reading styles between drawing canvases is slow). */
function colorOf(el: Element, kind: string): string {
  let c = colors.get(kind);
  if (!c) { c = getComputedStyle(el).color; colors.set(kind, c); }
  return c;
}

/**
 * The clip's sound as a waveform, drawn under each pixel from the source time
 * it plays (speed, reverse and curves aware) and scaled by what you'll hear:
 * volume and its keyframes, gain, loudness leveling and ducking. Red marks
 * peaks that would clip. Drawn in tiles, only those between `from` and `to`
 * (px in the clip), at the zoom `drawPps`; while zooming that one lags and the
 * drawing is stretched.
 */
export function Waveform({ clip, pps, drawPps, from, to, height, band }: { clip: Clip; pps: number; drawPps: number; from: number; to: number; height: number; band?: number }) {
  const [data, setData] = useState<Peaks | null>(null);
  const [tick, setTick] = useState(0);
  const ducked = audioOf(clip).duck?.on;
  // Ducking depends on the dialogue clips around it.
  const around = useEditor((s) => (ducked ? s.project.clips : null));
  useEffect(() => {
    if (!clip.media) return;
    let live = true;
    peaksOf(clip.media).then((d) => live && setData(d)).catch(() => {});
    return () => { live = false; };
  }, [clip.media]);
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    window.addEventListener('qve:audio-analysis', on);
    return () => window.removeEventListener('qve:audio-analysis', on);
  }, []);
  if (!data || !data.peaks.length) return null;
  const k = pps / drawPps;
  const width = Math.max(1, clipDur(clip) * drawPps);
  const muted = audioOf(clip).mute;
  const tiles = [];
  for (let i = Math.max(0, Math.floor(from / k / TILE)), n = Math.min(width, to / k); i * TILE < n; i++) {
    tiles.push(<Tile key={i} i={i} clip={clip} data={data} pps={drawPps} width={width} height={height} kind={(muted ? 'muted' : band ? 'band' : clip.kind)} redraw={tick} around={around} />);
  }
  return (
    <div className={'ax-wave' + (band ? ' band' : '') + (muted ? ' muted' : '')} style={band ? { height: band } : undefined}>
      <div className="tlx-wave" style={k === 1 ? undefined : { transform: `scaleX(${k})` }}>{tiles}</div>
    </div>
  );
}

function Tile({ i, clip, data, pps, width, height: H, kind, redraw, around }: { i: number; clip: Clip; data: Peaks; pps: number; width: number; height: number; kind: string; redraw: number; around: Clip[] | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const x0 = i * TILE;
  const w = Math.max(1, Math.min(TILE, width - x0));
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const color = colorOf(c, kind);
    const W = Math.ceil(w * dpr), HH = Math.ceil(H * dpr);
    if (c.width !== W || c.height !== HH) { c.width = W; c.height = HH; }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, H);
    const p = editor.get().project;
    const mute = audioOf(clip).mute;
    const norm = normGain(clip).db;
    const dur = clipDur(clip);
    const pk = data.peaks, rate = data.rate;
    const at = (src: number) => {
      const f = src * rate - 0.5;
      const i0 = Math.max(0, Math.min(pk.length - 1, Math.floor(f)));
      const i1 = Math.min(pk.length - 1, i0 + 1);
      const k = Math.max(0, Math.min(1, f - i0));
      return pk[i0] * (1 - k) + pk[i1] * k;
    };
    const vals = new Float32Array(Math.ceil(w) + 1);
    let a = sourceTimeAt(clip, x0 / pps);
    for (let x = 0; x <= Math.ceil(w); x++) {
      const local = Math.min(dur, (x0 + x + 1) / pps);
      const b = sourceTimeAt(clip, local);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      let m = 0;
      if ((hi - lo) * rate < 1.5) m = at((lo + hi) / 2);
      else for (let j = Math.floor(lo * rate); j <= Math.ceil(hi * rate) && j < pk.length; j++) m = Math.max(m, pk[j] ?? 0);
      const g = mute ? 0 : clipGainAt(p, clip, Math.min(dur, (x0 + x + 0.5) / pps), norm);
      vals[x] = m * g;
      a = b;
    }
    // Mirrored shape around the middle; levels are shown slightly compressed so quiet parts stay visible.
    const mid = H / 2;
    const amp = (v: number) => Math.max(0.5, Math.pow(Math.min(1, v), 0.7) * (mid - 1));
    ctx.beginPath();
    ctx.moveTo(0, mid);
    for (let x = 0; x <= w; x++) ctx.lineTo(x, mid - amp(vals[x]));
    for (let x = Math.ceil(w); x >= 0; x--) ctx.lineTo(x, mid + amp(vals[x]));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#ff453a';
    for (let x = 0; x <= w; x++) if (vals[x] > 1) { ctx.fillRect(x, 0, 1, 2.5); ctx.fillRect(x, H - 2.5, 1, 2.5); }
    // Everything that changes how it looks; a clip that only moves keeps its drawing.
  }, [data, pps, w, x0, H, kind, redraw, around, clip.in, clip.out, clip.speed, clip.curve, clip.reverse, clip.freeze, clip.volume, clip.kf, clip.audio, clip.fadeIn, clip.fadeOut]);
  return <canvas ref={ref} className="ax-wave-tile" style={{ left: x0, width: w }} />;
}
