// Cuts a mesh into rigid pieces that can fly apart, and makes the lines of the
// wire look. The same seed always gives the same pieces. Pure.

import type { ModelMesh } from './glb';

export interface ModelCut {
  seed: number;
  pieces: number;
  /** Corners two pieces share are doubled: the mesh's vertex each added one copies. */
  extra: Uint32Array;
  /** Piece of every vertex, the added ones after the mesh's own. */
  piece: Uint16Array;
  indices: Uint32Array; // the mesh's triangles in the same order
  /** 8 numbers a piece: center xyz, 0, random xyz (0..1), 0. */
  data: Float32Array;
  /** Lines of the wire look: 9 numbers each (from, to, normal), and their piece. */
  wire: { lines: Float32Array; piece: Uint16Array };
}

export function random(seed: number): () => number {
  let a = (Math.round(seed) * 2654435761 + 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wavy borders between pieces instead of straight cuts. */
const wave = (x: number, y: number, z: number): [number, number, number] =>
  [x + 0.035 * Math.sin(y * 17 + z * 9), y + 0.035 * Math.sin(z * 15 + x * 11), z + 0.035 * Math.sin(x * 19 + y * 7)];

const GRID = 24, REACH = 1.1; // the wavy model fits in -1.1..1.1

export function cutMesh(m: Pick<ModelMesh, 'positions' | 'normals' | 'indices'>, seed: number, want = 260): ModelCut {
  const { positions: p, indices: idx } = m, tris = idx.length / 3, rnd = random(seed);
  // Middle of every triangle, and the surface up to it: pieces start at spots spread evenly over the surface.
  const mid = new Float32Array(tris * 3), area = new Float64Array(tris);
  let total = 0;
  for (let t = 0; t < tris; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    for (let k = 0; k < 3; k++) mid[t * 3 + k] = (p[a + k] + p[b + k] + p[c + k]) / 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    area[t] = total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  const n = Math.max(1, Math.min(want, Math.floor(tris / 4)));
  const sites = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const at = rnd() * total;
    let lo = 0, hi = tris - 1;
    while (lo < hi) { const q = (lo + hi) >> 1; if (area[q] < at) lo = q + 1; else hi = q; }
    sites.set(mid.subarray(lo * 3, lo * 3 + 3), i * 3);
  }

  // Which spots can be the nearest one inside each cell of a grid: asked only when a triangle lands there.
  const near: (Uint16Array | undefined)[] = new Array(GRID ** 3), size = (2 * REACH) / GRID;
  const nearOf = (x: number, y: number, z: number): Uint16Array => {
    const at = x + GRID * (y + GRID * z);
    let list = near[at];
    if (!list) {
      const c = [x, y, z].map((v) => (v + 0.5) * size - REACH), d = new Float32Array(n);
      let best = Infinity;
      for (let i = 0; i < n; i++) { d[i] = Math.hypot(sites[i * 3] - c[0], sites[i * 3 + 1] - c[1], sites[i * 3 + 2] - c[2]); best = Math.min(best, d[i]); }
      const reach = best + size * 1.7321; // twice the half diagonal
      near[at] = list = Uint16Array.from([...d.keys()].filter((i) => d[i] <= reach));
    }
    return list;
  };
  const cell = (v: number) => Math.min(GRID - 1, Math.max(0, Math.floor((v + REACH) / size)));
  const of = new Uint16Array(tris), used = new Int32Array(n).fill(-1);
  let pieces = 0;
  for (let t = 0; t < tris; t++) {
    const [x, y, z] = wave(mid[t * 3], mid[t * 3 + 1], mid[t * 3 + 2]);
    let best = Infinity, site = 0;
    for (const i of nearOf(cell(x), cell(y), cell(z))) {
      const d = (sites[i * 3] - x) ** 2 + (sites[i * 3 + 1] - y) ** 2 + (sites[i * 3 + 2] - z) ** 2;
      if (d < best) { best = d; site = i; }
    }
    if (used[site] < 0) used[site] = pieces++;
    of[t] = used[site];
  }

  const data = new Float32Array(pieces * 8), count = new Float64Array(pieces), sum = new Float64Array(pieces * 3);
  for (let t = 0; t < tris; t++) { count[of[t]]++; for (let k = 0; k < 3; k++) sum[of[t] * 3 + k] += mid[t * 3 + k]; }
  for (let i = 0; i < pieces; i++) data.set([sum[i * 3] / count[i], sum[i * 3 + 1] / count[i], sum[i * 3 + 2] / count[i], 0, rnd(), rnd(), rnd(), 0], i * 8);

  // A vertex belongs to one piece; where borders meet the others get a copy.
  const nv = p.length / 3, owner = new Int32Array(nv).fill(-1), indices = new Uint32Array(idx.length);
  const extra: number[] = [], extraPiece: number[] = [], copies = new Map<number, number>();
  for (let i = 0; i < idx.length; i++) {
    const v = idx[i], q = of[(i / 3) | 0];
    if (owner[v] < 0) owner[v] = q;
    if (owner[v] === q) { indices[i] = v; continue; }
    const key = v * pieces + q;
    let c = copies.get(key);
    if (c === undefined) { c = nv + extra.length; copies.set(key, c); extra.push(v); extraPiece.push(q); }
    indices[i] = c;
  }
  const piece = new Uint16Array(nv + extra.length);
  for (let v = 0; v < nv; v++) piece[v] = Math.max(0, owner[v]);
  piece.set(extraPiece, nv);
  return { seed, pieces, extra: Uint32Array.from(extra), piece, indices, data, wire: wireOf(m, of, pieces) };
}

/** The edges of the triangles. A dense model gets a coarser net, or its wire would be a solid shape. */
function wireOf(m: Pick<ModelMesh, 'positions' | 'normals' | 'indices'>, of: Uint16Array, pieces: number): ModelCut['wire'] {
  const { positions: p, normals: nr, indices: idx } = m;
  const R = idx.length / 3 > 6000 ? 17 : 8000, side = 2 * R + 2;
  // Corners in the same cell become one point, the same for every piece, so the net has no gaps while the model is whole.
  const cells = new Map<number, number>(), nodes = new Map<number, number>(), pos: number[] = [], nor: number[] = [], num: number[] = [], at: number[] = [], own: number[] = [];
  const nodeOf = (v: number, q: number) => {
    const x = Math.round(p[v * 3] * R) + R, y = Math.round(p[v * 3 + 1] * R) + R, z = Math.round(p[v * 3 + 2] * R) + R;
    const cell = (x * side + y) * side + z;
    let c = cells.get(cell);
    if (c === undefined) { cells.set(cell, c = num.length); pos.push(0, 0, 0); nor.push(0, 0, 0); num.push(0); }
    for (let k = 0; k < 3; k++) { pos[c * 3 + k] += p[v * 3 + k]; nor[c * 3 + k] += nr[v * 4 + k]; }
    num[c]++;
    let node = nodes.get(c * pieces + q);
    if (node === undefined) { nodes.set(c * pieces + q, node = at.length); at.push(c); own.push(q); }
    return node;
  };
  const edges = new Set<number>(), BIG = 2 ** 26;
  for (let t = 0; t < idx.length; t += 3) {
    const a = nodeOf(idx[t], of[t / 3]), b = nodeOf(idx[t + 1], of[t / 3]), c = nodeOf(idx[t + 2], of[t / 3]);
    if (a !== b) edges.add(Math.min(a, b) * BIG + Math.max(a, b));
    if (b !== c) edges.add(Math.min(b, c) * BIG + Math.max(b, c));
    if (c !== a) edges.add(Math.min(c, a) * BIG + Math.max(c, a));
  }
  const lines = new Float32Array(edges.size * 9), piece = new Uint16Array(edges.size);
  let i = 0;
  for (const e of edges) {
    const from = Math.floor(e / BIG), a = at[from], b = at[e % BIG];
    const x = nor[a * 3] + nor[b * 3], y = nor[a * 3 + 1] + nor[b * 3 + 1], z = nor[a * 3 + 2] + nor[b * 3 + 2], l = Math.hypot(x, y, z) || 1;
    for (let k = 0; k < 3; k++) { lines[i * 9 + k] = pos[a * 3 + k] / num[a]; lines[i * 9 + 3 + k] = pos[b * 3 + k] / num[b]; }
    lines.set([x / l, y / l, z / l], i * 9 + 6);
    piece[i++] = own[from];
  }
  return { lines, piece };
}
