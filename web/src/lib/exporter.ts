// Export what you see: every output frame is drawn by the same compositor as
// the preview (compose.ts + renderer.ts) at output resolution, read back and
// streamed to the server, where ffmpeg encodes it and mixes the audio.
// Video frames come decoded by ffmpeg from GET /api/frames, so the source is
// frame-exact (no <video> seeking).

import { exportAudioClips, trackAudible } from './audio/mix';
import { api, ExportJob, MediaItem } from './api';
import { editor, ensureLuts, getLut, rootProject } from './editor';
import { GradeParams, bakeGrade, finishUniforms } from './grade';
import {
  Clip, Project, clipDur, fpsOf, hasSource, projectDuration, visibleAt,
} from './project';
import { TIE, sourceTimeAt } from './anim';
import { ensureFonts } from './fonts';
import { SourceProvider, Timed, composeFrame, runupFrames, timing } from './compose';
import { decodeList, drawnClips, holdAt, inputUse } from './inputs';
import { prepareSources } from './sources';
import { ReadLayout, Renderer, YuvFrame } from './renderer';
import { loadSticker } from './stickers';
import { exportSegmenter, needsMatte } from './matte';
import { smoothSource } from './ai/smooth';
import { flattenProject } from './compound';

export type VideoFormat = 'h264' | 'hevc' | 'av1' | 'prores' | 'prores4444' | 'webm' | 'png' | 'gif';
/** Formats that can carry an alpha channel (used when the canvas background is transparent). */
export const ALPHA_FORMATS: ReadonlySet<string> = new Set(['prores4444', 'webm', 'png']);
export type AudioFormat = 'mp3' | 'wav';

export interface OutputOptions {
  name: string;
  format: VideoFormat | AudioFormat;
  resolution: 'source' | number; // short side
  quality: 'high' | 'standard';
  bitrate?: 'low' | 'recommended' | 'high';
  fps?: number; // default: project fps
  mute: boolean;
  /** Exact output size (presets). A different shape than the canvas is letterboxed. */
  size?: { w: number; h: number };
  /** Only this part of the timeline (seconds). */
  range?: { from: number; to: number };
}

/** The edit as it was when an export was queued: later edits don't change it. */
export interface ExportSnapshot { project: Project; params: GradeParams; media: MediaItem[] }

export function snapshotEdit(): ExportSnapshot {
  const s = editor.get();
  return { project: rootProject(s.project), params: s.params, media: s.media };
}

/** The part of the timeline an export covers. */
export function exportRange(p: Project, range?: { from: number; to: number }) {
  const dur = projectDuration(p);
  const from = Math.max(0, Math.min(dur, range?.from ?? 0));
  const to = Math.max(from, Math.min(dur, range?.to ?? dur));
  return { from, to, dur: to - from };
}

/**
 * Where the picture goes in the output frame: the full frame, or letterboxed
 * (centered, black bars) when an exact size has a different shape than the canvas.
 */
export function outputLayout(canvas: { w: number; h: number }, opts: Pick<OutputOptions, 'format' | 'resolution' | 'size'>) {
  if (opts.format === 'gif') {
    const { w, h } = outputSize(canvas, Math.min(720, typeof opts.resolution === 'number' ? opts.resolution : 720));
    return { W: w, H: h, iw: w, ih: h, ox: 0, oy: 0, letterbox: false };
  }
  if (opts.size) {
    const W = even(opts.size.w), H = even(opts.size.h);
    if (Math.abs(canvas.w / canvas.h - W / H) < 0.01) return { W, H, iw: W, ih: H, ox: 0, oy: 0, letterbox: false };
    const k = Math.min(W / canvas.w, H / canvas.h);
    const iw = Math.min(W, even(canvas.w * k)), ih = Math.min(H, even(canvas.h * k));
    return { W, H, iw, ih, ox: Math.floor((W - iw) / 4) * 2, oy: Math.floor((H - ih) / 4) * 2, letterbox: true };
  }
  const { w, h } = outputSize(canvas, opts.resolution);
  return { W: w, H: h, iw: w, ih: h, ox: 0, oy: 0, letterbox: false };
}

export const isAudioFormat = (f: string): f is AudioFormat => f === 'mp3' || f === 'wav';

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output size for a resolution choice (never upscales). */
export function outputSize(canvas: { w: number; h: number }, resolution: 'source' | number) {
  const short = Math.min(canvas.w, canvas.h);
  const k = resolution !== 'source' && resolution < short ? resolution / short : 1;
  return { w: even(canvas.w * k), h: even(canvas.h * k), k };
}

// ---------------------------------------------------------------- audio

/** Audio clips for the server's mixer (AudioClip in server/audio.js; built in lib/audio/mix.ts), cut to `range` and shifted to start at 0. */
export const audioClips = (snap: ExportSnapshot = snapshotEdit(), range?: { from: number; to: number }) => exportAudioClips({ project: flattenProject(snap.project) }, range);

// ---------------------------------------------------------------- source frames

const AHEAD_BYTES = 64 << 20; // decoded frames kept ready per clip

/**
 * Reads raw frames for one clip from GET /api/frames, forward only, and keeps
 * a few decoded ahead (bounded by AHEAD_BYTES), so decoding, drawing and
 * encoding overlap instead of waiting for each other.
 */
class FrameStream {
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
    const res = await fetch(this.url, { signal: this.abort.signal });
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

  close() {
    this.abort.abort();
    this.reader?.cancel().catch(() => {});
    this.poke();
  }
}

interface ClipSource { x?: Timed; stream: FrameStream; reversed: boolean; mediaDur: number }

function streamFor(c: Clip, item: MediaItem, outW: number, outH: number, pads: { before: number; after: number }, startLocal = -Infinity): ClipSource {
  const mediaDur = item.duration || 0;
  const reversed = c.reverse;
  const toStream = (src: number) => (reversed ? mediaDur - src : src);
  const a = toStream(sourceTimeAt(c, Math.max(-pads.before, Math.min(clipDur(c), startLocal))));
  const b = toStream(sourceTimeAt(c, clipDur(c) + pads.after));
  // Smooth slow motion: read the copy with in-between frames, at its frame rate.
  const smooth = !reversed && c.kind === 'video' ? smoothSource(c) : null;
  // 23.976, 29.97 and 59.94 stay exact; other odd rates are averages of phone videos, really the round number.
  const whole = Math.max(1, Math.round(item.fps || 30)), ntsc = (whole * 1000) / 1001;
  const fps = smooth ? Math.min(240, smooth.fps) : Math.min(120, Math.abs((item.fps || 30) - ntsc) < 0.01 ? ntsc : whole);
  // Start on a frame of the file, so each frame read is one of its own and not a second rounding.
  const zero = smooth?.offset ?? 0;
  const from = Math.max(0, zero + (Math.floor((Math.min(a, b) - zero) * fps + TIE) - 1) / fps);
  const to = Math.min(mediaDur || Infinity, Math.max(a, b) + 2 / fps);
  // Decode at the size the layer can reach on the output (with headroom for zoom), never above the source.
  const sw = item.width || outW, sh = item.height || outH;
  const reach = Math.max(outW / sw, outH / sh) * Math.max(1, maxScale(c) / 100) * 1.25;
  const k = Math.min(1, reach);
  const w = even(sw * k), h = even(sh * k);
  const q: Record<string, string | number> = { media: c.media!, from: from.toFixed(6), dur: Math.max(1 / fps, to - from).toFixed(4), fps, w, h };
  // The AI matte needs the pixels themselves; everything else is converted on the GPU.
  if (!needsMatte(c)) q.yuv = 1;
  if (reversed) q.reverse = 1;
  else if (smooth) { q.smooth = smooth.frames; if (smooth.stab) q.stab = smooth.stab; }
  else if (c.kind === 'video' && c.stabilize !== 'off') q.stab = c.stabilize;
  return { stream: new FrameStream(api.framesUrl(q), from, fps, w, h), reversed, mediaDur };
}

function maxScale(c: Clip): number {
  let m = c.scale;
  for (const k of c.kf?.scale ?? []) m = Math.max(m, k.v);
  return m * (c.anim?.in || c.anim?.out || c.anim?.loop ? 1.6 : 1);
}

// ---------------------------------------------------------------- export

export interface ExportRun {
  job: ExportJob;
  cancel: () => void;
  done: Promise<ExportJob>;
}

/** Outputs that are 8-bit 4:2:0 in the end: their frames are converted on the GPU and sent as NV12. */
const NV12_FORMATS: ReadonlySet<string> = new Set(['h264', 'hevc', 'av1', 'webm']);
/** Frames on their way back from the GPU at once. */
const READS = 3;

/** Let everything else on the page run (not a timer: those are slowed down in a hidden window). */
const channel = new MessageChannel();
const turns: (() => void)[] = [];
channel.port1.onmessage = () => turns.shift()?.();
const turn = () => new Promise<void>((r) => { turns.push(r); channel.port2.postMessage(0); });

/** `work`, or a 'canceled' error as soon as `signal` fires. */
function unlessCanceled<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error('canceled'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject);
  });
}

/** Files the export needs that aren't there any more: say so before starting, not with a black picture. */
function checkMedia(s: ExportSnapshot, flat: Project, from: number, to: number, opts: OutputOptions) {
  const T = timing(flat);
  const seen = new Set(isAudioFormat(opts.format) ? [] : T.shown);
  const gone = new Set<string>();
  for (const x of T.all) {
    const c = x.clip;
    if (!c.media || x.to <= from || x.from >= to) continue;
    const heard = !opts.mute && hasSource(c) && trackAudible(flat, flat.tracks.find((t) => t.id === c.track));
    if (!seen.has(x) && !heard) continue;
    const item = s.media.find((m) => m.name === c.media);
    if (!item || item.error) gone.add(c.media);
  }
  if (seen.size) {
    const use = inputUse(s.project, s.media);
    const read = [...use.videos.filter((x) => x.to > from && x.from < to).map((x) => x.clip.media!), ...use.images];
    for (const name of read) { const item = s.media.find((m) => m.name === name); if (!item || item.error) gone.add(name); }
  }
  if (gone.size) throw new Error(`${[...gone].slice(0, 3).map((n) => `“${n}”`).join(', ')}${gone.size > 3 ? ` and ${gone.size - 3} more` : ''} can’t be read. Import ${gone.size > 1 ? 'them' : 'it'} again or delete the clip, then export.`);
}

/**
 * Start an export. Progress is reported through `onProgress(0..1, label)`;
 * the returned promise resolves with the finished job. `signal` cancels it at
 * any point, also before the job exists (while sound is being prepared).
 *
 * Each frame goes: decoded ahead by ffmpeg (FrameStream) -> drawn -> read back
 * asynchronously -> collected in a batch -> sent while the next batch is drawn.
 */
export async function runExport(opts: OutputOptions, onProgress: (p: number, label: string) => void, snap: ExportSnapshot = snapshotEdit(), signal?: AbortSignal): Promise<ExportRun> {
  const s = snap;
  const p = s.project;
  const { from, to, dur: duration } = exportRange(p, opts.range);
  if (!(duration > 0)) throw new Error(opts.range ? 'The range to export is empty' : 'The timeline is empty');
  const ranged = !!opts.range;
  const fps = opts.fps || p.canvas.fps || 30;
  const audioOnly = isAudioFormat(opts.format);
  const L = outputLayout(p.canvas, opts);
  const { W, H } = L;
  // Clips inside compound clips at timeline time; disabled clips left out.
  const flat = flattenProject(p);
  checkMedia(s, flat, from, to, opts);

  const alpha = ALPHA_FORMATS.has(opts.format) && p.canvas.bgMode === 'transparent';
  const nv12 = NV12_FORMATS.has(opts.format) && !alpha;

  const audio = opts.mute ? [] : await unlessCanceled(audioClips(snap, ranged ? { from, to } : undefined), signal);

  // Decoders of the clips showing now or in a moment.
  const sources = new Map<string, ClipSource>();
  // The videos that show and the ones shaders read.
  const videos = decodeList(p, s.media).filter((x) => x.clip.kind === 'video' && hasSource(x.clip));
  // Echoes start with the frames before the range: those are drawn, not written.
  const runup = audioOnly ? 0 : Math.ceil((runupFrames(p, from) * fps) / fpsOf(p));
  const first = from - runup / fps;
  const open = (x: Timed, t: number): ClipSource => {
    const c = x.clip;
    let src = sources.get(c.id);
    if (src && src.x !== x) { src.stream.close(); src = undefined; } // the same clip at another time
    if (!src) {
      const item = s.media.find((m) => m.name === c.media)!;
      const pads = x.hold ? { before: 0, after: 0 } : { before: c.start - x.from, after: x.to - x.end };
      src = streamFor(c, item, L.iw, L.ih, pads, ranged || x.input ? holdAt(Math.max(t, x.from), x.hold) - c.start - 1 / fps : -Infinity);
      src.x = x;
      sources.set(c.id, src);
    }
    return src;
  };
  const closeSources = () => { for (const src of sources.values()) src.stream.close(); };

  // The first pictures and the renderer get ready while the server checks its encoder.
  const starting = api.renderExport({
    canvas: { w: W, h: H, fps, pix: nv12 ? 'nv12' : 'rgba' },
    duration,
    audio,
    output: { name: opts.name, format: opts.format, quality: opts.quality, bitrate: opts.bitrate, mute: opts.mute, alpha },
  });
  if (!audioOnly) for (const x of videos) if (first >= x.from && first < x.to) open(x, first);
  // Letterboxed: the picture is rendered at its own size and placed in a black frame (startRead).
  const drawing = audioOnly ? null : Promise.all([ensureLuts(p, s.params), ensureFonts(p), prepareSources(drawnClips(p, s.media), s.media)]).then(() => {
    const r = new Renderer(new OffscreenCanvas(L.iw, L.ih));
    r.setLut(bakeGrade(s.params, getLut(s.params.lut.id), 64));
    return r;
  });
  drawing?.catch(() => {}); // reported when it is awaited below
  const job = await starting.catch((err) => {
    closeSources();
    drawing?.then((r) => r.dispose(), () => {});
    throw err;
  });

  let canceled = false;
  const cancel = () => {
    if (canceled) return;
    canceled = true;
    closeSources();
    api.cancel(job.id).catch(() => {});
  };
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });

  const poll = async (): Promise<ExportJob> => {
    for (let wait = 40; ; wait = Math.min(300, wait * 1.5)) {
      const j = await api.job(job.id);
      if (j.status !== 'running') return j;
      if (audioOnly) onProgress(j.progress, 'Mixing audio');
      else onProgress(0.97 + 0.03 * j.progress, 'Finishing');
      await new Promise((r) => setTimeout(r, wait));
    }
  };

  if (audioOnly) return { job, cancel, done: poll() };

  const done = (async () => {
    let r: Renderer | null = null;
    const check = () => {
      if (canceled) throw new Error('canceled');
      if (r?.lost) throw new Error('The graphics card was reset during the export. Try again.');
    };
    try {
      r = await drawing!;
      check();
      r.setOutput(p.canvas.w, p.canvas.h, L.iw, L.ih, p.canvas.background);
      // Transparent canvas: kept as alpha by ProRes 4444 / WebM / PNG, over black otherwise.
      r.setTransparent(p.canvas.bgMode === 'transparent', alpha);
      const fin = finishUniforms(s.params.finish);
      r.setFinish({ ...fin, unsharp: fin.unsharp });

      // Everything that isn't video is loaded up front.
      onProgress(0, 'Preparing');
      const drawn = drawnClips(p, s.media);
      const images = new Set<string>(inputUse(p, s.media).images);
      for (const c of drawn) if (c.kind === 'image' && c.media) images.add(c.media);
      if (p.canvas.bgMode === 'image' && p.canvas.bgImage) images.add(p.canvas.bgImage);
      for (const name of images) {
        check();
        const img = new Image();
        img.crossOrigin = 'anonymous';
        try {
          img.src = (await api.prepare(name)).url;
          await img.decode();
        } catch {
          throw new Error(`“${name}” can’t be read`);
        }
        r.upload('img:' + name, img, img.naturalWidth, img.naturalHeight);
        // Photos with an AI matte: segment once.
        for (const c of drawn) {
          if (c.kind !== 'image' || c.media !== name || !needsMatte(c) || !exportSegmenter) continue;
          const cv = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
          const ctx = cv.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const px = new Uint8Array(ctx.getImageData(0, 0, cv.width, cv.height).data.buffer);
          const m = await exportSegmenter(px, cv.width, cv.height, c, 0);
          if (m) r.uploadRaw('matte:' + c.id, m.mask, m.w, m.h);
        }
      }
      for (const c of drawn) if (c.kind === 'sticker' && c.sticker) {
        const cv = await loadSticker(c.sticker);
        if (cv) r.upload('stk:' + c.sticker, cv, cv.width, cv.height);
      }

      const R = r;
      const provider: SourceProvider = {
        video: (c) => (R.hasTexture(c.id) ? c.id : null),
        image: (name) => (R.hasTexture('img:' + name) ? 'img:' + name : null),
        matte: (c) => (R.hasTexture('matte:' + c.id) ? 'matte:' + c.id : null),
      };
      const st = { project: p, media: s.media, getLut, gap: Math.max(1, Math.ceil(fpsOf(p) / fps - 1e-3)) };
      const total = Math.max(1, Math.round(duration * fps));
      const layout: ReadLayout = { w: W, h: H, x: L.ox, y: L.oy, nv12, bar: [0, 0, 0, alpha ? 0 : 1] }; // letterbox bars: black, or clear with alpha
      const frameBytes = nv12 ? (W * H * 3) / 2 : W * H * 4;
      const batchFrames = Math.max(1, Math.min(8, Math.floor((24 << 20) / frameBytes)));
      const batch = new Uint8Array(frameBytes * batchFrames);
      let inBatch = 0;
      let failed: Error | null = null;
      let inflight: Promise<unknown> = Promise.resolve();

      const flush = async () => {
        if (!inBatch) return;
        await inflight; // one request in flight at a time: the server answers once ffmpeg took the frames
        if (failed) throw failed;
        // The request copies the bytes right away, so the batch can be filled again meanwhile.
        inflight = api.exportFrames(job.id, batch.subarray(0, inBatch * frameBytes)).catch((err) => { failed = err as Error; });
        inBatch = 0;
      };
      /** Move the oldest finished read-back into the batch. */
      const collect = async () => {
        while (!R.takeRead(batch.subarray(inBatch * frameBytes, (inBatch + 1) * frameBytes))) { check(); await turn(); }
        if (++inBatch === batchFrames) await flush();
      };

      const started = performance.now();
      for (let f = -runup; f < total; f++) {
        await turn();
        check();
        const t = from + f / fps;

        // Pull the source frame for every video showing now.
        let soon = 0;
        for (const x of videos) {
          const c = x.clip;
          if (t >= x.to) {
            // Close streams of clips that are over.
            const src = sources.get(c.id);
            if (src?.x === x) { src.stream.close(); sources.delete(c.id); r.dropTexture(c.id); r.dropTexture('matte:' + c.id); }
            continue;
          }
          if (t < x.from) {
            // Start decoding the next clips a little early, so a cut doesn't wait for ffmpeg.
            if (x.from - t < 1 && x.from < to && soon < 2 && !sources.has(c.id)) open(x, t);
            if (x.from - t < 1) soon++;
            continue;
          }
          const src = open(x, t);
          const orig = sourceTimeAt(c, holdAt(t, x.hold) - c.start);
          const got = await src.stream.at(src.reversed ? src.mediaDur - orig : orig).catch((err) => {
            throw canceled ? err : new Error(`“${c.media}”: ${(err as Error).message}`);
          });
          const { frame, yuv, w, h } = src.stream;
          if (got === 'none' || !frame) continue;
          if (got === 'new') { if (yuv) r.uploadYuv(c.id, frame, w, h, yuv); else r.uploadRaw(c.id, frame, w, h); }
          if (!yuv && needsMatte(c) && exportSegmenter) {
            const m = await exportSegmenter(frame, w, h, c, t - c.start);
            if (m) r.uploadRaw('matte:' + c.id, m.mask, m.w, m.h);
          }
        }

        while (r.readsPending >= READS) await collect();
        r.draw(composeFrame(t, st, r, provider), false);
        if (f < 0) continue;
        r.startRead(layout);

        if (f % 5 === 0) {
          const el = (performance.now() - started) / 1000;
          const rate = (f + 1) / Math.max(0.001, el);
          const left = Math.max(0, (total - f - 1) / rate);
          onProgress((f + 1) / total * 0.97, `Rendering ${f + 1} / ${total} · ${rate.toFixed(0)} fps · ${Math.ceil(left)} s left`);
        }
      }
      while (r.readsPending) await collect();
      await flush();
      await inflight;
      if (failed) throw failed;
      check();
      await api.finishExport(job.id);
      return await poll();
    } catch (err) {
      if (canceled) return { ...job, status: 'canceled' as const };
      cancel();
      throw err;
    } finally {
      signal?.removeEventListener('abort', cancel);
      closeSources();
      r?.dispose();
    }
  })();

  return { job, cancel, done };
}

/** Is anything visible at t? (for the empty-frame hint) */
export function hasPicture(t: number) {
  return visibleAt(editor.get().project, t).length > 0;
}
