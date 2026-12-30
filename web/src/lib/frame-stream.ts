// Decoded source frames from GET /api/frames.
//
// FrameStream reads them forwards at a constant rate (what most clips need). Clips with time keyframes can go
// anywhere in the source: RemapReader serves a known list of moments to the exporter, FramePool whatever the
// playhead is near to the preview. Both read whole frames of the file, so they show the same ones.

import { api, MediaItem } from './api';
import { TIE } from './anim';
import { longLane } from './lanes';
import type { YuvFrame } from './renderer';
import type { smoothSource } from './ai/smooth';

export type Copy = ReturnType<typeof smoothSource>;

/** The rate a clip's frames are read at: one read, one frame of the file. */
export function readRate(item: Pick<MediaItem, 'fps'>, copy: Copy = null): number {
  // 23.976, 29.97 and 59.94 stay exact; other odd rates are averages of phone videos, really the round number.
  const whole = Math.max(1, Math.round(item.fps || 30)), ntsc = (whole * 1000) / 1001;
  return copy ? Math.min(240, copy.fps) : Math.min(120, Math.abs((item.fps || 30) - ntsc) < 0.01 ? ntsc : whole);
}

const AHEAD_BYTES = 64 << 20; // decoded frames kept ready per clip

/**
 * Reads raw frames for one clip from GET /api/frames, forward only, and keeps
 * a few decoded ahead (bounded by AHEAD_BYTES), so decoding, drawing and
 * encoding overlap instead of waiting for each other.
 */
export class FrameStream {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readonly abort = new AbortController();
  private free: Uint8Array[] = [];
  private ready: Uint8Array[] = [];
  private made = 0;
  private index = -1;
  private ended = false;
  private error: Error | null = null;
  private wake: (() => void) | null = null; // the side that waits: `at` for a frame, or the reader for a free buffer
  /** The frame `at` stopped on, and its format (null = RGBA). */
  frame: Uint8Array | null = null;
  yuv: YuvFrame | null = null;

  constructor(readonly url: string, readonly from: number, readonly fps: number, readonly w: number, readonly h: number) {
    this.run().catch((err) => { this.error = err as Error; }).finally(() => { this.ended = true; this.poke(); });
  }

  private poke() {
    this.wake?.();
    this.wake = null;
  }

  private async run() {
    const lane = await longLane();
    try { await this.read(lane.base + this.url); } finally { lane.free(); }
  }

  private async read(url: string) {
    const res = await fetch(url, { signal: this.abort.signal });
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Couldn't read video frames (${res.status})`);
    }
    const format = res.headers.get('X-Pixel-Format') ?? 'rgba';
    const [matrix, range] = (res.headers.get('X-Color') ?? '').split(' ');
    if (format !== 'rgba') this.yuv = { format: format as YuvFrame['format'], matrix, full: range === 'pc' };
    const bytes = Number(res.headers.get('X-Frame-Bytes')) || this.w * this.h * 4;
    const most = 1 + Math.max(1, Math.min(8, Math.floor(AHEAD_BYTES / bytes))); // the one in use, and the ones ahead
    this.reader = res.body.getReader();
    let buf: Uint8Array | null = null, filled = 0;
    for (;;) {
      const { value, done } = await this.reader.read();
      if (done) return;
      for (let o = 0; o < value.length;) {
        if (!buf) {
          while (!this.free.length && this.made >= most) {
            await new Promise<void>((r) => { this.wake = r; });
            if (this.abort.signal.aborted) return;
          }
          buf = this.free.pop() ?? (this.made++, new Uint8Array(bytes));
          filled = 0;
        }
        const take = Math.min(value.length - o, bytes - filled);
        buf.set(take === value.length ? value : value.subarray(o, o + take), filled);
        o += take;
        filled += take;
        if (filled === bytes) { this.ready.push(buf); buf = null; this.poke(); }
      }
    }
  }

  /**
   * Move to the frame at stream time t (seconds since `from`'s source position);
   * past the end the last frame holds. Says whether `frame` is a new one, the
   * same as before, or missing (an empty stream).
   */
  async at(t: number): Promise<'new' | 'same' | 'none'> {
    const want = Math.max(0, Math.round((t - this.from) * this.fps + TIE));
    const was = this.index;
    while (this.index < want) {
      const next = this.ready.shift();
      if (next) {
        if (this.frame) this.free.push(this.frame);
        this.frame = next;
        this.index++;
        this.poke();
      } else if (this.ended) {
        if (this.error) throw this.error;
        break;
      } else await new Promise<void>((r) => { this.wake = r; });
    }
    return !this.frame ? 'none' : this.index !== was ? 'new' : 'same';
  }

  /** Keep the current frame: its buffer isn't used again. */
  take(): Uint8Array | null {
    const f = this.frame;
    this.frame = null;
    if (f) { this.made--; this.poke(); }
    return f;
  }

  close() {
    this.abort.abort();
    this.reader?.cancel().catch(() => {});
    this.poke();
  }
}

// ---------------------------------------------------------------- any order

/** Where a clip's frames come from: frame i of the file is at source time zero + i / fps, `last` is the final one. */
export interface FrameSource { query: Record<string, string | number>; zero: number; fps: number; last: number; w: number; h: number }

/** Number of the last frame of a file `dur` seconds long (Infinity when unknown). */
export const lastFrame = (dur: number, zero: number, fps: number) => (dur ? Math.max(0, Math.ceil((dur - zero) * fps - 1e-3) - 1) : Infinity);
export const frameAt = (s: Pick<FrameSource, 'zero' | 'fps' | 'last'>, src: number) => Math.max(0, Math.min(s.last, Math.round((src - s.zero) * s.fps + TIE)));

/** Frames i, i + step, ... (`count` of them) in one go. */
function openAt(s: FrameSource, i: number, count: number, step = 1): FrameStream {
  const from = s.zero + i / s.fps, fps = s.fps / step;
  return new FrameStream(api.framesUrl({ ...s.query, from: from.toFixed(6), dur: (count / fps).toFixed(4), fps, w: s.w, h: s.h }), from, fps, s.w, s.h);
}

const KEEP_BYTES = 80 << 20; // frames of one backward stretch; the next one is read meanwhile
const JUMP = 48; // frames: further than this it is quicker to start again there than to read what is between

/** A stretch of the wanted list, a..b: read straight through, or (`keep`) read once and then shown in any order. */
interface Run { a: number; b: number; lo: number; hi: number; keep: Set<number> | null }

/** Cut a list of frame numbers into runs. Forwards needs no memory; anything else keeps at most `most` frames. */
export function planRuns(want: readonly number[], most: number): Run[] {
  const runs: Run[] = [];
  for (let i = 0; i < want.length;) {
    let j = i;
    while (j + 1 < want.length && want[j + 1] >= want[j] && want[j + 1] - want[j] <= JUMP) j++;
    const keep = new Set([want[i]]);
    let k = i;
    for (; k + 1 < want.length; k++) {
      const v = want[k + 1];
      if (keep.has(v)) continue;
      if (keep.size >= most || Math.abs(v - want[k]) > JUMP) break;
      keep.add(v);
    }
    runs.push(j >= k ? { a: i, b: j, lo: want[i], hi: want[j], keep: null } : { a: i, b: k, lo: Math.min(...keep), hi: Math.max(...keep), keep });
    i = Math.max(j, k) + 1;
  }
  return runs;
}

interface OpenRun { stream: FrameStream; frames: Map<number, Uint8Array>; done: Promise<void> }

/** The frames for a list of source times known up front, in that order: forwards, held, backwards or jumping. */
export class RemapReader {
  frame: Uint8Array | null = null;
  yuv: YuvFrame | null = null;
  readonly w: number;
  readonly h: number;
  private want: number[];
  private runs: Run[];
  private readonly most: number;
  private open = new Map<Run, OpenRun>();
  private pos = 0;
  private shown = -1;
  private closed = false;

  constructor(private readonly src: FrameSource, private times: number[]) {
    this.w = src.w;
    this.h = src.h;
    this.most = Math.max(4, Math.floor(KEEP_BYTES / (src.w * src.h * (src.query.yuv ? 1.5 : 4))));
    this.want = times.map((t) => frameAt(src, t));
    this.runs = planRuns(this.want, this.most);
    if (this.runs[0]) this.start(this.runs[0]);
  }

  private start(run: Run, back = 0): OpenRun {
    let r = this.open.get(run);
    if (r) return r;
    const lo = Math.max(0, run.lo - back);
    const stream = openAt(this.src, lo, run.hi - lo + 2);
    const frames = new Map<number, Uint8Array>();
    const read = async () => {
      if (!run.keep) return;
      for (let i = lo; i <= run.hi && !this.closed; i++) {
        if (await stream.at(this.src.zero + i / this.src.fps) === 'none') break; // the file ended
        if (run.keep.has(i)) frames.set(i, stream.take()!);
      }
      stream.close();
    };
    r = { stream, frames, done: read() };
    r.done.catch(() => {}); // reported by at()
    this.open.set(run, r);
    return r;
  }

  /** Move to the frame at source time t, the next one of the list. */
  async at(t: number): Promise<'new' | 'same' | 'none'> {
    let i = this.times.indexOf(t, this.pos);
    if (i < 0) i = this.times.indexOf(t);
    if (i < 0) {
      // Not announced: read it on its own.
      this.closeRuns();
      this.times = [t];
      this.want = [frameAt(this.src, t)];
      this.runs = planRuns(this.want, this.most);
      i = 0;
    }
    this.pos = i;
    const n = this.runs.findIndex((r) => i <= r.b), run = this.runs[n], next = this.runs[n + 1];
    for (const old of [...this.open.keys()]) if (old !== run && old !== next) { this.open.get(old)!.stream.close(); this.open.delete(old); }
    const id = this.want[i];
    let got = this.start(run);
    // The next stretch gets ready while this one plays.
    if (next && (run.keep || run.b - i < 30)) this.start(next);
    for (let back = 30; ; back *= 8) {
      const f = await this.pick(run, got, id);
      if (f) this.frame = f;
      if (f || !run.lo || back > 2000) break;
      // Nothing there: the picture ends well before the file does. Its last frame is further back.
      got.stream.close();
      this.open.delete(run);
      got = this.start(run, back);
    }
    if (!this.frame) return 'none';
    const was = this.shown;
    this.shown = id;
    return id === was ? 'same' : 'new';
  }

  private async pick(run: Run, r: OpenRun, id: number): Promise<Uint8Array | null> {
    if (!run.keep) {
      await r.stream.at(this.src.zero + id / this.src.fps);
      this.yuv = r.stream.yuv;
      return r.stream.frame;
    }
    await r.done;
    this.yuv = r.stream.yuv;
    let best: number | null = null;
    for (const k of r.frames.keys()) if (best === null || Math.abs(k - id) < Math.abs(best - id)) best = k;
    return best === null ? null : r.frames.get(best)!;
  }

  private closeRuns() {
    for (const r of this.open.values()) r.stream.close();
    this.open.clear();
  }

  close() {
    this.closed = true;
    this.closeRuns();
  }
}

// ---------------------------------------------------------------- around the playhead

const BLOCK = 16; // frames read at once
const POOL_BYTES = 128 << 20;
const READERS = 3;

export interface PoolFrame { data: Uint8Array; w: number; h: number; yuv: YuvFrame | null }
interface Block { stream: FrameStream; frames: PoolFrame[]; done: boolean; used: number }

/** Frames near the playhead for the preview, where a <video> can't play them: backwards, or next to standing still. */
export class FramePool {
  private blocks = new Map<string, Block>();
  private clock = 0;
  constructor(private readonly arrived: () => void) {}

  /**
   * The frame for source time `src` of a clip running at `speed`, or null while it is on its way.
   * With `read` it and the ones the clip runs into are fetched.
   */
  get(s: FrameSource, src: number, speed: number, read: boolean): PoolFrame | null {
    // Very fast: every 2nd or 4th frame is plenty.
    const step = Math.abs(speed) >= 6 ? 4 : Math.abs(speed) >= 3 ? 2 : 1;
    const i = frameAt(s, src), size = BLOCK * step, n = Math.floor(i / size), at = Math.floor((i % size) / step);
    const key = JSON.stringify([s.query, s.zero, s.w, s.h, step]) + ':';
    this.clock++;
    if (read) {
      const way = speed < 0 ? -1 : 1, ahead = Math.abs(speed) < 0.02 ? 0 : 2;
      for (let k = 0; k <= ahead; k++) this.load(key, s, n + k * way, step);
      this.trim();
    }
    const hit = this.blocks.get(key + n);
    if (hit) hit.used = this.clock;
    if (hit?.frames[at]) return hit.frames[at];
    return hit?.done && hit.frames.length ? hit.frames[hit.frames.length - 1] : null;
  }

  private load(key: string, s: FrameSource, n: number, step: number) {
    const first = n * BLOCK * step;
    if (n < 0 || first > s.last) return;
    const id = key + n, had = this.blocks.get(id);
    if (had) { had.used = this.clock; return; }
    if ([...this.blocks.values()].filter((b) => !b.done).length >= READERS) return; // asked for again with the next picture
    const b: Block = { stream: openAt(s, first, BLOCK, step), frames: [], done: false, used: this.clock };
    this.blocks.set(id, b);
    (async () => {
      for (let i = 0; i < BLOCK && first + i * step <= s.last; i++) {
        await b.stream.at(s.zero + (first + i * step) / s.fps);
        const data = b.stream.take();
        if (!data) break;
        b.frames.push({ data, w: s.w, h: s.h, yuv: b.stream.yuv });
        this.arrived();
      }
    })().catch(() => {}).finally(() => { b.done = true; b.stream.close(); this.arrived(); });
  }

  /** Let go of what was used longest ago. */
  private trim() {
    let bytes = 0;
    for (const [id, b] of [...this.blocks].sort((x, y) => y[1].used - x[1].used)) {
      bytes += b.frames.reduce((n, f) => n + f.data.length, 0);
      if (bytes > POOL_BYTES || (!b.done && this.clock - b.used > 120)) { b.stream.close(); this.blocks.delete(id); }
    }
  }

  clear() {
    for (const b of this.blocks.values()) b.stream.close();
    this.blocks.clear();
  }
}
