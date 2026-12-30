// Cuts a mesh into rigid pieces that can fly apart, and makes the lines of the
// wire look. The same seed always gives the same pieces. Pure.

import type { ModelPart, ModelPieces, PartBox } from '../project';
import type { ModelMesh } from './glb';

export interface ModelCut {
  seed: number;
  pieces: number;
  /** Corners two pieces share are doubled: the mesh's vertex each added one copies. */
  extra: Uint32Array;
  /** Piece of every vertex, the added ones after the mesh's own. */
  piece: Uint16Array;
  /** How far every vertex is from the border of its piece: nearest other seed - own seed, below 0 past the border (not for a list on a dense mesh). */
  edge: Float32Array;
  indices: Uint32Array; // the mesh's triangles in the same order
  /** 1, or the size of a file unit in radii when the pieces came from a list: how far they fly at break 1. */
  unit: number;
  /** 12 numbers a piece: center xyz, 1 = in the bent part, random xyz (0..1), 1 = has a way, way xyz, 0. */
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

type Cuttable = Pick<ModelMesh, 'positions' | 'normals' | 'indices'> & Partial<Pick<ModelMesh, 'parts' | 'center' | 'scale'>>;
/** What the cut follows besides the seed. */
export interface CutHow { part?: ModelPart; pieces?: ModelPieces }

const inBox = (b: PartBox, x: number, y: number, z: number) =>
  x >= (b.x0 ?? -Infinity) && x <= (b.x1 ?? Infinity) && y >= (b.y0 ?? -Infinity) && z >= (b.z0 ?? -Infinity) && z <= (b.z1 ?? Infinity)
  && y <= (b.y1 ?? Infinity) + (b.tilt ?? 0) * (z - (b.z0 ?? 0));

/** 1 for every triangle in the part. */
function partOf(m: Cuttable, mid: Float32Array, part?: ModelPart): Uint8Array {
  const out = new Uint8Array(mid.length / 3), boxes = part?.boxes ?? [], names = new Set(part?.names);
  if (boxes.length) for (let t = 0; t < out.length; t++) if (boxes.some((b) => inBox(b, mid[t * 3], mid[t * 3 + 1], mid[t * 3 + 2]))) out[t] = 1;
  if (names.size) for (const p of m.parts ?? []) if (p.names.some((n) => names.has(n))) out.fill(1, p.start / 3, (p.start + p.count) / 3);
  return out;
}

export const MOST_SEEDS = 2000;
const three = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6);
/** A list of pieces as it comes from a file or a tool, checked. Says what is wrong. */
export function readPieces(v: unknown): ModelPieces {
  const no = (m: string): never => { throw new Error(m); };
  const o = v as { seeds?: unknown; pieces?: unknown } | null;
  if (!o || !Array.isArray(o.seeds) || !o.seeds.length || !o.seeds.every(three)) return no('A list of pieces needs "seeds": points as [x, y, z]');
  if (o.seeds.length > MOST_SEEDS) no(`At most ${MOST_SEEDS} pieces`);
  const seeds = o.seeds as number[][];
  if (o.pieces === undefined) return { seeds };
  if (!Array.isArray(o.pieces) || o.pieces.length > 2 * MOST_SEEDS) return no('"pieces" is not a list');
  return {
    seeds,
    pieces: o.pieces.map((p: Record<string, unknown>, i) => {
      if (!p || !Number.isInteger(p.seed) || !seeds[p.seed as number]) no(`Piece ${i} needs "seed": the number of a seed, from 0`);
      const get = (...keys: string[]) => { const k = keys.find((q) => p[q] !== undefined); if (k && !three(p[k])) no(`"${k}" of piece ${i} must be [x, y, z]`); return k && (p[k] as number[]); };
      const center = get('center', 'centre'), rand = get('rand'), dir = get('dir');
      return { seed: p.seed as number, ...(p.part || p.jaw ? { part: true } : {}), ...(center ? { center } : {}), ...(rand ? { rand } : {}), ...(dir ? { dir } : {}) };
    }),
  };
}

const GRID = 24, REACH = 1.1; // the wavy model fits in -1.1..1.1

export function cutMesh(m: Cuttable, seed: number, { part, pieces: list }: CutHow = {}, want = 260): ModelCut {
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
  const scale = m.scale ?? 1, mc = m.center ?? [0, 0, 0], here = (v: number[]) => v.map((x, k) => (x - mc[k]) * scale);
  // A list's waves and flight are in the file's units, unless those are far from the model's size (a file in mm).
  const unit = list && scale > 0.5 && scale < 2 ? scale : 1;
  const wavy = !list || unit === 1 ? wave : (x: number, y: number, z: number): [number, number, number] => {
    const w = wave(x / scale + mc[0], y / scale + mc[1], z / scale + mc[2]);
    return [(w[0] - mc[0]) * scale, (w[1] - mc[1]) * scale, (w[2] - mc[2]) * scale];
  };
  const n = list ? Math.min(MOST_SEEDS, list.seeds.length) : Math.max(1, Math.min(want, Math.floor(tris / 4)));
  const sites = new Float32Array(n * 3);
  if (list) for (let i = 0; i < n; i++) sites.set(here(list.seeds[i]), i * 3);
  else for (let i = 0; i < n; i++) {
    const at = rnd() * total;
    let lo = 0, hi = tris - 1;
    while (lo < hi) { const q = (lo + hi) >> 1; if (area[q] < at) lo = q + 1; else hi = q; }
    sites.set(mid.subarray(lo * 3, lo * 3 + 3), i * 3);
  }

  // Which spots can be the nearest one or the next inside each cell of a grid: asked only when a triangle lands there.
  const near: (Uint16Array | undefined)[] = new Array(GRID ** 3), size = (2 * REACH) / GRID;
  const nearOf = (x: number, y: number, z: number): Uint16Array => {
    const at = x + GRID * (y + GRID * z);
    let list = near[at];
    if (!list) {
      const c = [x, y, z].map((v) => (v + 0.5) * size - REACH), d = new Float32Array(n);
      let best = Infinity, next = Infinity;
      for (let i = 0; i < n; i++) {
        d[i] = Math.hypot(sites[i * 3] - c[0], sites[i * 3 + 1] - c[1], sites[i * 3 + 2] - c[2]);
        if (d[i] < best) { next = best; best = d[i]; } else if (d[i] < next) next = d[i];
      }
      const reach = next + size * 1.7321; // twice the half diagonal
      near[at] = list = Uint16Array.from([...d.keys()].filter((i) => d[i] <= reach));
    }
    return list;
  };
  const cell = (v: number) => Math.min(GRID - 1, Math.max(0, Math.floor((v + REACH) / size)));
  const of = new Uint16Array(tris), used = new Int32Array(n * 2).fill(-1), bent = partOf(m, mid, part), from: number[] = [];
  let pieces = 0;
  for (let t = 0; t < tris; t++) {
    const [x, y, z] = wavy(mid[t * 3], mid[t * 3 + 1], mid[t * 3 + 2]);
    let best = Infinity, site = 0;
    for (const i of nearOf(cell(x), cell(y), cell(z))) {
      const d = (sites[i * 3] - x) ** 2 + (sites[i * 3 + 1] - y) ** 2 + (sites[i * 3 + 2] - z) ** 2;
      if (d < best) { best = d; site = i; }
    }
    const at = site * 2 + bent[t]; // the bent part is cut off
    if (used[at] < 0) { used[at] = pieces++; from.push(at); }
    of[t] = used[at];
  }

  const data = new Float32Array(pieces * 12), count = new Float64Array(pieces), sum = new Float64Array(pieces * 3);
  for (let t = 0; t < tris; t++) { count[of[t]]++; for (let k = 0; k < 3; k++) sum[of[t] * 3 + k] += mid[t * 3 + k]; }
  const told = new Map(list?.pieces?.map((p) => [p.seed * 2 + (p.part ? 1 : 0), p]));
  for (let i = 0; i < pieces; i++) {
    const p = told.get(from[i]), c = p?.center ? here(p.center) : [0, 1, 2].map((k) => sum[i * 3 + k] / count[i]), r = [rnd(), rnd(), rnd()];
    data.set([...c, from[i] % 2, ...(p?.rand ?? r), p?.dir ? 1 : 0, ...(p?.dir ?? [0, 0, 0]), 0], i * 12);
  }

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
  // Past the border it counts down below 0, so the crack is an even line on big triangles. A dense model with its own
  // list keeps plain distances: a little broken up, like glowing cracks in a scan.
  const edge = new Float32Array(piece.length), fine = !!list && tris > 6000;
  for (let i = 0; i < edge.length; i++) {
    const v = (i < nv ? i : extra[i - nv]) * 3, own = from[piece[i]] >> 1, [x, y, z] = wavy(p[v], p[v + 1], p[v + 2]);
    const far = (s: number) => Math.hypot(sites[s * 3] - x, sites[s * 3 + 1] - y, sites[s * 3 + 2] - z);
    let next = 9; // one piece: no border
    for (const s of nearOf(cell(x), cell(y), cell(z))) if (s !== own) next = Math.min(next, far(s));
    edge[i] = fine ? Math.abs(next - far(own)) : next - far(own);
  }
  return { seed, pieces, extra: Uint32Array.from(extra), piece, edge, unit, indices, data, wire: wireOf(m, of, pieces) };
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
