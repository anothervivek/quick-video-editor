// Turn the project into the export request for server/export.js. Layout
// happens here, with the same functions as the preview, at output resolution.

import { editor, getLut } from './editor';
import { bakeGrade, finishUniforms } from './grade';
import { lutToCube } from './lut';
import { clipDur, projectDuration, visibleAt } from './project';
import { clipBox, drawText, textLayout } from './layout';

export interface OutputOptions {
  name: string;
  format: 'h264' | 'hevc' | 'prores';
  resolution: 'source' | number; // short side
  quality: 'high' | 'standard';
  mute: boolean;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output size for a resolution choice (never upscales). */
export function outputSize(canvas: { w: number; h: number }, resolution: 'source' | number) {
  const short = Math.min(canvas.w, canvas.h);
  const k = resolution !== 'source' && resolution < short ? resolution / short : 1;
  return { w: even(canvas.w * k), h: even(canvas.h * k), k };
}

export async function buildExport(opts: OutputOptions) {
  const s = editor.get();
  const p = s.project;
  const { w: W, h: H, k } = outputSize(p.canvas, opts.resolution);
  const duration = projectDuration(p);
  const layers: unknown[] = [];

  // Bottom track first, clips in time order: the same stacking as visibleAt().
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i];
    if (track.type === 'audio' || track.hidden) continue;
    for (const c of p.clips.filter((x) => x.track === track.id).sort((a, b) => a.start - b.start)) {
      const timing = { start: c.start, dur: clipDur(c), fadeIn: c.fadeIn, fadeOut: c.fadeOut };
      if (c.kind === 'text' && c.text) {
        const L = textLayout(c.text, p.canvas);
        const box = clipBox(c, p.canvas, s.media);
        const frame = document.createElement('canvas');
        frame.width = W;
        frame.height = H;
        const ctx = frame.getContext('2d')!;
        ctx.globalAlpha = c.opacity / 100;
        ctx.translate(box.cx * k, box.cy * k);
        ctx.rotate((box.rot * Math.PI) / 180);
        ctx.scale(c.scale / 100, c.scale / 100);
        ctx.translate((-L.w * k) / 2, (-L.h * k) / 2);
        // Draw into an offscreen block first so globalAlpha applies to the whole block at once.
        const block = document.createElement('canvas');
        block.width = Math.max(1, Math.ceil(L.w * k));
        block.height = Math.max(1, Math.ceil(L.h * k));
        drawText(block.getContext('2d')!, c.text, L, k);
        ctx.drawImage(block, 0, 0, L.w * k, L.h * k);
        layers.push({ kind: 'text', png: frame.toDataURL('image/png'), ...timing });
      } else if (c.kind === 'video' || c.kind === 'image') {
        const b = clipBox(c, p.canvas, s.media);
        layers.push({
          kind: 'media', media: c.media, in: c.in, ...timing,
          box: { cx: b.cx * k, cy: b.cy * k, w: b.w * k, h: b.h * k, rot: b.rot },
          opacity: c.opacity / 100, graded: c.graded, flipH: c.flipH, flipV: c.flipV,
          stabilize: c.kind === 'video' ? c.stabilize : 'off',
        });
      }
    }
  }

  const audio = p.clips
    .filter((c) => {
      const track = p.tracks.find((t) => t.id === c.track);
      if (!track || track.muted || c.volume <= 0 || !c.media) return false;
      if (c.kind === 'audio') return true;
      return c.kind === 'video' && !!s.media.find((m) => m.name === c.media)?.hasAudio;
    })
    .map((c) => ({ media: c.media, in: c.in, start: c.start, dur: clipDur(c), volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut }));

  const lut = bakeGrade(s.params, getLut(s.params.lut.id), 64);
  return {
    canvas: { w: W, h: H, fps: p.canvas.fps, background: p.canvas.background },
    duration,
    cube: lutToCube(lut, opts.name),
    finish: finishUniforms(s.params.finish),
    layers,
    audio,
    output: { name: opts.name, format: opts.format, quality: opts.quality, mute: opts.mute },
  };
}

/** Is anything visible at t? (for the empty-frame hint) */
export function hasPicture(t: number) {
  return visibleAt(editor.get().project, t).length > 0;
}
