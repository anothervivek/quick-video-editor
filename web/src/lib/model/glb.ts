// Reads a .glb (glTF 2.0 in one file) into one mesh: every primitive of the
// scene in place, centered, radius 1. Pure, so it runs in the worker and in tests.

export interface ModelGroup {
  start: number; // first index
  count: number;
  image: number; // into images, -1 = none
  alpha: 'opaque' | 'mask' | 'blend';
  cutoff: number;
}
export interface ModelImage { mime: string; data: Uint8Array; wrapS: number; wrapT: number }
export interface ModelMesh {
  positions: Float32Array; // 3 per vertex
  normals: Int16Array; // 4 per vertex, normalized (the 4th is padding)
  uvs: Float32Array; // 2 per vertex, v down
  colors: Uint8Array; // 4 per vertex: material color x vertex color, sRGB
  indices: Uint32Array; // triangles
  groups: ModelGroup[];
  images: ModelImage[];
  /** Named objects of the file: runs of `indices`, with the names of what they are in. */
  parts: { names: string[]; start: number; count: number }[];
  /** A place in the file times `scale` after taking away `center` is a place here. */
  center: number[]; scale: number;
}

export class ModelError extends Error {}
const fail = (m: string): never => { throw new ModelError(m); };

const MAX_TRIANGLES = 8e6;
/** Scans without normals are smooth; a model with fewer triangles than this keeps its flat faces. */
const SMOOTH_FROM = 5000;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type Mat = ArrayLike<number>; // 4x4, column by column

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: Mat, b: Mat): number[] {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function nodeMatrix(n: Json): Mat {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1], [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

const SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES: Record<number, { array: any; norm: number }> = {
  5120: { array: Int8Array, norm: 127 }, 5121: { array: Uint8Array, norm: 255 }, 5122: { array: Int16Array, norm: 32767 },
  5123: { array: Uint16Array, norm: 65535 }, 5125: { array: Uint32Array, norm: 1 }, 5126: { array: Float32Array, norm: 1 },
};
const COMPRESSED: Record<string, string> = {
  KHR_draco_mesh_compression: 'Draco', EXT_meshopt_compression: 'meshopt', KHR_meshopt_compression: 'meshopt',
};

/** The two chunks of the file. */
export function glbChunks(buf: ArrayBuffer): { json: Json; bin: Uint8Array } {
  const d = new DataView(buf);
  if (buf.byteLength < 20 || d.getUint32(0, true) !== 0x46546c67) fail('This is not a .glb file');
  if (d.getUint32(4, true) !== 2) fail('This .glb is an old version (glTF 1). Save it again as glTF 2.0');
  let json: Json = null, bin = new Uint8Array(0);
  for (let at = 12; at + 8 <= buf.byteLength;) {
    const len = d.getUint32(at, true), type = d.getUint32(at + 4, true);
    if (at + 8 + len > buf.byteLength) fail('The file is cut off');
    const data = new Uint8Array(buf, at + 8, len);
    if (type === 0x4e4f534a && !json) { try { json = JSON.parse(new TextDecoder().decode(data)); } catch { fail('The file is damaged'); } }
    else if (type === 0x004e4942 && !bin.length) bin = data;
    at += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) fail('The file is damaged');
  return { json, bin };
}

/** The model of a .glb as one mesh. Throws ModelError with words for the user. */
export function parseGlb(buf: ArrayBuffer): ModelMesh {
  const { json: g, bin } = glbChunks(buf);
  for (const e of g.extensionsRequired ?? []) if (COMPRESSED[e]) fail(`This model is packed with ${COMPRESSED[e]}, which isn't supported. Export it without compression`);

  // ---- raw data
  const buffers = new Map<number, Uint8Array>();
  const bufferOf = (i: number): Uint8Array => {
    let b = buffers.get(i);
    if (!b) {
      const uri: string | undefined = g.buffers?.[i]?.uri;
      if (uri === undefined) b = bin;
      else if (uri.startsWith('data:')) b = fromDataUri(uri).data;
      else fail('This model keeps parts in other files. Save it as one .glb');
      buffers.set(i, b!);
    }
    return b!;
  };
  const viewOf = (i: number): { data: Uint8Array; stride: number } => {
    const v = g.bufferViews?.[i], b = v && bufferOf(v.buffer ?? 0);
    if (!v || (v.byteOffset ?? 0) + v.byteLength > b.length) fail('The file is damaged');
    return { data: b.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), stride: v.byteStride ?? 0 };
  };
  const readRaw = (view: number, offset: number, type: number, n: number, count: number, stride = 0) => {
    const T = TYPES[type];
    if (!T || !n) fail('The file is damaged');
    const { data, stride: vs } = viewOf(view), size = T.array.BYTES_PER_ELEMENT, step = stride || vs || n * size;
    if (count && offset + step * (count - 1) + n * size > data.length) fail('The file is damaged');
    let at = data.byteOffset + offset, from: ArrayBufferLike = data.buffer;
    // Not on a whole element: work on a copy that is.
    if (at % size || step % size) { from = data.slice(offset, offset + step * count).buffer; at = 0; }
    if (step === n * size) return new T.array(from, at, n * count);
    const out = new T.array(n * count);
    if (step % size === 0) {
      const src = new T.array(from, at, count ? (step / size) * (count - 1) + n : 0), s = step / size;
      for (let i = 0, k = 0; i < count; i++) for (let c = 0; c < n; c++) out[k++] = src[i * s + c];
    } else {
      const dst = new Uint8Array(out.buffer), src = new Uint8Array(from, at);
      for (let i = 0; i < count; i++) dst.set(src.subarray(i * step, i * step + n * size), i * n * size);
    }
    return out;
  };
  /** An accessor's numbers. Whole numbers are turned into 0..1 / -1..1 when the file says so. */
  const read = (i: number): { data: Float32Array | Uint32Array | Uint16Array | Uint8Array; n: number; count: number } => {
    const a = g.accessors?.[i];
    if (!a) fail('The file is damaged');
    const n = SIZES[a.type], T = TYPES[a.componentType];
    let data = a.bufferView === undefined ? new T.array(n * a.count) : readRaw(a.bufferView, a.byteOffset ?? 0, a.componentType, n, a.count);
    if (a.sparse) {
      const s = a.sparse;
      const at = readRaw(s.indices.bufferView, s.indices.byteOffset ?? 0, s.indices.componentType, 1, s.count);
      const v = readRaw(s.values.bufferView, s.values.byteOffset ?? 0, a.componentType, n, s.count);
      data = data.slice();
      for (let k = 0; k < s.count; k++) for (let c = 0; c < n; c++) data[at[k] * n + c] = v[k * n + c];
    }
    if (a.normalized && T.norm > 1) {
      const f = new Float32Array(data.length);
      for (let k = 0; k < f.length; k++) f[k] = Math.max(-1, data[k] / T.norm);
      data = f;
    }
    return { data, n, count: a.count };
  };

  // ---- pictures and materials
  const images: ModelImage[] = [], imageAt = new Map<string, number>();
  const imageOf = (texture: number): number => {
    const t = g.textures?.[texture];
    const src: number | undefined = t?.source ?? t?.extensions?.EXT_texture_webp?.source ?? t?.extensions?.EXT_texture_avif?.source;
    const im = src === undefined ? null : g.images?.[src];
    if (!im) return -1;
    const s = g.samplers?.[t.sampler] ?? {}, key = `${src} ${s.wrapS} ${s.wrapT}`;
    if (!imageAt.has(key)) {
      let got: { mime: string; data: Uint8Array } | null = null;
      if (im.bufferView !== undefined) got = { mime: im.mimeType ?? '', data: viewOf(im.bufferView).data.slice() };
      else if (String(im.uri).startsWith('data:')) got = fromDataUri(im.uri);
      if (!got) return -1;
      imageAt.set(key, images.push({ ...got, wrapS: s.wrapS ?? 10497, wrapT: s.wrapT ?? 10497 }) - 1);
    }
    return imageAt.get(key)!;
  };
  const materialOf = (i: number | undefined) => {
    const m = i === undefined ? {} : g.materials?.[i] ?? {};
    const old = m.extensions?.KHR_materials_pbrSpecularGlossiness, pbr = m.pbrMetallicRoughness ?? {};
    const tex = old?.diffuseTexture ?? pbr.baseColorTexture, tr = tex?.extensions?.KHR_texture_transform;
    return {
      color: (old?.diffuseFactor ?? pbr.baseColorFactor ?? [1, 1, 1, 1]) as number[],
      image: tex ? imageOf(tex.index) : -1, uv: (tr?.texCoord ?? tex?.texCoord ?? 0) as number, tr,
      alpha: (m.alphaMode === 'BLEND' ? 'blend' : m.alphaMode === 'MASK' ? 'mask' : 'opaque') as ModelGroup['alpha'], cutoff: (m.alphaCutoff ?? 0.5) as number,
    };
  };

  // ---- the scene: every mesh with its place
  const world = new Map<number, Mat>(), placed: { mesh: number; node: number; skin?: number; names: string[] }[] = [];
  const nodes: Json[] = g.nodes ?? [];
  const walk = (i: number, parent: Mat, above: string[]) => {
    const n = nodes[i];
    if (!n || world.has(i)) return;
    const m = mul(parent, nodeMatrix(n));
    world.set(i, m);
    const names = typeof n.name === 'string' && n.name ? [...above, n.name] : above;
    if (n.mesh !== undefined) placed.push({ mesh: n.mesh, node: i, skin: n.skin, names });
    for (const c of n.children ?? []) walk(c, m, names);
  };
  const scene = g.scenes?.[g.scene ?? 0];
  if (scene) for (const i of scene.nodes ?? []) walk(i, IDENTITY, []);
  else nodes.forEach((_, i) => walk(i, IDENTITY, []));

  interface Part { pos: Float32Array; nor: Float32Array; uv: Float32Array; col: Uint8Array; idx: Uint32Array; image: number; alpha: ModelGroup['alpha']; cutoff: number; names: string[] }
  const parts: Part[] = [];
  let triangles = 0;
  for (const { mesh, node, skin, names } of placed) {
    for (const prim of g.meshes?.[mesh]?.primitives ?? []) {
      if (prim.extensions) for (const e of Object.keys(prim.extensions)) if (COMPRESSED[e]) fail(`This model is packed with ${COMPRESSED[e]}, which isn't supported. Export it without compression`);
      const mode = prim.mode ?? 4, at = prim.attributes ?? {};
      if (mode < 4 || at.POSITION === undefined) continue; // points and lines
      const P = read(at.POSITION), count = P.count;
      let idx = toTriangles(prim.indices === undefined ? null : read(prim.indices).data, count, mode);
      if (!idx.length) continue;
      for (let i = 0; i < idx.length; i++) if (idx[i] >= count) fail('The file is damaged');
      triangles += idx.length / 3;
      if (triangles > MAX_TRIANGLES) fail('This model has too much detail (over 8 million triangles)');
      const N = at.NORMAL !== undefined ? read(at.NORMAL) : null;
      const mat = materialOf(prim.material), M = world.get(node)!;
      let pos = new Float32Array(count * 3), nor: Float32Array | null = N && N.count === count ? new Float32Array(count * 3) : null;
      const S = skin !== undefined && at.JOINTS_0 !== undefined && at.WEIGHTS_0 !== undefined ? g.skins?.[skin] : null;
      if (S) {
        // Rigged models rest where their bones are, not where their node is.
        const inv = S.inverseBindMatrices !== undefined ? read(S.inverseBindMatrices).data : null;
        const bones = (S.joints as number[]).map((j, k) => mul(world.get(j) ?? IDENTITY, inv ? inv.subarray(k * 16, k * 16 + 16) : IDENTITY));
        const J = read(at.JOINTS_0).data, W = read(at.WEIGHTS_0).data, B = new Float32Array(16);
        for (let i = 0; i < count; i++) {
          B.fill(0);
          let sum = 0;
          for (let k = 0; k < 4; k++) {
            const w = W[i * 4 + k], b = bones[J[i * 4 + k]];
            if (!w || !b) continue;
            sum += w;
            for (let q = 0; q < 16; q++) B[q] += w * b[q];
          }
          if (sum) for (let q = 0; q < 16; q++) B[q] /= sum; else B.set(M as number[]);
          place(B, P.data, pos, i, i + 1);
          if (nor) turn(B, N!.data, nor, i, i + 1);
        }
      } else {
        place(M, P.data, pos, 0, count);
        if (nor) turn(M, N!.data, nor, 0, count);
      }
      let uv = new Float32Array(count * 2), col = new Uint8Array(count * 4);
      const U = at[`TEXCOORD_${mat.uv}`];
      if (mat.image >= 0 && U !== undefined) {
        const u = read(U).data;
        if (u.length === uv.length) uv.set(u);
        if (mat.tr) {
          const [ox, oy] = mat.tr.offset ?? [0, 0], [sx, sy] = mat.tr.scale ?? [1, 1], r = mat.tr.rotation ?? 0, c = Math.cos(r), s = Math.sin(r);
          for (let i = 0; i < uv.length; i += 2) { const x = uv[i] * sx, y = uv[i + 1] * sy; uv[i] = c * x + s * y + ox; uv[i + 1] = -s * x + c * y + oy; }
        }
      }
      const C = at.COLOR_0 !== undefined ? read(at.COLOR_0) : null, one = [0, 1, 2, 3].map((k) => toByte(mat.color[k] ?? 1, k));
      for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) col[i * 4 + k] = C && k < C.n ? toByte((mat.color[k] ?? 1) * C.data[i * C.n + k], k) : one[k];

      if (!nor && idx.length / 3 >= SMOOTH_FROM) nor = smoothNormals(pos, idx);
      if (!nor) {
        // Flat faces: every triangle gets its own corners.
        const p = new Float32Array(idx.length * 3), u = new Float32Array(idx.length * 2), c = new Uint8Array(idx.length * 4);
        idx.forEach((v, i) => { for (let k = 0; k < 3; k++) p[i * 3 + k] = pos[v * 3 + k]; for (let k = 0; k < 2; k++) u[i * 2 + k] = uv[v * 2 + k]; for (let k = 0; k < 4; k++) c[i * 4 + k] = col[v * 4 + k]; });
        idx = idx.map((_, i) => i);
        pos = p; uv = u; col = c;
        nor = smoothNormals(pos, idx);
      }
      parts.push({ pos, nor, uv, col, idx, image: mat.image, alpha: mat.alpha, cutoff: mat.cutoff, names });
    }
  }
  if (!parts.length) fail('There is no 3D shape in this file');

  // ---- one mesh, parts with the same picture together, see-through ones last
  const rank = { opaque: 0, mask: 1, blend: 2 };
  parts.sort((a, b) => rank[a.alpha] - rank[b.alpha] || a.image - b.image || a.cutoff - b.cutoff);
  const nv = parts.reduce((n, p) => n + p.pos.length / 3, 0);
  let out: ModelMesh = {
    positions: new Float32Array(nv * 3), normals: new Int16Array(nv * 4), uvs: new Float32Array(nv * 2), colors: new Uint8Array(nv * 4),
    indices: new Uint32Array(triangles * 3), groups: [], images, parts: [], center: [0, 0, 0], scale: 1,
  };
  let v = 0, at = 0;
  for (const p of parts) {
    out.positions.set(p.pos, v * 3);
    out.uvs.set(p.uv, v * 2);
    out.colors.set(p.col, v * 4);
    packNormals(p.nor, out.normals, v);
    for (let i = 0; i < p.idx.length; i++) out.indices[at + i] = p.idx[i] + v;
    const last = out.groups[out.groups.length - 1];
    if (last && last.image === p.image && last.alpha === p.alpha && last.cutoff === p.cutoff) last.count += p.idx.length;
    else out.groups.push({ start: at, count: p.idx.length, image: p.image, alpha: p.alpha, cutoff: p.cutoff });
    const run = out.parts[out.parts.length - 1];
    if (run && run.names === p.names && run.start + run.count === at) run.count += p.idx.length;
    else if (p.names.length) out.parts.push({ names: p.names, start: at, count: p.idx.length });
    v += p.pos.length / 3;
    at += p.idx.length;
  }
  Object.assign(out, normalizeSize(out.positions, out.indices));
  out = refine(out);
  return out;
}

function fromDataUri(uri: string): { mime: string; data: Uint8Array } {
  const m = /^data:([^;,]*)(;base64)?,/.exec(uri);
  const body = uri.slice(m?.[0].length ?? 0), s = m?.[2] ? atob(body) : decodeURIComponent(body);
  return { mime: m?.[1] ?? '', data: Uint8Array.from(s, (c) => c.charCodeAt(0)) };
}

/** Linear light -> an sRGB byte (alpha stays as it is). */
function toByte(x: number, k: number): number {
  x = Math.min(1, Math.max(0, x));
  return Math.round(255 * (k === 3 ? x : x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055));
}

/** Strips and fans as plain triangles. */
function toTriangles(src: ArrayLike<number> | null, count: number, mode: number): Uint32Array {
  const n = src ? src.length : count, get = (i: number) => (src ? src[i] : i);
  if (mode === 4) {
    const out = new Uint32Array(n - (n % 3));
    for (let i = 0; i < out.length; i++) out[i] = get(i);
    return out;
  }
  const out = new Uint32Array(Math.max(0, n - 2) * 3);
  for (let i = 0; i + 2 < n; i++) out.set(mode === 6 ? [get(0), get(i + 1), get(i + 2)] : i % 2 ? [get(i + 1), get(i), get(i + 2)] : [get(i), get(i + 1), get(i + 2)], i * 3);
  return out;
}

function place(m: Mat, src: ArrayLike<number>, dst: Float32Array, from: number, to: number) {
  for (let i = from * 3; i < to * 3; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    dst[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    dst[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    dst[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
}
/** Normals turn with the cofactors of the matrix, so uneven scaling keeps them upright. */
function turn(m: Mat, src: ArrayLike<number>, dst: Float32Array, from: number, to: number) {
  const [a, b, c, , d, e, f, , g, h, i] = Array.from(m);
  const k = [e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d];
  const s = a * k[0] + b * k[1] + c * k[2] < 0 ? -1 : 1;
  for (let q = from * 3; q < to * 3; q += 3) {
    const x = src[q], y = src[q + 1], z = src[q + 2];
    dst[q] = s * (k[0] * x + k[3] * y + k[6] * z);
    dst[q + 1] = s * (k[1] * x + k[4] * y + k[7] * z);
    dst[q + 2] = s * (k[2] * x + k[5] * y + k[8] * z);
  }
}

/** Normals from the triangles, big ones counting more. */
export function smoothNormals(pos: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(pos.length);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    for (const v of [a, b, c]) { n[v] += x; n[v + 1] += y; n[v + 2] += z; }
  }
  return n;
}

function packNormals(src: Float32Array, dst: Int16Array, at: number) {
  for (let i = 0, k = at * 4; i < src.length; i += 3, k += 4) {
    const l = Math.hypot(src[i], src[i + 1], src[i + 2]);
    const s = l > 0 ? 32767 / l : 0;
    dst[k] = src[i] * s; dst[k + 1] = src[i + 1] * s; dst[k + 2] = src[i + 2] * s;
  }
}

/** Center on 0 and scale so the furthest corner is 1 away. Only corners that triangles use count. */
function normalizeSize(p: Float32Array, idx: Uint32Array): { center: number[]; scale: number } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < idx.length; i++) for (let k = 0; k < 3; k++) { const x = p[idx[i] * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  const c = lo.map((l, k) => (l + hi[k]) / 2);
  let r = 0;
  for (let i = 0; i < idx.length; i++) { const v = idx[i] * 3; r = Math.max(r, (p[v] - c[0]) ** 2 + (p[v + 1] - c[1]) ** 2 + (p[v + 2] - c[2]) ** 2); }
  if (!Number.isFinite(r) || r <= 0) fail('There is no 3D shape in this file');
  const s = 1 / Math.sqrt(r);
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) p[i + k] = (p[i + k] - c[k]) * s;
  return { center: c, scale: s };
}

/**
 * A model of few big triangles (a cube, a logo) gets them divided, all into the
 * same number of parts, so it can break into proper pieces. The shape stays the same.
 */
export function refine(m: ModelMesh, side = 0.12, max = 60_000): ModelMesh {
  const { positions: p, indices: idx } = m, tris = idx.length / 3;
  let long = 0;
  for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = idx[i + k] * 3, b = idx[i + ((k + 1) % 3)] * 3;
    long = Math.max(long, Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]));
  }
  const n = Math.min(Math.ceil(long / side), Math.floor(Math.sqrt(max / tris)));
  if (n < 2) return m;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [], out = new Uint32Array(tris * n * n * 3);
  const made = new Map<string, number>();
  const lower = (a: number, b: number) => { for (let k = 0; k < 3; k++) { const d = p[a * 3 + k] - p[b * 3 + k]; if (d) return d < 0; } return a < b; };
  const mix = (vs: number[], ws: number[]) => {
    for (const [src, dst, w] of [[p, pos, 3], [m.normals, nor, 4], [m.uvs, uv, 2], [m.colors, col, 4]] as const) {
      for (let k = 0; k < w; k++) dst.push(vs.reduce((s, v, i) => s + ws[i] * src[v * w + k], 0));
    }
    return pos.length / 3 - 1;
  };
  let at = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    // Points on an edge are worked out from its lower end, so two triangles that share it agree to the last bit.
    const point = (i: number, j: number): number => {
      const w = [n - i - j, i, j], on = [a, b, c].map((v, k) => ({ v, w: w[k] })).filter((x) => x.w).sort((x, y) => (lower(x.v, y.v) ? -1 : 1));
      const key = on.length === 3 ? `${t} ${i} ${j}` : on.map((x) => `${x.v}:${x.w}`).join();
      let v = made.get(key);
      if (v === undefined) made.set(key, v = mix(on.map((x) => x.v), on.map((x) => x.w / n)));
      return v;
    };
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
      out.set([point(i, j), point(i + 1, j), point(i, j + 1)], at); at += 3;
      if (i + j < n - 1) { out.set([point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)], at); at += 3; }
    }
  }
  return {
    positions: Float32Array.from(pos), normals: Int16Array.from(nor), uvs: Float32Array.from(uv), colors: Uint8Array.from(col, Math.round), indices: out,
    groups: m.groups.map((q) => ({ ...q, start: q.start * n * n, count: q.count * n * n })), images: m.images,
    parts: m.parts.map((q) => ({ ...q, start: q.start * n * n, count: q.count * n * n })), center: m.center, scale: m.scale,
  };
}
