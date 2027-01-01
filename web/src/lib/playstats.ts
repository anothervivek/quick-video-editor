// How smoothly the preview plays: frames that were never shown, freezes, videos that play at once and what each clip
// and effect costs the graphics card. Shown over the player (viewer/PlayStats.tsx), offered to assistants
// (measure_playback) and used to lower the preview's size while a heavy part plays.

import { editor } from './editor';
import { clipName } from './history';
import { Clip, Project } from './project';
import { GpuMeter } from './gpu-meter';
import { effectDef, generatorDef, transitionDef } from './shader-defs';
import { createStore, useStore } from './store';

export interface Heavy { name: string; ms: number }
export interface PlayReport {
  from: number; to: number; // timeline s
  frames: number; // the project's frames in that time
  lost: number; // of them never shown
  slowest: { at: number; fps: number }; // the second with the fewest frames
  freezes: { at: number; ms: number }[]; // the same picture for longer than FREEZE_MS
  videos: { most: number; waiting: number }; // playing at once; share of the time one of them was still seeking or loading
  heavy: Heavy[]; // ms of graphics time per frame it shows in, the most first
  size: string; // of the picture that was drawn, px
}

const FREEZE_MS = 50;

export const playStats = createStore<{ on: boolean; live: PlayReport | null; lowered: number }>({ on: false, live: null, lowered: 1 });
export const usePlayStats = <U>(sel: (s: { on: boolean; live: PlayReport | null; lowered: number }) => U) => useStore(playStats, sel);

// ---------------------------------------------------------------- lower while it is slow

const SLOW_MS = 300, LOWEST = 0.25;
/** The size the preview is drawn at, as a part of the one asked for: halved when frames took too long for a while. */
export class Lowering {
  k = 1;
  private gaps: number[] = [];
  private skip = 2; // the first frames after play, and after a new size, are always slow
  constructor(private changed: (k: number) => void) {}
  /** A frame came `ms` after the last one; `fps` of the project. True when the size changed. */
  frame(ms: number, fps: number) {
    if (this.skip > 0) { this.skip--; return; }
    this.gaps.push(ms);
    let sum = 0, from = this.gaps.length;
    while (from > 0 && (sum < SLOW_MS || this.gaps.length - from < 5)) sum += this.gaps[--from];
    if (sum < SLOW_MS || this.gaps.length - from < 5) return;
    this.gaps.splice(0, from);
    // One long wait (a video that starts, a shader that is compiled) is no reason: size doesn't help there.
    const most = Math.max(...this.gaps);
    if ((sum - most) / (this.gaps.length - 1) > Math.max(1000 / fps, 1000 / 60) * 1.08 && this.k > LOWEST) this.set(this.k / 2);
  }
  reset() { this.set(1); }
  private set(k: number) {
    this.gaps = [];
    this.skip = 2;
    if (k === this.k) return;
    this.k = k;
    this.changed(k);
  }
}

// ---------------------------------------------------------------- numbers

interface Row { at: number; now: number; frame: number; ms: number; videos: number; waiting: boolean }
let rows: Row[] = [], size = '';
let recording = false; // measure() waits for the numbers

export const measuring = () => recording || playStats.get().on;

let meter: GpuMeter | null = null, meterOf: WebGL2RenderingContext | null = null;
let weighed = 0, asked = 0; // when a frame was last measured; frames a tool wants measured
/** The meter, when the frame that is drawn now should be measured: one a second under the overlay, or on demand. */
export function weighs(gl: WebGL2RenderingContext, playing: boolean): GpuMeter | null {
  const now = performance.now();
  if (asked > 0) asked--;
  else if (!playing || recording || !playStats.get().on || now - weighed < 1000) return null;
  if (meterOf !== gl) { meterOf = gl; meter = new GpuMeter(gl); }
  weighed = now;
  return meter;
}
/** Measure the next `n` frames that are drawn. */
export const weighNext = (n: number) => { asked = n; };
export const weighAnew = () => { asked = 0; meter?.clear(); };

export function startRun() { rows = []; weighAnew(); }

/** The engine drew (or had nothing new to draw) at timeline time `at`. */
export function record(at: number, now: number, fps: number, videos: number, waiting: boolean, px: string) {
  const last = rows[rows.length - 1];
  if (last && (at < last.at || now - last.now > 5000)) rows = []; // the playhead was moved, or the window was hidden
  rows.push({ at, now, frame: Math.floor(at * fps + 1e-6), ms: last ? now - last.now : 0, videos, waiting });
  size = px;
  if (!recording && rows.length > 2 && now - rows[0].now > 4000) rows.splice(0, rows.findIndex((r) => now - r.now <= 2000)); // the overlay only shows the last ones
}

export function report(fps: number, since = 0): PlayReport | null {
  const list = since ? rows.filter((r) => r.now >= since) : rows;
  if (list.length < 2) return null;
  const a = list[0], z = list[list.length - 1], one = Math.max(1, Math.round(fps));
  const missed: number[] = [], freezes: PlayReport['freezes'] = [];
  let most = 0, waiting = 0;
  for (let i = 1; i < list.length; i++) {
    const r = list[i], was = list[i - 1];
    for (let f = was.frame + 1; f < r.frame; f++) missed.push(f);
    if (r.ms > FREEZE_MS) freezes.push({ at: was.at, ms: Math.round(r.ms) });
    most = Math.max(most, r.videos);
    if (r.waiting) waiting += r.ms;
  }
  // The second with the most missing frames (a shorter run is one second).
  let worst = 0, at = a.at;
  for (let i = 0, j = 0; j < missed.length; j++) {
    while (missed[j] - missed[i] >= one) i++;
    if (j - i + 1 > worst) { worst = j - i + 1; at = missed[i] / fps; }
  }
  const frames = z.frame - a.frame, span = Math.min(one, Math.max(1, frames));
  return {
    from: a.at, to: z.at, frames, lost: missed.length, slowest: { at, fps: Math.round(((span - worst) / span) * fps) }, freezes,
    videos: { most, waiting: waiting / Math.max(1, z.now - a.now) }, heavy: heaviest(), size,
  };
}

/** The clips and effects that cost the most, by name. */
export function heaviest(n = 3): Heavy[] {
  const p = editor.get().project;
  return (meter?.costs() ?? []).slice(0, n).map(({ id, ms }) => ({ name: nameOf(p, id), ms: Math.round(ms * 10) / 10 }));
}

/** `clip id` or `clip id|effect id`; a clip inside a compound clip has the ids of both ("a>b"). */
function nameOf(p: Project, id: string): string {
  const [who, fx] = id.split('|');
  const last = who.slice(who.lastIndexOf('>') + 1);
  const c = p.clips.find((x) => x.id === last) ?? Object.values(p.compounds ?? {}).flatMap((s): Clip[] => s.clips).find((x) => x.id === last);
  const clip = c ? clipName(c, p) : last ? 'a clip' : 'the whole picture';
  if (!fx) return clip;
  const name = (effectDef(p, fx) ?? generatorDef(p, fx) ?? transitionDef(p, fx))?.name ?? fx;
  return c?.kind === 'effect' || c?.kind === 'shader' ? clip : `${name} on ${clip}`;
}

/** Count everything while `play` runs, for a tool. */
export async function recordWhile(play: () => Promise<void>, fps: number): Promise<PlayReport | null> {
  recording = true;
  try {
    startRun();
    await play();
    return report(fps);
  } finally { recording = false; }
}
