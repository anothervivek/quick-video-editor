export type Pt = [number, number];

export const IDENTITY_CURVE: Pt[] = [[0, 0], [1, 1]];

export function isIdentityCurve(pts: Pt[]): boolean {
  return pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1;
}

/**
 * Monotone cubic (Fritsch–Carlson) interpolation through the control points.
 * Returns a function x -> y; it never overshoots between points.
 */
export function curveFn(input: Pt[]): (x: number) => number {
  const pts = [...input].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n < 2) return (x) => x;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  const m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const hgt = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / hgt;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hgt * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hgt * m[i + 1];
  };
}

const TABLE = 1024;

/** Lookup table of the curve, sampled for fast evaluation. */
export function curveTable(pts: Pt[]): Float32Array | null {
  if (isIdentityCurve(pts)) return null;
  const f = curveFn(pts);
  const t = new Float32Array(TABLE + 1);
  for (let i = 0; i <= TABLE; i++) t[i] = Math.min(1, Math.max(0, f(i / TABLE)));
  return t;
}

export function applyTable(t: Float32Array | null, x: number): number {
  if (!t) return x;
  const f = Math.min(Math.max(x, 0), 1) * TABLE;
  const i = Math.min(Math.floor(f), TABLE - 1);
  return t[i] + (t[i + 1] - t[i]) * (f - i);
}
