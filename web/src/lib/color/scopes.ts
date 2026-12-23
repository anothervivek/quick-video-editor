// Video scopes from a small RGBA read-back of the composed preview frame:
// waveform (luma / RGB overlay / RGB parade), vectorscope, histogram. The
// counting functions are pure (usable by tools and tests); draw* paint them
// with a labeled graticule onto a 2D canvas.

export type ScopeKind = 'waveform' | 'parade' | 'vectorscope' | 'histogram';
export type WaveformMode = 'luma' | 'rgb';

export interface Frame { data: Uint8Array | Uint8ClampedArray; w: number; h: number }

const LR = 0.2126, LG = 0.7152, LB = 0.0722;
const LEVELS = 256;

/** Waveform counts: per column x, per level (0 = black at the bottom). Luma or one channel. */
export function waveformCounts(f: Frame, channel: 'y' | 'r' | 'g' | 'b', cols = f.w): Uint32Array {
  const out = new Uint32Array(cols * LEVELS);
  const kx = cols / f.w;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      const o = (y * f.w + x) * 4;
      const v = channel === 'y' ? LR * f.data[o] + LG * f.data[o + 1] + LB * f.data[o + 2] : f.data[o + (channel === 'r' ? 0 : channel === 'g' ? 1 : 2)];
      out[Math.min(cols - 1, Math.floor(x * kx)) * LEVELS + Math.min(255, Math.round(v))]++;
    }
  }
  return out;
}

/** BT.709 color difference of 0..1 encoded values (each about -0.5..0.5). */
export function cbcr(r: number, g: number, b: number): [number, number] {
  const y = LR * r + LG * g + LB * b;
  return [(b - y) / 1.8556, (r - y) / 1.5748];
}

/** Vectorscope: counts and summed color on a size x size grid (Cb right, Cr up). */
export function vectorscopeCounts(f: Frame, size = 256) {
  const n = new Uint32Array(size * size);
  const col = new Float32Array(size * size * 3);
  const k = size * 0.92; // ±0.5 -> ±0.46 of the size
  for (let i = 0; i < f.w * f.h; i++) {
    const o = i * 4;
    const r = f.data[o] / 255, g = f.data[o + 1] / 255, b = f.data[o + 2] / 255;
    const [cb, cr] = cbcr(r, g, b);
    const x = Math.round(size / 2 + cb * k), y = Math.round(size / 2 - cr * k);
    if (x < 0 || y < 0 || x >= size || y >= size) continue;
    const j = y * size + x;
    n[j]++;
    col[j * 3] += r; col[j * 3 + 1] += g; col[j * 3 + 2] += b;
  }
  return { n, col, size };
}

export interface Histogram { r: Uint32Array; g: Uint32Array; b: Uint32Array; y: Uint32Array; total: number }

export function histogram(f: Frame): Histogram {
  const h: Histogram = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), y: new Uint32Array(256), total: f.w * f.h };
  for (let i = 0; i < f.w * f.h; i++) {
    const o = i * 4;
    const r = f.data[o], g = f.data[o + 1], b = f.data[o + 2];
    h.r[r]++; h.g[g]++; h.b[b]++;
    h.y[Math.min(255, Math.round(LR * r + LG * g + LB * b))]++;
  }
  return h;
}

/** Numbers a person (or an AI assistant) reads off the scopes. */
export function scopeSummary(f: Frame) {
  const h = histogram(f);
  const pct = (arr: Uint32Array, q: number) => {
    let acc = 0;
    const target = q * h.total;
    for (let i = 0; i < 256; i++) { acc += arr[i]; if (acc >= target) return i / 255; }
    return 1;
  };
  const mean = (arr: Uint32Array) => arr.reduce((s, v, i) => s + v * i, 0) / Math.max(1, h.total) / 255;
  let sat = 0;
  for (let i = 0; i < f.w * f.h; i++) {
    const o = i * 4;
    const [cb, cr] = cbcr(f.data[o] / 255, f.data[o + 1] / 255, f.data[o + 2] / 255);
    sat += Math.hypot(cb, cr);
  }
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return {
    luma: { min: r3(pct(h.y, 0.005)), p10: r3(pct(h.y, 0.1)), median: r3(pct(h.y, 0.5)), p90: r3(pct(h.y, 0.9)), max: r3(pct(h.y, 0.995)), mean: r3(mean(h.y)) },
    clipped: { shadows: r3((h.y[0] + h.y[1]) / h.total), highlights: r3((h.y[254] + h.y[255]) / h.total) },
    mean: { r: r3(mean(h.r)), g: r3(mean(h.g)), b: r3(mean(h.b)) },
    saturation: r3(sat / Math.max(1, h.total)),
  };
}

// ---------------------------------------------------------------- drawing

const GRID = 'rgba(255,255,255,0.13)';
const LABEL = 'rgba(255,255,255,0.5)';
const FONT = '9px -apple-system, system-ui, sans-serif';

/** Intensity of a count (log scale, so faint detail stays visible). */
const intensity = (count: number, ref: number) => (count ? Math.min(1, Math.log1p(count) / Math.log1p(ref)) : 0);

function blit(ctx: CanvasRenderingContext2D, img: ImageData, x: number, y: number, w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(c, x, y, w, h);
}

/** Plot area inside a canvas of css size w x h (room for the scale on the left). */
const plot = (w: number, h: number) => ({ x: 26, y: 6, w: w - 32, h: h - 14 });

function levelGrid(ctx: CanvasRenderingContext2D, a: { x: number; y: number; w: number; h: number }) {
  ctx.font = FONT;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const v of [0, 25, 50, 75, 100]) {
    const y = Math.round(a.y + a.h * (1 - v / 100)) + 0.5;
    ctx.strokeStyle = GRID;
    ctx.setLineDash(v === 0 || v === 100 ? [] : [2, 3]);
    ctx.beginPath(); ctx.moveTo(a.x, y); ctx.lineTo(a.x + a.w, y); ctx.stroke();
    ctx.fillStyle = LABEL;
    ctx.fillText(String(v), a.x - 4, y);
  }
  ctx.setLineDash([]);
}

/** Waveform (luma or RGB overlay) or RGB parade. */
export function drawWaveform(ctx: CanvasRenderingContext2D, f: Frame, w: number, h: number, kind: 'waveform' | 'parade', mode: WaveformMode) {
  const a = plot(w, h);
  const cols = Math.max(32, Math.min(f.w, Math.round(a.w)));
  const ref = Math.max(4, f.h * 0.25);
  if (kind === 'parade') {
    const third = Math.floor(cols / 3);
    const img = new ImageData(third * 3, LEVELS);
    const chans: ['r' | 'g' | 'b', [number, number, number]][] = [['r', [255, 70, 70]], ['g', [80, 235, 110]], ['b', [80, 140, 255]]];
    chans.forEach(([ch, color], k) => {
      const counts = waveformCounts(f, ch, third);
      for (let x = 0; x < third; x++)
        for (let l = 0; l < LEVELS; l++) {
          const v = intensity(counts[x * LEVELS + l], ref);
          if (!v) continue;
          const o = ((LEVELS - 1 - l) * img.width + k * third + x) * 4;
          img.data[o] = color[0] * v + 40 * v; img.data[o + 1] = color[1] * v + 40 * v; img.data[o + 2] = color[2] * v + 40 * v; img.data[o + 3] = 255 * Math.min(1, v * 1.4);
        }
    });
    blit(ctx, img, a.x, a.y, a.w, a.h);
    ctx.strokeStyle = GRID;
    for (const k of [1, 2]) { const x = Math.round(a.x + (a.w * k) / 3) + 0.5; ctx.beginPath(); ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.h); ctx.stroke(); }
  } else {
    const img = new ImageData(cols, LEVELS);
    if (mode === 'luma') {
      const counts = waveformCounts(f, 'y', cols);
      for (let x = 0; x < cols; x++)
        for (let l = 0; l < LEVELS; l++) {
          const v = intensity(counts[x * LEVELS + l], ref);
          if (!v) continue;
          const o = ((LEVELS - 1 - l) * cols + x) * 4;
          img.data[o] = 170 * v + 60 * v * v; img.data[o + 1] = 255 * v; img.data[o + 2] = 200 * v + 40 * v * v; img.data[o + 3] = 255 * Math.min(1, v * 1.4);
        }
    } else {
      const cr = waveformCounts(f, 'r', cols), cg = waveformCounts(f, 'g', cols), cb = waveformCounts(f, 'b', cols);
      for (let x = 0; x < cols; x++)
        for (let l = 0; l < LEVELS; l++) {
          const j = x * LEVELS + l;
          const r = intensity(cr[j], ref), g = intensity(cg[j], ref), b = intensity(cb[j], ref);
          if (!r && !g && !b) continue;
          const o = ((LEVELS - 1 - l) * cols + x) * 4;
          img.data[o] = 255 * r; img.data[o + 1] = 235 * g; img.data[o + 2] = 255 * b; img.data[o + 3] = 255 * Math.min(1, Math.max(r, g, b) * 1.4);
        }
    }
    blit(ctx, img, a.x, a.y, a.w, a.h);
  }
  levelGrid(ctx, a);
}

/** 75 % color bar targets (R, Mg, B, Cy, G, Yl) and the skin tone line angle. */
export const VECTOR_TARGETS: { label: string; rgb: [number, number, number] }[] = [
  { label: 'R', rgb: [0.75, 0, 0] }, { label: 'Mg', rgb: [0.75, 0, 0.75] }, { label: 'B', rgb: [0, 0, 0.75] },
  { label: 'Cy', rgb: [0, 0.75, 0.75] }, { label: 'G', rgb: [0, 0.75, 0] }, { label: 'Yl', rgb: [0.75, 0.75, 0] },
];
/** A typical skin tone; every complexion falls near this hue line. */
export const SKIN_ANGLE = (() => { const [cb, cr] = cbcr(0.8, 0.6, 0.5); return Math.atan2(cr, cb); })();

export function drawVectorscope(ctx: CanvasRenderingContext2D, f: Frame, w: number, h: number, zoom = 1) {
  const S = Math.min(w, h) - 8;
  const ox = (w - S) / 2, oy = (h - S) / 2;
  const size = 200;
  const raw = vectorscopeCounts(f, size);
  // Spread each bin over its neighbors so flat colors (bars, graphics) read as visible dots.
  const n = new Float32Array(size * size), col = new Float32Array(size * size * 3);
  for (let y = 1; y < size - 1; y++)
    for (let x = 1; x < size - 1; x++) {
      const j = y * size + x;
      const c = raw.n[j];
      if (!c) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const w = dx || dy ? (dx && dy ? 0.35 : 0.6) : 1;
        const k = j + dy * size + dx;
        n[k] += c * w; col[k * 3] += raw.col[j * 3] * w; col[k * 3 + 1] += raw.col[j * 3 + 1] * w; col[k * 3 + 2] += raw.col[j * 3 + 2] * w;
      }
    }
  const img = new ImageData(size, size);
  const ref = Math.max(4, (f.w * f.h) / 400);
  // Zoom magnifies around the center (for low-saturation footage).
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sx = Math.round(size / 2 + (x - size / 2) / zoom), sy = Math.round(size / 2 + (y - size / 2) / zoom);
      if (sx < 0 || sy < 0 || sx >= size || sy >= size) continue;
      const j = sy * size + sx;
      const c = n[j];
      if (!c) continue;
      const v = intensity(c, ref);
      // Each dot in its own (brightened) color.
      const r = col[j * 3] / c, g = col[j * 3 + 1] / c, b = col[j * 3 + 2] / c;
      const m = Math.max(r, g, b, 0.05);
      const o = (y * size + x) * 4;
      img.data[o] = (90 + 165 * (r / m)) * v; img.data[o + 1] = (90 + 165 * (g / m)) * v; img.data[o + 2] = (90 + 165 * (b / m)) * v; img.data[o + 3] = 255 * Math.min(1, v * 1.5);
    }
  const cx = ox + S / 2, cy = oy + S / 2, R = (S / 2) * 0.92 * zoom;
  // Graticule.
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, (S / 2) * 0.98, 0, Math.PI * 2); ctx.stroke();
  for (const k of [0.25, 0.5, 0.75]) { ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.arc(cx, cy, (S / 2) * 0.98 * k, 0, Math.PI * 2); ctx.stroke(); }
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(cx - S / 2, cy); ctx.lineTo(cx + S / 2, cy); ctx.moveTo(cx, cy - S / 2); ctx.lineTo(cx, cy + S / 2); ctx.stroke();
  // Skin tone line.
  ctx.strokeStyle = 'rgba(255,190,140,0.55)';
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(SKIN_ANGLE) * S * 0.49, cy - Math.sin(SKIN_ANGLE) * S * 0.49); ctx.stroke();
  blit(ctx, img, ox, oy, S, S);
  // 75 % targets.
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of VECTOR_TARGETS) {
    const [cb, cr] = cbcr(...t.rgb);
    const x = cx + cb * 2 * R, y = cy - cr * 2 * R;
    if (Math.hypot(x - cx, y - cy) > S / 2) continue;
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.strokeRect(Math.round(x - 4) + 0.5, Math.round(y - 4) + 0.5, 8, 8);
    ctx.fillStyle = LABEL;
    const d = Math.hypot(x - cx, y - cy) || 1;
    ctx.fillText(t.label, x + ((x - cx) / d) * 12, y + ((y - cy) / d) * 12);
  }
  ctx.textAlign = 'left';
  ctx.fillText(zoom > 1 ? `${zoom}×` : '75%', ox + 2, oy + 6);
}

export function drawHistogram(ctx: CanvasRenderingContext2D, f: Frame, w: number, h: number) {
  const a = { x: 8, y: 6, w: w - 16, h: h - 20 };
  const hist = histogram(f);
  // Light smoothing for display (a downsampled frame leaves comb gaps between levels).
  const smooth = (a: Uint32Array) => { const o = new Uint32Array(256); for (let i = 0; i < 256; i++) o[i] = Math.round((a[Math.max(0, i - 1)] + 2 * a[i] + a[Math.min(255, i + 1)]) / 4); return o; };
  hist.r = smooth(hist.r); hist.g = smooth(hist.g); hist.b = smooth(hist.b); hist.y = smooth(hist.y);
  // Scale by the tallest bin away from the ends (pure black/white spikes would flatten everything).
  let peak = 1;
  for (const arr of [hist.r, hist.g, hist.b, hist.y]) for (let i = 2; i < 254; i++) peak = Math.max(peak, arr[i]);
  const yOf = (c: number) => a.y + a.h * (1 - Math.min(1, Math.sqrt(c / peak)));
  const path = (arr: Uint32Array) => {
    const p = new Path2D();
    p.moveTo(a.x, a.y + a.h);
    for (let i = 0; i < 256; i++) p.lineTo(a.x + (i / 255) * a.w, yOf(arr[i]));
    p.lineTo(a.x + a.w, a.y + a.h);
    p.closePath();
    return p;
  };
  ctx.strokeStyle = GRID;
  for (const v of [0, 25, 50, 75, 100]) { const x = Math.round(a.x + (a.w * v) / 100) + 0.5; ctx.setLineDash(v % 100 ? [2, 3] : []); ctx.beginPath(); ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.h); ctx.stroke(); }
  ctx.setLineDash([]);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const [arr, c] of [[hist.r, 'rgba(255,60,60,0.55)'], [hist.g, 'rgba(60,220,90,0.5)'], [hist.b, 'rgba(70,120,255,0.6)']] as const) {
    ctx.fillStyle = c;
    ctx.fill(path(arr));
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = 1;
  ctx.stroke(path(hist.y));
  ctx.font = FONT;
  ctx.fillStyle = LABEL;
  ctx.textBaseline = 'top';
  for (const v of [0, 25, 50, 75, 100]) {
    ctx.textAlign = v === 0 ? 'left' : v === 100 ? 'right' : 'center';
    ctx.fillText(String(v), a.x + (a.w * v) / 100, a.y + a.h + 3);
  }
  // Clipping warnings.
  const lo = (hist.y[0] + hist.y[1]) / hist.total, hi = (hist.y[254] + hist.y[255]) / hist.total;
  ctx.textBaseline = 'top';
  if (lo > 0.005) { ctx.fillStyle = '#7aa2ff'; ctx.textAlign = 'left'; ctx.fillText(`◀ ${(lo * 100).toFixed(1)}%`, a.x + 2, a.y); }
  if (hi > 0.005) { ctx.fillStyle = '#ff8a5c'; ctx.textAlign = 'right'; ctx.fillText(`${(hi * 100).toFixed(1)}% ▶`, a.x + a.w - 2, a.y); }
}

/** Paint one scope into a canvas element (sized to its CSS box at device resolution). */
export function paintScope(canvas: HTMLCanvasElement, kind: ScopeKind, f: Frame, opts: { waveMode?: WaveformMode; vecZoom?: number } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (kind === 'waveform' || kind === 'parade') drawWaveform(ctx, f, w, h, kind, opts.waveMode ?? 'luma');
  else if (kind === 'vectorscope') drawVectorscope(ctx, f, w, h, opts.vecZoom ?? 1);
  else drawHistogram(ctx, f, w, h);
}
