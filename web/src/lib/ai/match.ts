// Template matching on grayscale images (normalized cross-correlation), the
// core of motion tracking and of following a cut-out object. Pure functions,
// no DOM: runs in workers.

export interface Gray { w: number; h: number; d: Float32Array }

/** Area-average downscale of a luma image by factor k (0 < k <= 1). */
export function resample(src: Uint8Array | Float32Array, w: number, h: number, k: number): Gray {
  const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  const d = new Float32Array(W * H);
  if (W === w && H === h) { d.set(src); return { w, h, d }; }
  const sx = w / W, sy = h / H;
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * sy)));
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) * sx)));
      let s = 0;
      for (let yy = y0; yy < y1; yy++) { const row = yy * w; for (let xx = x0; xx < x1; xx++) s += src[row + xx]; }
      d[y * W + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return { w: W, h: H, d };
}

/** Bilinear sample. */
export function sample(g: Gray, x: number, y: number): number {
  const xi = Math.max(0, Math.min(g.w - 2, Math.floor(x))), yi = Math.max(0, Math.min(g.h - 2, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - xi)), fy = Math.max(0, Math.min(1, y - yi));
  const i = yi * g.w + xi;
  const a = g.d[i], b = g.d[i + 1], c = g.d[i + g.w], e = g.d[i + g.w + 1];
  return (a + (b - a) * fx) + ((c + (e - c) * fx) - (a + (b - a) * fx)) * fy;
}

/** A tw x th patch centered at (cx, cy) with scale s (patch px = s image px), bilinear. */
export function patch(g: Gray, cx: number, cy: number, tw: number, th: number, s = 1): Gray {
  const d = new Float32Array(tw * th);
  for (let y = 0; y < th; y++) {
    const yy = cy + (y - (th - 1) / 2) * s;
    for (let x = 0; x < tw; x++) d[y * tw + x] = sample(g, cx + (x - (tw - 1) / 2) * s, yy);
  }
  return { w: tw, h: th, d };
}

export interface Match { x: number; y: number; score: number }

/**
 * Best NCC position of template `t` in `g`, searching centers within `r` px
 * of (cx, cy). Returns the subpixel center and its score (-1..1).
 */
export function matchNCC(g: Gray, t: Gray, cx: number, cy: number, r: number): Match {
  const tw = t.w, th = t.h, n = tw * th;
  let tm = 0;
  for (let i = 0; i < n; i++) tm += t.d[i];
  tm /= n;
  const tz = new Float32Array(n);
  let tv = 0;
  for (let i = 0; i < n; i++) { tz[i] = t.d[i] - tm; tv += tz[i] * tz[i]; }
  const tn = Math.sqrt(tv) || 1;
  const hx = (tw - 1) / 2, hy = (th - 1) / 2;
  const x0 = Math.max(Math.ceil(hx), Math.round(cx - r)), x1 = Math.min(g.w - 1 - Math.ceil(hx), Math.round(cx + r));
  const y0 = Math.max(Math.ceil(hy), Math.round(cy - r)), y1 = Math.min(g.h - 1 - Math.ceil(hy), Math.round(cy + r));
  if (x1 < x0 || y1 < y0) return { x: cx, y: cy, score: -1 };
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  const scores = new Float32Array(W * H).fill(-1);
  let best = -2, bx = 0, by = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const ox = Math.round(x - hx), oy = Math.round(y - hy);
      let s = 0, ss = 0, st = 0;
      for (let j = 0; j < th; j++) {
        const row = (oy + j) * g.w + ox, tr = j * tw;
        for (let i = 0; i < tw; i++) {
          const v = g.d[row + i];
          s += v; ss += v * v; st += v * tz[tr + i];
        }
      }
      const varI = ss - (s * s) / n;
      const score = varI > 1e-3 ? st / (Math.sqrt(varI) * tn) : 0;
      scores[(y - y0) * W + (x - x0)] = score;
      if (score > best) { best = score; bx = x; by = y; }
    }
  }
  // Parabolic subpixel refinement.
  const at = (x: number, y: number) => scores[(y - y0) * W + (x - x0)];
  let sx = bx, sy = by;
  if (bx > x0 && bx < x1) { const l = at(bx - 1, by), c = at(bx, by), rr = at(bx + 1, by); const dd = l - 2 * c + rr; if (dd < 0) sx += Math.max(-0.5, Math.min(0.5, (l - rr) / (2 * dd))); }
  if (by > y0 && by < y1) { const u = at(bx, by - 1), c = at(bx, by), dn = at(bx, by + 1); const dd = u - 2 * c + dn; if (dd < 0) sy += Math.max(-0.5, Math.min(0.5, (u - dn) / (2 * dd))); }
  return { x: sx, y: sy, score: best };
}

/** The image with `p` px of repeated edge on every side. */
export function padGray(g: Gray, p: number): Gray {
  const W = g.w + 2 * p, H = g.h + 2 * p;
  const d = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.max(0, Math.min(g.h - 1, y - p)) * g.w;
    for (let x = 0; x < W; x++) d[y * W + x] = g.d[sy + Math.max(0, Math.min(g.w - 1, x - p))];
  }
  return { w: W, h: H, d };
}

/** Patch statistics for "is there texture to track here?" (std of luma). */
export function contrast(t: Gray): number {
  let m = 0;
  for (let i = 0; i < t.d.length; i++) m += t.d[i];
  m /= t.d.length;
  let v = 0;
  for (let i = 0; i < t.d.length; i++) v += (t.d[i] - m) ** 2;
  return Math.sqrt(v / t.d.length);
}

/** Blend b into a (template update). */
export function blendInto(a: Gray, b: Gray, k: number) {
  for (let i = 0; i < a.d.length; i++) a.d[i] += (b.d[i] - a.d[i]) * k;
}

// ---------------------------------------------------------------- box tracker

export interface TrackBox { cx: number; cy: number; w: number; h: number } // analysis px
export interface TrackStep { cx: number; cy: number; s: number; score: number; lost: boolean }

/**
 * Tracks a box from frame to frame: coarse NCC search on a downscaled copy,
 * subpixel refinement at full analysis size, a few scales, constant-velocity
 * prediction, a slowly adapting template anchored to the first one, and
 * coasting through short occlusions.
 */
export class BoxTracker {
  private k: number; // coarse scale
  private tw: number; private th: number; // fine template size
  private t0: Gray; private t: Gray; // first and current fine templates
  private c0: Gray; private c: Gray; // coarse templates
  private x: number; private y: number; private s = 1; // center (analysis px) and scale
  private vx = 0; private vy = 0;
  private lostFor = 0;
  private fineStep: number;

  constructor(first: Gray, box: TrackBox, private scale: boolean) {
    this.x = box.cx; this.y = box.cy;
    // Fine template at most ~64 px on its long side; coarse ~ 28 px.
    const long = Math.max(box.w, box.h);
    this.fineStep = Math.max(1, long / 64);
    this.tw = Math.max(8, Math.round(box.w / this.fineStep)); this.th = Math.max(8, Math.round(box.h / this.fineStep));
    this.k = Math.min(1, 28 / Math.max(8, long));
    this.t0 = patch(first, box.cx, box.cy, this.tw, this.th, this.fineStep);
    this.t = { ...this.t0, d: this.t0.d.slice() };
    this.c0 = this.coarseTemplate(first);
    this.c = { ...this.c0, d: this.c0.d.slice() };
  }

  private coarseTemplate(g: Gray): Gray {
    const step = (1 / this.k) * this.s;
    const tw = Math.max(6, Math.round(this.tw * this.fineStep / step)), th = Math.max(6, Math.round(this.th * this.fineStep / step));
    return patch(g, this.x, this.y, tw, th, step);
  }

  /** Track into the next frame (full analysis-size gray image). */
  step(g: Gray): TrackStep {
    const px = this.x + this.vx, py = this.y + this.vy;
    // Coarse search around the prediction; once lost, over the whole frame. The frame is padded
    // (edges repeated) so an object partly out of the picture can still be matched.
    const small0 = resample(g.d, g.w, g.h, this.k);
    const kx = small0.w / g.w;
    const ct = this.c;
    const pad = Math.ceil(Math.max(ct.w, ct.h) / 2) + 2;
    const small = padGray(small0, pad);
    const r = this.lostFor > 2 ? Math.max(small.w, small.h) : Math.max(6, (Math.hypot(this.vx, this.vy) * kx) * 1.5 + ct.w * 0.6) * (this.lostFor ? 2 : 1);
    const m1 = matchNCC(small, ct, px * kx + pad, py * kx + pad, r);
    const m0 = { ...m1, x: m1.x - pad, y: m1.y - pad };
    let cx = m0.x / kx, cy = m0.y / kx;
    // Fine search at a few scales around the coarse hit.
    let best: Match & { s: number } = { x: cx, y: cy, score: -1, s: this.s };
    const scales = this.scale ? [this.s / 1.035, this.s, this.s * 1.035] : [this.s];
    for (const s of scales) {
      const st = this.fineStep * s;
      // Sample the neighbourhood at template resolution and match there.
      const rad = 3;
      const nw = this.tw + 2 * rad + 2, nh = this.th + 2 * rad + 2;
      const area = patch(g, cx, cy, nw, nh, st);
      const blended = { w: this.tw, h: this.th, d: new Float32Array(this.t.d.length) };
      for (let i = 0; i < blended.d.length; i++) blended.d[i] = this.t.d[i] * 0.7 + this.t0.d[i] * 0.3;
      const m = matchNCC(area, blended, (nw - 1) / 2, (nh - 1) / 2, rad);
      if (m.score > best.score) best = { x: cx + (m.x - (nw - 1) / 2) * st, y: cy + (m.y - (nh - 1) / 2) * st, score: m.score, s };
    }
    const ok = best.score > (this.lostFor > 2 ? 0.65 : 0.5) && m0.score > (this.lostFor > 2 ? 0.55 : 0.35);
    if (ok) {
      const nvx = best.x - this.x, nvy = best.y - this.y;
      this.vx = this.vx * 0.5 + nvx * 0.5; this.vy = this.vy * 0.5 + nvy * 0.5;
      this.x = best.x; this.y = best.y;
      if (this.scale) this.s = this.s * 0.6 + best.s * 0.4;
      this.lostFor = 0;
      if (best.score > 0.75) {
        blendInto(this.t, patch(g, this.x, this.y, this.tw, this.th, this.fineStep * this.s), 0.12);
        blendInto(this.c, this.coarseTemplate(g), 0.12);
      }
    } else {
      // Coast on the last velocity, slowing down.
      this.lostFor++;
      this.vx *= 0.8; this.vy *= 0.8;
      this.x += this.vx; this.y += this.vy;
    }
    this.x = Math.max(0, Math.min(g.w - 1, this.x));
    this.y = Math.max(0, Math.min(g.h - 1, this.y));
    return { cx: this.x, cy: this.y, s: this.s, score: best.score, lost: !ok };
  }
}
