// Speed curve presets (y = speed multiplier at x = position through the
// source) and a smoother for hand-drawn curves. Shared by the Speed tab and MCP.

import type { SpeedPoint } from './project';

/**
 * Sample a smooth speed shape into points (the engine joins points with straight
 * lines, so smooth ramps are drawn with a few more of them).
 */
function shape(f: (x: number) => number, n = 11): SpeedPoint[] {
  return Array.from({ length: n }, (_, i) => { const x = i / (n - 1); return { x, y: Math.round(Math.min(10, Math.max(0.1, f(x))) * 100) / 100 }; });
}
/** Smooth bump of height 1 centered at c with half-width w (0 outside). */
const bump = (x: number, c: number, w: number) => { const d = Math.abs(x - c) / w; return d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d); };
/** Speed that moves smoothly (in log space) between a and b. */
const logMix = (a: number, b: number, k: number) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * k);

export const SPEED_CURVES: { id: string; name: string; pts: SpeedPoint[] }[] = [
  { id: 'speed-up', name: 'Speed up', pts: [{ x: 0, y: 0.4 }, { x: 0.5, y: 1 }, { x: 1, y: 3 }] },
  { id: 'slow-down', name: 'Slow down', pts: [{ x: 0, y: 3 }, { x: 0.5, y: 1 }, { x: 1, y: 0.4 }] },
  { id: 'pulse', name: 'Pulse', pts: [{ x: 0, y: 1 }, { x: 0.25, y: 3 }, { x: 0.5, y: 0.6 }, { x: 0.75, y: 3 }, { x: 1, y: 1 }] },
  { id: 'hero', name: 'Hero', pts: [{ x: 0, y: 2.5 }, { x: 0.38, y: 2.5 }, { x: 0.46, y: 0.3 }, { x: 0.58, y: 0.3 }, { x: 0.66, y: 2.5 }, { x: 1, y: 2.5 }] },
  { id: 'burst-in', name: 'Burst in', pts: [{ x: 0, y: 6 }, { x: 0.25, y: 1 }, { x: 1, y: 1 }] },
  { id: 'burst-out', name: 'Burst out', pts: [{ x: 0, y: 1 }, { x: 0.75, y: 1 }, { x: 1, y: 6 }] },
  { id: 'drift', name: 'Drift', pts: [{ x: 0, y: 0.5 }, { x: 0.5, y: 1.6 }, { x: 1, y: 0.5 }] },
  // Smooth ramps (velocity edits)
  { id: 'velocity', name: 'Velocity', pts: shape((x) => logMix(3, 0.35, bump(x, 0.5, 0.42)), 13) },
  { id: 'bullet', name: 'Bullet time', pts: shape((x) => logMix(1.6, 0.15, bump(x, 0.5, 0.36) ** 0.6), 13) },
  { id: 'ramp-in', name: 'Ramp in', pts: shape((x) => logMix(0.3, 2.5, x * x * (3 - 2 * x))) },
  { id: 'ramp-out', name: 'Ramp out', pts: shape((x) => logMix(2.5, 0.3, x * x * (3 - 2 * x))) },
  { id: 'slow-mid', name: 'Slow middle', pts: shape((x) => logMix(1, 0.3, bump(x, 0.5, 0.3))) },
  { id: 'whoosh', name: 'Whoosh', pts: shape((x) => logMix(1, 5, bump(x, 0.5, 0.22)), 13) },
  { id: 'double-hit', name: 'Double hit', pts: shape((x) => logMix(2.4, 0.3, Math.max(bump(x, 0.3, 0.16), bump(x, 0.72, 0.16))), 15) },
  { id: 'wave', name: 'Wave', pts: shape((x) => logMix(0.5, 2, 0.5 - 0.5 * Math.cos(x * Math.PI * 4)), 15) },
];

/**
 * A smoothed copy of a curve: a monotone cubic through its points, sampled
 * evenly in log-speed (no overshoot, so speeds stay where the points put them).
 */
export function smoothCurve(pts: SpeedPoint[], n = 13): SpeedPoint[] {
  if (pts.length < 3) return pts.map((p) => ({ ...p }));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => Math.log(Math.max(0.1, p.y)));
  const m = pts.length;
  const d = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / Math.max(1e-6, x - xs[i]));
  const t = ys.map((_, i) => (i === 0 ? d[0] : i === m - 1 ? d[m - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2));
  for (let i = 0; i < m - 1; i++) {
    if (d[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / d[i], b = t[i + 1] / d[i], h = Math.hypot(a, b);
    if (h > 3) { t[i] = (3 * a * d[i]) / h; t[i + 1] = (3 * b * d[i]) / h; }
  }
  const at = (x: number) => {
    let i = 0;
    while (i < m - 2 && xs[i + 1] < x) i++;
    const hgt = xs[i + 1] - xs[i], u = (x - xs[i]) / Math.max(1e-6, hgt);
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return Math.exp(h00 * ys[i] + h10 * hgt * t[i] + h01 * ys[i + 1] + h11 * hgt * t[i + 1]);
  };
  return shape(at, n);
}
