// "Save frame as PNG": the frame under the playhead at full project resolution,
// drawn by a temporary Renderer with the exact source frames from /api/frames,
// so it matches the export pixel for pixel.

import { api } from '../../lib/api';
import { ensureFonts } from '../../lib/fonts';
import { editor, ensureLuts, getLut, toast } from '../../lib/editor';
import * as engine from '../../lib/engine';
import { bakeGrade, finishUniforms } from '../../lib/grade';
import { Renderer } from '../../lib/renderer';
import { ComposeState, SourceProvider, composeFrame, runupTimes } from '../../lib/compose';
import { drawnClips } from '../../lib/inputs';
import { prepareSources } from '../../lib/sources';
import { Clip, Project } from '../../lib/project';
import { exportSegmenter, needsMatte } from '../../lib/matte';
import { smoothSource } from '../../lib/ai/smooth';
import { frameAt, lastFrame, readRate } from '../../lib/frame-stream';
import { stabUrl } from '../../lib/stabilize';
import { revUrl } from '../../lib/reverse';
import { fmtTime } from '../Controls';

interface Raw { data: Uint8Array; w: number; h: number }

async function fetchFrame(c: Clip, src: number, maxSide = 4096): Promise<Raw | null> {
  const s = editor.get();
  const m = s.media.find((x) => x.name === c.media);
  if (!m || !m.width) return null;
  const k = Math.min(1, maxSide / Math.max(m.width, m.height));
  const w = Math.max(2, Math.round(m.width * k)), h = Math.max(2, Math.round(m.height * k));
  // The very frame of the file the export picks for this moment, from the same copy.
  const reversed = c.reverse && !!revUrl(c), copy = reversed ? null : smoothSource(c);
  const fps = readRate(m, copy), zero = copy?.offset ?? 0;
  const i = frameAt({ zero, fps, last: lastFrame(m.duration, zero, fps) }, reversed ? m.duration - src : src);
  const q: Record<string, string | number> = { media: m.name, from: (zero + i / fps).toFixed(6), dur: 1 / fps, fps, w, h };
  if (reversed) q.reverse = 1;
  else if (copy) { q.smooth = copy.frames; if (copy.stab) q.stab = copy.stab; }
  else if (c.stabilize !== 'off' && stabUrl(c)) q.stab = c.stabilize;
  const res = await fetch(api.framesUrl(q));
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length < w * h * 4) return null;
  return { data: buf.subarray(0, w * h * 4), w, h };
}

/** The source frames of `want`, a few at a time. */
export async function fetchFrames(want: Map<string, { clip: Clip; src: number }>, maxSide = 4096, go: () => boolean = () => true): Promise<Map<string, Raw>> {
  const out = new Map<string, Raw>(), todo = [...want];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = todo.shift(); next && go(); next = todo.shift()) {
      const f = await fetchFrame(next[1].clip, next[1].src, maxSide);
      if (f) out.set(next[0], f);
    }
  }));
  return out;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Render the frame at the playhead (or `opts.t`) at project resolution (or with
 * the long side at most `opts.maxSide`) and return it as a PNG (or JPEG) blob.
 */
export async function renderFrame(opts: { project?: Project; t?: number; maxSide?: number; type?: 'image/png' | 'image/jpeg'; quality?: number } = {}): Promise<Blob> {
  const s = editor.get();
  const p = opts.project ?? s.project;
  const t = opts.t ?? s.time;
  // A model that can't be read is left out of the picture, like a missing photo.
  await Promise.all([ensureLuts(p, s.params), ensureFonts(p), prepareSources(drawnClips(p, s.media), s.media).catch(() => {})]);
  const k = opts.maxSide ? Math.min(1, opts.maxSide / Math.max(p.canvas.w, p.canvas.h)) : 1;
  const W = Math.max(2, Math.round(p.canvas.w * k)), H = Math.max(2, Math.round(p.canvas.h * k));
  const st: ComposeState = { project: p, media: s.media, getLut };

  const cv = document.createElement('canvas');
  const r = new Renderer(cv);
  try {
    r.setOutput(p.canvas.w, p.canvas.h, W, H, p.canvas.background);
    r.setLut(bakeGrade(s.params, getLut(s.params.lut.id), 64));
    r.setFinish(finishUniforms(s.params.finish));

    // Pass 1: find which source frames and images this frame needs, and the ones before it that an echo reads.
    const earlier = runupTimes(p, t);
    const wantVideo = new Map<string, { clip: Clip; src: number; local: number }>();
    const wantPhotos = new Map<string, Clip>();
    const wantImage = new Set<string>();
    const id = (c: Clip, src: number) => `${c.id}@${src.toFixed(4)}`;
    for (const at of [...earlier, t]) {
      composeFrame(at, { ...st, dry: true }, r, {
        video(c, src) { wantVideo.set(id(c, src), { clip: c, src, local: at - c.start }); return 'dry'; },
        image(name) { wantImage.add(name); return 'dry'; },
        matte(c) { if (c.kind === 'image') wantPhotos.set(c.id, c); return null; },
      });
    }

    // Fetch them.
    const images = new Map<string, HTMLImageElement>();
    const [frames] = await Promise.all([
      fetchFrames(wantVideo, earlier.length ? Math.min(4096, Math.max(1920, W, H)) : 4096),
      ...[...wantImage].map(async (name) => { const url = await api.prepare(name).then((x) => x.url).catch(() => '/media/' + encodeURIComponent(name));
        const img = await loadImage(url); if (img) images.set(name, img); }),
    ]);

    // AI mattes (remove background / cutout) from these exact frames, as the
    // export does: the preview's matte may be for another moment or not ready yet.
    const mattes = new Map<string, string>();
    if (exportSegmenter) {
      for (const [key, { clip, local }] of wantVideo) {
        const f = frames.get(key);
        if (!f || !needsMatte(clip)) continue;
        const m = await exportSegmenter(f.data, f.w, f.h, clip, local);
        if (m) { r.uploadRaw('snapmatte:' + key, m.mask, m.w, m.h); mattes.set(key, 'snapmatte:' + key); }
      }
      for (const c of wantPhotos.values()) {
        if (!c.media || !needsMatte(c)) continue;
        const img = images.get(c.media);
        if (!img) continue;
        const cv2 = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
        const ctx = cv2.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const m = await exportSegmenter(new Uint8Array(ctx.getImageData(0, 0, cv2.width, cv2.height).data.buffer), cv2.width, cv2.height, c, 0);
        if (m) { r.uploadRaw('snapmatte:' + c.id, m.mask, m.w, m.h); mattes.set(c.id, 'snapmatte:' + c.id); }
      }
    }

    // Pass 2: draw.
    const matte = engine.getMatteProvider();
    const shows = new Map<string, string>(); // clip -> the frame of it that is uploaded
    const provider: SourceProvider = {
      video(c, src, rr) {
        const f = frames.get(id(c, src));
        if (!f) return null;
        const key = 'snap:' + c.id;
        if (shows.get(c.id) !== id(c, src) || !rr.hasTexture(key)) rr.uploadRaw(key, f.data, f.w, f.h);
        shows.set(c.id, id(c, src));
        return key;
      },
      image(name, rr) {
        const img = images.get(name);
        if (!img) return null;
        const key = 'img:' + name;
        if (!rr.hasTexture(key)) rr.upload(key, img, img.naturalWidth, img.naturalHeight);
        return key;
      },
      matte: (c, key, rr) => mattes.get(shows.get(c.id) ?? c.id) ?? mattes.get(c.id) ?? (exportSegmenter || !matte ? null : matte(c, key, rr)),
    };
    for (const at of [...earlier, t]) r.draw(composeFrame(at, st, r, provider), false);
    const px = r.readPixels();

    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, px.byteLength), W, H), 0, 0);
    return await new Promise<Blob>((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the frame'))), opts.type ?? 'image/png', opts.quality));
  } finally {
    r.dispose();
  }
}

/** Save the current frame into the exports folder (and show it in Finder). */
export async function saveFrame(opts: { reveal?: boolean } = {}): Promise<string | null> {
  const s = editor.get();
  if (!s.project.clips.length) return null;
  try {
    toast('Saving frame…');
    const blob = await renderFrame();
    const base = `${s.project.name || 'Frame'} ${fmtTime(s.time, s.project.canvas.fps).replace(/:/g, '.')}`;
    const res = await fetch(`/api/export-frame?name=${encodeURIComponent(base)}${opts.reveal === false ? '&reveal=0' : ''}`, { method: 'POST', body: blob });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Could not save the frame');
    toast(`Saved ${body.fileName} to Exports`);
    return body.fileName as string;
  } catch (err) {
    toast((err as Error).message);
    return null;
  }
}
