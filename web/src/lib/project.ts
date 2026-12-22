// The edit: a canvas plus tracks of clips. Tracks are ordered top to bottom,
// and the first track is the top layer. Times are in seconds on the timeline;
// positions are normalized to the canvas (0..1, center of the layer).
// Everything here is pure so the timeline, preview and exporter agree.

export type TrackType = 'media' | 'text' | 'audio';
export type ClipKind = 'video' | 'image' | 'text' | 'audio';

export interface TextStyle {
  content: string;
  font: string;
  size: number; // px on a 1080p canvas (scales with the canvas' short side)
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  color: string;
  stroke: number; // outline width, px on a 1080p canvas
  strokeColor: string;
  background: boolean;
  bgColor: string;
  bgOpacity: number; // 0..100
  shadow: boolean;
  spacing: number; // letter spacing, % of font size
}

/** Stabilization strength. Stronger levels are steadier but zoom in more. */
export type StabLevel = 'off' | 'minimal' | 'recommended' | 'max';

export const STAB_LEVELS: { value: Exclude<StabLevel, 'off'>; label: string; hint: string }[] = [
  { value: 'minimal', label: 'Minimal crop', hint: 'Light smoothing, keeps most of the frame' },
  { value: 'recommended', label: 'Recommended', hint: 'Balanced smoothing and crop' },
  { value: 'max', label: 'Most stable', hint: 'Strongest smoothing, crops the most' },
];

export interface Clip {
  id: string;
  track: string;
  kind: ClipKind;
  media?: string; // file name in media/
  start: number; // position on the timeline
  in: number; // source in point (0 for text/images)
  out: number; // source out point; duration = out - in
  x: number; // layer center, 0..1 of the canvas
  y: number;
  scale: number; // %
  rotation: number; // degrees clockwise
  opacity: number; // 0..100
  fit: 'contain' | 'cover';
  flipH: boolean;
  flipV: boolean;
  graded: boolean; // apply the look to this layer
  volume: number; // %
  fadeIn: number; // s, picture and sound
  fadeOut: number;
  stabilize: StabLevel; // videos only
  text?: TextStyle;
}

export interface Track {
  id: string;
  type: TrackType;
  name: string;
  hidden: boolean;
  muted: boolean;
}

export interface Canvas {
  w: number;
  h: number;
  fps: number;
  background: string;
  auto: boolean; // follow the first clip until the user picks a size
}

export interface Project {
  canvas: Canvas;
  tracks: Track[];
  clips: Clip[];
}

export const DEFAULT_CANVAS: Canvas = { w: 1920, h: 1080, fps: 30, background: '#000000', auto: true };
export const EMPTY_PROJECT: Project = { canvas: DEFAULT_CANVAS, tracks: [], clips: [] };

export const DEFAULT_TEXT: TextStyle = {
  content: 'Your text',
  font: '-apple-system, "SF Pro Display", "Helvetica Neue", sans-serif',
  size: 72,
  bold: true,
  italic: false,
  align: 'center',
  color: '#ffffff',
  stroke: 0,
  strokeColor: '#000000',
  background: false,
  bgColor: '#000000',
  bgOpacity: 60,
  shadow: true,
  spacing: 0,
};

export const ASPECT_PRESETS = [
  { value: '16:9', label: '16:9', hint: 'YouTube' },
  { value: '9:16', label: '9:16', hint: 'Reels · TikTok' },
  { value: '1:1', label: '1:1', hint: 'Square' },
  { value: '4:5', label: '4:5', hint: 'Feed' },
  { value: '4:3', label: '4:3', hint: 'Classic' },
  { value: '21:9', label: '21:9', hint: 'Cinema' },
];

let counter = 0;
export const uid = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const clipDur = (c: Clip) => c.out - c.in;
export const clipEnd = (c: Clip) => c.start + c.out - c.in;
export const isVisual = (c: Clip) => c.kind !== 'audio';
export const hasSource = (c: Clip) => c.kind === 'video' || c.kind === 'audio';

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function trackFor(kind: ClipKind): TrackType {
  return kind === 'text' ? 'text' : kind === 'audio' ? 'audio' : 'media';
}

export function trackAccepts(t: Track, kind: ClipKind) {
  return t.type === trackFor(kind);
}

export function clipsOn(p: Project, trackId: string): Clip[] {
  return p.clips.filter((c) => c.track === trackId).sort((a, b) => a.start - b.start);
}

const EPS = 1e-4;

/** Does [start, end) collide with another clip on the track? */
export function collides(p: Project, trackId: string, start: number, end: number, ignore: Set<string>) {
  return p.clips.some((c) => c.track === trackId && !ignore.has(c.id) && start < clipEnd(c) - EPS && end > c.start + EPS);
}

/** Nearest start time to `want` where a clip of `dur` fits on the track, or null. */
export function freeStart(p: Project, trackId: string, want: number, dur: number, ignore: Set<string>): number | null {
  const others = clipsOn(p, trackId).filter((c) => !ignore.has(c.id));
  const candidates = [Math.max(0, want), ...others.flatMap((c) => [clipEnd(c), c.start - dur])].filter((t) => t >= -EPS);
  let best: number | null = null;
  for (const t0 of candidates) {
    const t = Math.max(0, t0);
    if (collides(p, trackId, t, t + dur, ignore)) continue;
    if (best === null || Math.abs(t - want) < Math.abs(best - want)) best = t;
  }
  return best;
}

/** Visual clips showing at time t, bottom layer first. */
export function visibleAt(p: Project, t: number): Clip[] {
  const out: Clip[] = [];
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i];
    if (track.type === 'audio' || track.hidden) continue;
    for (const c of p.clips) if (c.track === track.id && t >= c.start && t < clipEnd(c)) out.push(c);
  }
  return out;
}

/** Fade multiplier (0..1) for a clip at timeline time t. */
export function fadeAt(c: Clip, t: number): number {
  const local = t - c.start;
  const dur = clipDur(c);
  let f = 1;
  if (c.fadeIn > 0) f *= Math.min(1, Math.max(0, local / c.fadeIn));
  if (c.fadeOut > 0) f *= Math.min(1, Math.max(0, (dur - local) / c.fadeOut));
  return f;
}

export interface Box { cx: number; cy: number; w: number; h: number; rot: number } // canvas px

/**
 * Where a layer lands on the canvas. Media is fitted (contain/cover) first,
 * then scaled; text arrives at its natural size in canvas px (fit = none).
 */
export function layerBox(c: Clip, canvas: Canvas, srcW: number, srcH: number): Box {
  let base = 1;
  if (c.kind === 'video' || c.kind === 'image') {
    const sx = canvas.w / Math.max(1, srcW), sy = canvas.h / Math.max(1, srcH);
    base = c.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  }
  const k = base * (c.scale / 100);
  return { cx: c.x * canvas.w, cy: c.y * canvas.h, w: srcW * k, h: srcH * k, rot: c.rotation };
}

/** Is canvas point (px, py) inside a rotated box? */
export function hitBox(b: Box, px: number, py: number) {
  const a = (-b.rot * Math.PI) / 180;
  const dx = px - b.cx, dy = py - b.cy;
  const x = dx * Math.cos(a) - dy * Math.sin(a);
  const y = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(x) <= b.w / 2 && Math.abs(y) <= b.h / 2;
}

export function canvasFor(aspect: string, short: number): { w: number; h: number } {
  const [a, b] = aspect.split(':').map(Number);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return a >= b ? { w: even((short * a) / b), h: even(short) } : { w: even(short), h: even((short * b) / a) };
}

export function aspectOf(c: Canvas): string | null {
  const r = c.w / c.h;
  return ASPECT_PRESETS.find((p) => { const [a, b] = p.value.split(':').map(Number); return Math.abs(a / b - r) < 0.01; })?.value ?? null;
}

export function newTrack(type: TrackType, p: Project): Track {
  const base = type === 'media' ? 'Video' : type === 'text' ? 'Text' : 'Audio';
  const n = p.tracks.filter((t) => t.type === type).length + 1;
  return { id: uid('t'), type, name: `${base} ${n}`, hidden: false, muted: false };
}

/** Insert a new track where that kind of track belongs: text on top, audio at the bottom, video above other video. */
export function insertTrack(p: Project, track: Track): Project {
  const tracks = [...p.tracks];
  if (track.type === 'text') tracks.unshift(track);
  else if (track.type === 'audio') tracks.push(track);
  else {
    const firstMedia = tracks.findIndex((t) => t.type === 'media');
    const firstAudio = tracks.findIndex((t) => t.type === 'audio');
    const at = firstMedia >= 0 ? firstMedia : firstAudio >= 0 ? firstAudio : tracks.length;
    tracks.splice(at, 0, track);
  }
  return { ...p, tracks };
}

export function newClip(kind: ClipKind, track: string, start: number, dur: number, extra: Partial<Clip> = {}): Clip {
  return {
    id: uid('c'), track, kind, start, in: 0, out: dur,
    x: 0.5, y: 0.5, scale: 100, rotation: 0, opacity: 100, fit: 'contain', flipH: false, flipV: false,
    graded: kind !== 'text', volume: 100, fadeIn: 0, fadeOut: 0, stabilize: 'off',
    ...extra,
  };
}

/** Fill in anything missing from a saved project. */
export function normalizeProject(raw: Partial<Project> | undefined): Project {
  const canvas = { ...DEFAULT_CANVAS, ...raw?.canvas };
  const tracks: Track[] = (raw?.tracks ?? []).map((t) => ({ ...t, hidden: !!t.hidden, muted: !!t.muted }));
  const ids = new Set(tracks.map((t) => t.id));
  const clips = (raw?.clips ?? [])
    .filter((c) => ids.has(c.track))
    .map((c) => {
      const base = newClip(c.kind, c.track, c.start, c.out - c.in);
      return { ...base, ...c, text: c.kind === 'text' ? { ...DEFAULT_TEXT, ...c.text } : undefined };
    });
  return { canvas, tracks, clips };
}
