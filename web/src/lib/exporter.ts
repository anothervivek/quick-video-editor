// Export what you see: every output frame is drawn by the same compositor as
// the preview (compose.ts + renderer.ts) at output resolution, read back and
// streamed to the server, where ffmpeg encodes it and mixes the audio.
// Video frames come decoded by ffmpeg from GET /api/frames, so the source is
// frame-exact (no <video> seeking).

import { api, ExportJob, MediaItem } from './api';
import { editor, getLut } from './editor';
import { GradeParams, bakeGrade, finishUniforms } from './grade';
import {
  Clip, Project, avgSpeed, clipDur, clipEnd, hasSource, projectDuration, transitionPads, visibleAt,
} from './project';
import { sourceTimeAt } from './anim';
import { SourceProvider, composeFrame } from './compose';
import { Renderer } from './renderer';
import { loadSticker } from './stickers';
import { exportSegmenter, needsMatte } from './matte';
import { smoothSource } from './ai/smooth';

export type VideoFormat = 'h264' | 'hevc' | 'prores' | 'gif';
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
  return { project: s.project, params: s.params, media: s.media };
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

/** Audio clips for the server's mixer (AudioClip in docs/ARCHITECTURE.md), cut to `range` and shifted to start at 0. */
export function audioClips(snap: ExportSnapshot = snapshotEdit(), range?: { from: number; to: number }): unknown[] {
  const p = snap.project;
  const all = p.clips
    .filter((c) => {
      const track = p.tracks.find((t) => t.id === c.track);
      if (!track || track.muted || c.freeze || !c.media) return false;
      if ((c.volume <= 0) && !c.kf?.volume?.length) return false;
      if (c.kind === 'audio') return true;
      return c.kind === 'video' && !!snap.media.find((m) => m.name === c.media)?.hasAudio;
    })
    .map((c) => ({
      // Reversed clips: `in` is on the reversed copy's timeline (duration - source end).
      media: c.media, in: c.reverse ? Math.max(0, (snap.media.find((m) => m.name === c.media)?.duration ?? c.out) - c.out) : c.in,
      start: c.start, dur: clipDur(c),
      volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
      speed: avgSpeed(c), reverse: c.reverse, preservePitch: c.preservePitch,
      volumeKeys: c.kf?.volume?.length ? c.kf.volume.map((k) => ({ t: k.t, v: k.v })) : undefined,
      denoise: c.audio?.denoise, normalize: c.audio?.normalize, voice: c.audio?.voice,
      stab: c.kind === 'video' && c.stabilize !== 'off' ? c.stabilize : undefined,
    }));
  if (!range) return all;
  const out: typeof all = [];
  for (const a of all) {
    const end = a.start + a.dur;
    if (end <= range.from + 1e-4 || a.start >= range.to - 1e-4) continue;
    const head = Math.max(0, range.from - a.start); // timeline seconds cut from the front
    const tail = Math.max(0, end - range.to); // and from the back
    out.push({
      ...a,
      in: a.in + head * a.speed,
      start: Math.max(0, a.start - range.from),
      dur: a.dur - head - tail,
      fadeIn: Math.max(0, a.fadeIn - head),
      fadeOut: Math.max(0, a.fadeOut - tail),
      volumeKeys: a.volumeKeys?.map((k) => ({ t: k.t - head, v: k.v })),
    });
  }
  return out;
}

// ---------------------------------------------------------------- source frames

/** Reads raw RGBA frames for one clip from GET /api/frames, forward only. */
class FrameStream {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private index = -1;
  private ended = false;
  readonly frame: Uint8Array;
  readonly abort = new AbortController();

  constructor(readonly url: string, readonly from: number, readonly fps: number, readonly w: number, readonly h: number) {
    this.frame = new Uint8Array(w * h * 4);
  }

  private async open() {
    const res = await fetch(this.url, { signal: this.abort.signal });
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Couldn't read video frames (${res.status})`);
    }
    this.reader = res.body.getReader();
  }

  /** Read the next whole frame into this.frame. False at the end of the stream. */
  private async next(): Promise<boolean> {
    if (!this.reader) await this.open();
    const need = this.frame.length;
    while (this.pendingBytes < need && !this.ended) {
      const { value, done } = await this.reader!.read();
      if (done) { this.ended = true; break; }
      if (value?.length) { this.pending.push(value); this.pendingBytes += value.length; }
    }
    if (this.pendingBytes < need) return false;
    let o = 0;
    while (o < need) {
      const chunk = this.pending[0];
      const take = Math.min(chunk.length, need - o);
      this.frame.set(chunk.subarray(0, take), o);
      o += take;
      if (take === chunk.length) this.pending.shift();
      else this.pending[0] = chunk.subarray(take);
    }
    this.pendingBytes -= need;
    this.index++;
    return true;
  }

  /** The frame at stream time t (seconds since `from`'s source position); holds the last frame past the end. */
  async at(t: number): Promise<boolean> {
    const want = Math.max(0, Math.round((t - this.from) * this.fps));
    let got = this.index >= 0;
    while (this.index < want) {
      if (!(await this.next())) break;
      got = true;
    }
    return got;
  }

  close() {
    this.abort.abort();
    this.reader?.cancel().catch(() => {});
  }
}

interface ClipSource { stream: FrameStream; reversed: boolean; mediaDur: number }

function streamFor(c: Clip, item: MediaItem, outW: number, outH: number, pads: { before: number; after: number }, startLocal = -Infinity): ClipSource {
  const mediaDur = item.duration || 0;
  const reversed = c.reverse;
  const toStream = (src: number) => (reversed ? mediaDur - src : src);
  const a = toStream(sourceTimeAt(c, Math.max(-pads.before, Math.min(clipDur(c), startLocal))));
  const b = toStream(sourceTimeAt(c, clipDur(c) + pads.after));
  // Smooth slow motion: read the copy with in-between frames, at its frame rate.
  const smooth = !reversed && c.kind === 'video' ? smoothSource(c) : null;
  const fps = smooth ? Math.min(240, smooth.fps) : Math.min(120, Math.max(1, Math.round(item.fps || 30)));
  const from = Math.max(0, Math.min(a, b) - 1 / fps);
  const to = Math.min(mediaDur || Infinity, Math.max(a, b) + 2 / fps);
  // Decode at the size the layer can reach on the output (with headroom for zoom), never above the source.
  const sw = item.width || outW, sh = item.height || outH;
  const reach = Math.max(outW / sw, outH / sh) * Math.max(1, maxScale(c) / 100) * 1.25;
  const k = Math.min(1, reach);
  const w = even(sw * k), h = even(sh * k);
  const q: Record<string, string | number> = { media: c.media!, from: from.toFixed(4), dur: Math.max(1 / fps, to - from).toFixed(4), fps, w, h };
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

/**
 * Start an export. Progress is reported through `onProgress(0..1, label)`;
 * the returned promise resolves with the finished job.
 */
export async function runExport(opts: OutputOptions, onProgress: (p: number, label: string) => void, snap: ExportSnapshot = snapshotEdit()): Promise<ExportRun> {
  const s = snap;
  const p = s.project;
  const { from, dur: duration } = exportRange(p, opts.range);
  const ranged = !!opts.range;
  const fps = opts.fps || p.canvas.fps || 30;
  const audioOnly = isAudioFormat(opts.format);
  const L = outputLayout(p.canvas, opts);
  const { W, H } = L;

  const job = await api.renderExport({
    canvas: { w: W, h: H, fps },
    duration,
    audio: opts.mute ? [] : audioClips(snap, ranged ? exportRange(p, opts.range) : undefined),
    output: { name: opts.name, format: opts.format, quality: opts.quality, bitrate: opts.bitrate, mute: opts.mute },
  });

  let canceled = false;
  const cancel = () => { canceled = true; api.cancel(job.id).catch(() => {}); };

  const poll = async (): Promise<ExportJob> => {
    for (;;) {
      const j = await api.job(job.id);
      if (j.status !== 'running') return j;
      if (audioOnly) onProgress(j.progress, 'Mixing audio');
      else onProgress(0.97 + 0.03 * j.progress, 'Finishing');
      await new Promise((r) => setTimeout(r, 300));
    }
  };

  if (audioOnly) return { job, cancel, done: poll() };

  const done = (async () => {
    // Letterboxed: the picture is rendered at its own size and placed in a black frame.
    const canvas = new OffscreenCanvas(L.iw, L.ih);
    const r = new Renderer(canvas);
    const sources = new Map<string, ClipSource>();
    try {
      r.setOutput(p.canvas.w, p.canvas.h, L.iw, L.ih, p.canvas.background);
      r.setLut(bakeGrade(s.params, getLut(s.params.lut.id), 64));
      const fin = finishUniforms(s.params.finish);
      r.setFinish({ ...fin, unsharp: fin.unsharp });

      // Everything that isn't video is loaded up front.
      onProgress(0, 'Preparing');
      const images = new Set<string>();
      for (const c of p.clips) if (c.kind === 'image' && c.media) images.add(c.media);
      if (p.canvas.bgMode === 'image' && p.canvas.bgImage) images.add(p.canvas.bgImage);
      for (const name of images) {
        const url = (await api.prepare(name)).url;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = url;
        await img.decode();
        r.upload('img:' + name, img, img.naturalWidth, img.naturalHeight);
        // Photos with an AI matte: segment once.
        for (const c of p.clips) {
          if (c.kind !== 'image' || c.media !== name || !needsMatte(c) || !exportSegmenter) continue;
          const cv = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
          const ctx = cv.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const px = new Uint8Array(ctx.getImageData(0, 0, cv.width, cv.height).data.buffer);
          const m = await exportSegmenter(px, cv.width, cv.height, c, 0);
          if (m) r.uploadRaw('matte:' + c.id, m.mask, m.w, m.h);
        }
      }
      for (const c of p.clips) if (c.kind === 'sticker' && c.sticker) {
        const cv = await loadSticker(c.sticker);
        if (cv) r.upload('stk:' + c.sticker, cv, cv.width, cv.height);
      }

      const provider: SourceProvider = {
        video: (c) => (r.hasTexture(c.id) ? c.id : null),
        image: (name) => (r.hasTexture('img:' + name) ? 'img:' + name : null),
        matte: (c) => (r.hasTexture('matte:' + c.id) ? 'matte:' + c.id : null),
      };
      const st = { project: p, media: s.media, getLut };
      const total = Math.max(1, Math.round(duration * fps));
      const frameBytes = W * H * 4;
      const batchFrames = Math.max(1, Math.min(8, Math.floor((24 << 20) / frameBytes)));
      const black = L.letterbox ? new Uint8Array(frameBytes) : null;
      if (black) for (let i = 3; i < black.length; i += 4) black[i] = 255;
      const inner = L.letterbox ? new Uint8Array(L.iw * L.ih * 4) : null;
      const newBatch = () => {
        const b = new Uint8Array(frameBytes * batchFrames);
        if (black) for (let i = 0; i < batchFrames; i++) b.set(black, i * frameBytes);
        return b;
      };
      let batch = newBatch();
      let inBatch = 0;
      let inflight: Promise<unknown> = Promise.resolve();
      const anyTransitions = p.clips.some((c) => c.transition);

      const flush = async () => {
        if (!inBatch) return;
        const data = inBatch === batchFrames ? batch : batch.subarray(0, inBatch * frameBytes);
        await inflight; // one request in flight at a time: the server answers once ffmpeg took the frames
        inflight = api.exportFrames(job.id, data);
        batch = newBatch();
        inBatch = 0;
      };

      const started = performance.now();
      for (let f = 0; f < total; f++) {
        if (canceled) throw new Error('canceled');
        const t = from + f / fps;

        // Pull the source frame for every video showing now.
        const showing = visibleAt(p, t).filter((c) => c.kind === 'video' && hasSource(c));
        const live = new Set(showing.map((c) => c.id));
        for (const c of showing) {
          let src = sources.get(c.id);
          if (!src) {
            const item = s.media.find((m) => m.name === c.media);
            if (!item) continue;
            src = streamFor(c, item, L.iw, L.ih, anyTransitions ? transitionPads(p, c) : { before: 0, after: 0 }, ranged ? t - c.start - 1 / fps : -Infinity);
            sources.set(c.id, src);
          }
          const orig = sourceTimeAt(c, t - c.start);
          const streamT = src.reversed ? src.mediaDur - orig : orig;
          if (await src.stream.at(streamT)) {
            r.uploadRaw(c.id, src.stream.frame, src.stream.w, src.stream.h);
            if (needsMatte(c) && exportSegmenter) {
              const m = await exportSegmenter(src.stream.frame, src.stream.w, src.stream.h, c, t - c.start);
              if (m) r.uploadRaw('matte:' + c.id, m.mask, m.w, m.h);
            }
          }
        }
        // Close streams of clips that are over.
        for (const [id, src] of sources) {
          const c = p.clips.find((x) => x.id === id);
          if (!live.has(id) && (!c || clipEnd(c) + 1 < t)) { src.stream.close(); sources.delete(id); r.dropTexture(id); }
        }

        r.draw(composeFrame(t, st, r, provider), false);
        if (inner) {
          r.readPixels(inner);
          const rowIn = L.iw * 4, rowOut = W * 4, base = inBatch * frameBytes + L.oy * rowOut + L.ox * 4;
          for (let y = 0; y < L.ih; y++) batch.set(inner.subarray(y * rowIn, (y + 1) * rowIn), base + y * rowOut);
        } else {
          r.readPixels(batch.subarray(inBatch * frameBytes, (inBatch + 1) * frameBytes));
        }
        inBatch++;
        if (inBatch === batchFrames) await flush();

        if (f % 5 === 0) {
          const el = (performance.now() - started) / 1000;
          const rate = (f + 1) / Math.max(0.001, el);
          const left = Math.max(0, (total - f - 1) / rate);
          onProgress((f + 1) / total * 0.97, `Rendering ${f + 1} / ${total} · ${rate.toFixed(0)} fps · ${Math.ceil(left)} s left`);
        }
      }
      await flush();
      await inflight;
      await api.finishExport(job.id);
      return await poll();
    } catch (err) {
      if (!canceled) cancel();
      if ((err as Error).message === 'canceled') return { ...job, status: 'canceled' as const };
      throw err;
    } finally {
      for (const src of sources.values()) src.stream.close();
      r.dispose();
    }
  })();

  return { job, cancel, done };
}

/** Is anything visible at t? (for the empty-frame hint) */
export function hasPicture(t: number) {
  return visibleAt(editor.get().project, t).length > 0;
}
