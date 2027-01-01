// Fixing a finished cutout by hand: strokes painted on one frame add to it or take away, and follow the movement
// under them (follow.ts). They are laid over the stored masks when those are read (bake.ts), so nothing is worked out again.

import { createStore } from '../store';
import { editor } from '../editor';
import type { Clip, MatteStroke } from '../project';
import { sourceSpan, sourceTimeAt } from '../anim';
import { updateClip } from '../actions';
import { invalidate } from '../engine';
import { startTask } from '../busy';
import { stabUrl } from '../stabilize';
import { follow, trackAt } from './follow';
import { patchClips } from './cutout';
import { allClips, type Mask } from './bake';

/** Clip being painted on in the player. `size` is the brush's width, as a share of the picture's longer side. */
export const brushing = createStore<{ clip: string | null; add: boolean; size: number }>({ clip: null, add: true, size: 0.06 });

/** Lay the strokes over a mask at source time t (changes `m`). */
export function paint(m: Mask, strokes: MatteStroke[], t: number) {
  const long = Math.max(m.w, m.h);
  for (const s of strokes) {
    const a = trackAt(s.track, s.t), b = trackAt(s.track, t), k = a && b ? b.s / Math.max(1e-6, a.s) : 1;
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i + 1 < s.p.length; i += 2) {
      xs.push((a && b ? b.cx + (s.p[i] - a.cx) * k : s.p[i]) * m.w - 0.5);
      ys.push((a && b ? b.cy + (s.p[i + 1] - a.cy) * k : s.p[i + 1]) * m.h - 0.5);
    }
    const r = Math.max(0.5, s.r * long * k), soft = Math.max(1, r * 0.25);
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - r - soft)), x1 = Math.min(m.w - 1, Math.ceil(Math.max(...xs) + r + soft));
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - r - soft)), y1 = Math.min(m.h - 1, Math.ceil(Math.max(...ys) + r + soft));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      let d = Infinity;
      for (let i = 0; i < xs.length; i++) {
        const j = Math.min(xs.length - 1, i + 1), dx = xs[j] - xs[i], dy = ys[j] - ys[i], q = dx || dy ? Math.max(0, Math.min(1, ((x - xs[i]) * dx + (y - ys[i]) * dy) / (dx * dx + dy * dy))) : 0;
        d = Math.min(d, Math.hypot(x - xs[i] - dx * q, y - ys[i] - dy * q));
      }
      const v = Math.max(0, Math.min(1, (r - d) / soft + 0.5)) * 255, o = y * m.w + x;
      m.data[o] = s.add ? Math.max(m.data[o], v) : Math.min(m.data[o], 255 - v);
    }
  }
}

/** Every few points are enough: at most 60. */
const thin = (p: number[]) => { const n = p.length / 2, step = Math.max(1, Math.ceil(n / 60)), out: number[] = []; for (let i = 0; i < n; i++) if (i % step === 0 || i === n - 1) out.push(+p[i * 2].toFixed(4), +p[i * 2 + 1].toFixed(4)); return out; };

/** A stroke on what clip c shows at timeline time `time`: points in source coordinates (0..1), radius as a share of the longer side. */
export async function addStroke(c: Clip, time: number, p: number[], r: number, add: boolean) {
  const t = c.kind === 'video' ? sourceTimeAt(c, time - c.start) : 0, id = Math.random().toString(36).slice(2, 9);
  const stroke: MatteStroke = { id, add, r: +r.toFixed(4), t: +t.toFixed(4), p: thin(p) };
  updateClip(c.id, { matte: { ...c.matte, strokes: [...(c.matte?.strokes ?? []), stroke] } });
  invalidate();
  if (c.kind !== 'video') return;
  const { media } = editor.get(), item = media.find((m) => m.name === c.media), task = startTask('Following the brush stroke', 0);
  try {
    if (!item) return;
    const span = sourceSpan(c), xs = stroke.p.filter((_, i) => i % 2 === 0), ys = stroke.p.filter((_, i) => i % 2), long = Math.max(item.width, item.height), pad = 1.3 * r;
    const x0 = Math.min(...xs) - (pad * long) / item.width, x1 = Math.max(...xs) + (pad * long) / item.width, y0 = Math.min(...ys) - (pad * long) / item.height, y1 = Math.max(...ys) + (pad * long) / item.height;
    const w = Math.min(0.3, x1 - x0), h = Math.min(0.3, y1 - y0), mid = (a: number, b: number, s: number) => Math.max(s / 2, Math.min(1 - s / 2, (a + b) / 2));
    const has = () => allClips(editor.get().project).some((x) => x.matte?.strokes?.some((s) => s.id === id));
    const track = await follow({
      media: c.media!, width: item.width, height: item.height, stab: c.stabilize !== 'off' && stabUrl(c) ? c.stabilize : null, fps: Math.min(60, Math.max(1, Math.round(item.fps || 30))),
      from: Math.max(0, span.from - 0.1), to: Math.min(item.duration || span.to, span.to + 0.1), at: t, box: { cx: mid(x0, x1, w), cy: mid(y0, y1, h), w, h }, stale: () => !has(), progress: (v) => task.update(v),
    });
    if (!track) return;
    const small = track.map((s) => ({ t: +s.t.toFixed(4), p: s.p.map((v) => +v.toFixed(4)) }));
    // Halves of a clip that was cut meanwhile have the stroke too.
    patchClips((x) => (x.matte?.strokes?.some((s) => s.id === id) ? { ...x, matte: { ...x.matte, strokes: x.matte.strokes.map((s) => (s.id === id ? { ...s, track: small } : s)) } } : x));
    invalidate();
  } finally { task.done(); }
}
