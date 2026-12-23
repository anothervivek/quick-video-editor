// Put finished recordings on the timeline at the playhead: the screen on a video
// track, the camera on its own track above it (a round "bubble" in a corner when
// recorded with the screen), a microphone-only take on an audio track. Separate
// clips on separate tracks, so each can be moved, trimmed and styled on its own.

import type { MediaItem } from '../api';
import { editor, labelNext, setProject } from '../editor';
import { Clip, DEFAULT_MASK, Mask, Project, Track, clipDur, collides, insertTrack, newClip, newTrack } from '../project';

export type BubbleCorner = 'br' | 'bl' | 'tr' | 'tl';
export type BubbleShape = 'circle' | 'rounded' | 'square';
export interface BubbleOptions {
  corner: BubbleCorner;
  /** Diameter, % of the canvas height. */
  size: number;
  shape: BubbleShape;
}
export const DEFAULT_BUBBLE: BubbleOptions = { corner: 'br', size: 28, shape: 'circle' };

export interface Recorded { screen?: MediaItem | null; camera?: MediaItem | null; audio?: MediaItem | null }

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Match the canvas to the screen recording while the user hasn't chosen a size. */
function adoptCanvas(p: Project, item: MediaItem): Project {
  if (!p.canvas.auto || p.clips.some((c) => c.kind === 'video' || c.kind === 'image')) return p;
  return { ...p, canvas: { ...p.canvas, w: even(item.width), h: even(item.height), fps: item.fps ? Math.min(60, Math.round(item.fps)) : p.canvas.fps } };
}

/** A track of `type` free over [start, end), preferring the lowest one (the main track); else a new one. */
function freeTrack(p: Project, type: Track['type'], start: number, end: number): { p: Project; track: string } {
  const free = [...p.tracks].reverse().find((t) => t.type === type && !t.locked && !collides(p, t.id, start, end, new Set()));
  if (free) return { p, track: free.id };
  const t = newTrack(type, p);
  return { p: insertTrack(p, t), track: t.id };
}

/** A new media track right above `below`. */
function trackAbove(p: Project, below: string, name: string): { p: Project; track: string } {
  const t: Track = { ...newTrack('media', p), name };
  const i = p.tracks.findIndex((x) => x.id === below);
  const tracks = [...p.tracks];
  tracks.splice(Math.max(0, i), 0, t);
  return { p: { ...p, tracks }, track: t.id };
}

/** Scale, position and mask that turn a camera clip into a bubble in a corner of the canvas. */
export function bubbleLayout(canvas: { w: number; h: number }, cam: { width: number; height: number }, o: BubbleOptions): Pick<Clip, 'x' | 'y' | 'scale' | 'fit' | 'mask'> {
  const sw = Math.max(2, cam.width), sh = Math.max(2, cam.height);
  const base = Math.min(canvas.w / sw, canvas.h / sh); // contain fit
  const d = (Math.min(90, Math.max(8, o.size)) / 100) * canvas.h; // bubble size, canvas px
  const side = Math.min(sw, sh);
  const scale = (d / (side * base)) * 100;
  const boxW = sw * base * (scale / 100), boxH = sh * base * (scale / 100);
  const margin = Math.round(canvas.h * 0.04);
  const cx = o.corner === 'bl' || o.corner === 'tl' ? margin + d / 2 : canvas.w - margin - d / 2;
  const cy = o.corner === 'tl' || o.corner === 'tr' ? margin + d / 2 : canvas.h - margin - d / 2;
  // The mask is in layer units: a d × d square inside the (wider) camera box.
  const mw = d / boxW, mh = d / boxH;
  const mask: Mask = o.shape === 'circle'
    ? { ...DEFAULT_MASK, shape: 'circle', w: mw, h: mh, feather: 1 }
    : { ...DEFAULT_MASK, shape: 'rect', w: mw, h: mh, round: o.shape === 'rounded' ? 0.28 : 0, feather: 0 };
  return { x: cx / canvas.w, y: cy / canvas.h, scale: +scale.toFixed(3), fit: 'contain', mask };
}

/**
 * Add the recordings at `at` (timeline seconds) as one undo step. Returns the new clip ids
 * ({ screen, camera, audio }). With both screen and camera the camera becomes a bubble.
 */
export function placeRecordings(rec: Recorded, at = editor.get().time, bubble: BubbleOptions | null = DEFAULT_BUBBLE): { screen?: string; camera?: string; audio?: string } {
  const ids: { screen?: string; camera?: string; audio?: string } = {};
  const start = Math.max(0, at);
  labelNext(rec.screen ? 'Add screen recording' : rec.camera ? 'Add camera recording' : 'Add microphone recording');
  setProject((p0) => {
    let p = p0;
    const added: Clip[] = [];
    let screenTrack: string | null = null;
    if (rec.screen) {
      p = adoptCanvas(p, rec.screen);
      const c0 = newClip('video', '', start, rec.screen.duration, { media: rec.screen.name });
      const r = freeTrack(p, 'media', start, start + clipDur(c0));
      p = r.p;
      screenTrack = r.track;
      const c = { ...c0, track: r.track };
      added.push(c);
      ids.screen = c.id;
    }
    if (rec.camera) {
      if (!rec.screen) p = adoptCanvas(p, rec.camera);
      const c0 = newClip('video', '', start, rec.camera.duration, { media: rec.camera.name });
      const r = screenTrack ? trackAbove(p, screenTrack, 'Camera') : freeTrack(p, 'media', start, start + clipDur(c0));
      p = r.p;
      let c: Clip = { ...c0, track: r.track };
      if (rec.screen && bubble) c = { ...c, ...bubbleLayout(p.canvas, rec.camera, bubble) };
      added.push(c);
      ids.camera = c.id;
    }
    if (rec.audio) {
      const c0 = newClip('audio', '', start, rec.audio.duration, { media: rec.audio.name });
      const r = freeTrack(p, 'audio', start, start + clipDur(c0));
      p = r.p;
      const c = { ...c0, track: r.track };
      added.push(c);
      ids.audio = c.id;
    }
    return { ...p, clips: [...p.clips, ...added] };
  });
  editor.set({ selection: Object.values(ids).filter(Boolean) as string[] });
  return ids;
}
