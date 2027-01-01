// 3D models: reading .glb files, cutting them into pieces, and the server's check.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from './features-load.mjs';
import { cubeGlb, packGlb } from './fx-model-glb.mjs';
import { checkGlb } from '../../server/glb.js';

const { parseGlb, refine, cutMesh, readPieces, around, rotation, posesOf, project } = await load(`
  export * as project from './lib/project';
  export { parseGlb, refine } from './lib/model/glb'; export { cutMesh, readPieces } from './lib/model/chunks';
  export { around, rotation } from './lib/model/draw'; export { posesOf } from './lib/model3d';`);
const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const parse = (b) => parseGlb(ab(b));
const near = (a, b, e = 1e-4) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const area = (p, idx) => {
  let s = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [...p.subarray(idx[i + k] * 3, idx[i + k] * 3 + 3)]);
    const u = b.map((x, k) => x - a[k]), v = c.map((x, k) => x - a[k]);
    s += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return s;
};
const radius = (p) => { let r = 0; for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i], p[i + 1], p[i + 2])); return r; };

test('a cube: centered, radius 1, six colors, normals outwards', () => {
  const m = parse(cubeGlb({ node: { translation: [5, 6, 7], scale: [3, 3, 3] } }));
  near(radius(m.positions), 1);
  near(area(m.positions, m.indices), 6 * (2 / Math.sqrt(3)) ** 2, 1e-3);
  assert.equal(new Set(Array.from({ length: m.colors.length / 4 }, (_, i) => m.colors.subarray(i * 4, i * 4 + 4).join())).size, 6);
  assert.equal(m.groups.length, 1, 'sides without a picture are one draw');
  for (let i = 0; i < m.positions.length / 3; i++) {
    const n = m.normals.subarray(i * 4, i * 4 + 3), p = m.positions.subarray(i * 3, i * 3 + 3);
    assert.ok(n[0] * p[0] + n[1] * p[1] + n[2] * p[2] > 0);
  }
});

test('missing normals are made, flat for a small model', () => {
  const a = parse(cubeGlb()), b = parse(cubeGlb({ normals: false }));
  near(area(b.positions, b.indices), area(a.positions, a.indices), 1e-3);
  for (let i = 0; i < b.normals.length; i += 4) assert.equal([...b.normals.subarray(i, i + 3)].filter((x) => Math.abs(x) > 32000).length, 1);
});

test('nodes: turned and unevenly scaled parents, a mesh used twice, mirrored', () => {
  const h = Math.SQRT1_2;
  const m = parse(cubeGlb({ edit: (g) => { g.nodes = [{ children: [1, 2], rotation: [0, h, 0, h] }, { mesh: 0, translation: [4, 0, 0] }, { mesh: 0, translation: [-4, 0, 0], scale: [-1, 1, 1] }]; } }));
  // Side by side along x, then a quarter turn: long along z.
  const size = [0, 1, 2].map((k) => { let lo = 9, hi = -9; for (let i = k; i < m.positions.length; i += 3) { lo = Math.min(lo, m.positions[i]); hi = Math.max(hi, m.positions[i]); } return hi - lo; });
  near(size[2] / size[0], 5, 1e-3); near(size[1] / size[0], 1, 1e-3);
});

test('strided, sparse and strip data', () => {
  // One quad as a strip; positions every 16 bytes; a sparse accessor lifts one corner.
  const bin = Buffer.alloc(4 * 16 + 4 + 12), P = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 0]];
  P.forEach((p, i) => p.forEach((x, k) => bin.writeFloatLE(x, i * 16 + k * 4)));
  bin.writeUInt16LE(3, 64); [1, 1, 0].forEach((x, k) => bin.writeFloatLE(x, 68 + k * 4));
  const m = parse(packGlb({
    asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ mode: 5, attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 4, sparse: { count: 1, indices: { bufferView: 1, componentType: 5123 }, values: { bufferView: 2 } } }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 64, byteStride: 16 }, { buffer: 0, byteOffset: 64, byteLength: 4 }, { buffer: 0, byteOffset: 68, byteLength: 12 }], buffers: [{ byteLength: 80 }],
  }, bin));
  near(area(m.positions, m.indices), 2, 1e-3); // a square with half diagonal 1
});

test('what can’t be read says why', () => {
  assert.throws(() => parse(Buffer.from('nothing like a model at all')), /not a \.glb/);
  assert.throws(() => parse(packGlb({}, undefined, { version: 1 })), /glTF 1/);
  assert.throws(() => parse(cubeGlb().subarray(0, 700)), /cut off/);
  assert.throws(() => parse(cubeGlb({ edit: (g) => { g.extensionsRequired = ['KHR_draco_mesh_compression']; } })), /Draco/);
  assert.throws(() => parse(cubeGlb({ edit: (g) => { g.meshes[0].primitives[0].extensions = { EXT_meshopt_compression: {} }; } })), /meshopt/);
  assert.throws(() => parse(cubeGlb({ edit: (g) => { g.buffers[0].uri = 'part.bin'; } })), /other files/);
  assert.throws(() => parse(cubeGlb({ edit: (g) => { g.meshes[0].primitives = []; } })), /no 3D shape/);
  assert.throws(() => parse(cubeGlb({ edit: (g) => { g.accessors[0].count = 1e6; } })), /damaged/);
});

test('the server checks a file the same way', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-glb-')), file = path.join(dir, 'a.glb');
  const check = (b) => { fs.writeFileSync(file, b); return checkGlb(file, b.length); };
  try {
    assert.deepEqual(await check(cubeGlb()), { triangles: 12 });
    await assert.rejects(check(Buffer.from('nothing like a model at all')), /Not a \.glb/);
    await assert.rejects(check(cubeGlb().subarray(0, 900)), /cut off/);
    await assert.rejects(check(cubeGlb({ edit: (g) => { g.extensionsRequired = ['KHR_draco_mesh_compression']; } })), /Draco/);
    await assert.rejects(check(cubeGlb({ edit: (g) => { g.meshes = []; } })), /no 3D shape/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('dividing big triangles keeps the shape without cracks', () => {
  const m = parse(cubeGlb()), n = Math.sqrt(m.indices.length / 36);
  assert.ok(Number.isInteger(n) && n > 4, `each side is divided (${n})`);
  assert.equal(refine(m), m, 'fine enough already');
  // Closed: every edge is used by two triangles, comparing exact positions.
  const at = (v) => m.positions.subarray(v * 3, v * 3 + 3).join(), edges = new Map();
  for (let i = 0; i < m.indices.length; i += 3) for (let k = 0; k < 3; k++) {
    const e = [at(m.indices[i + k]), at(m.indices[i + ((k + 1) % 3)])].sort().join('|');
    edges.set(e, (edges.get(e) ?? 0) + 1);
  }
  assert.ok([...edges.values()].every((x) => x === 2));
});

test('pieces: same for the same seed, whole triangles, nothing lost', () => {
  const m = parse(cubeGlb()), a = cutMesh(m, 1), b = cutMesh(m, 1), c = cutMesh(m, 2);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.piece, c.piece);
  assert.ok(a.pieces >= 150 && a.pieces <= 400, `${a.pieces} pieces`);
  const from = (v) => (v < m.positions.length / 3 ? v : a.extra[v - m.positions.length / 3]);
  const seen = new Set();
  for (let i = 0; i < a.indices.length; i++) {
    assert.equal(from(a.indices[i]), m.indices[i], 'the same corner as before');
    assert.equal(a.piece[a.indices[i]], a.piece[a.indices[i - (i % 3)]], 'a triangle stays in one piece');
    seen.add(a.piece[a.indices[i]]);
  }
  assert.equal(seen.size, a.pieces);
  assert.equal(a.data.length, a.pieces * 12);
  // Pieces are lumps, not dust: their corners are near their middle.
  let far = 0;
  a.indices.forEach((v) => { const q = a.piece[v] * 12, p = from(v) * 3; far = Math.max(far, Math.hypot(...[0, 1, 2].map((k) => m.positions[p + k] - a.data[q + k]))); });
  assert.ok(far < 0.5, `a corner ${far} from its piece's middle`);
  assert.equal(a.wire.lines.length, a.wire.piece.length * 9);
  assert.ok(a.wire.piece.length > 100);
});

test('one triangle can be cut too', () => {
  const m = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Int16Array(12), indices: new Uint32Array([0, 1, 2]) };
  assert.equal(cutMesh(m, 5).pieces, 1);
});

test('a part to bend: in a box or a named object, cut off from the rest', () => {
  const m = parse(cubeGlb({ edit: (g) => { g.nodes = [{ name: 'Box', children: [1, 2] }, { name: 'Lid', mesh: 0, translation: [0, 2, 0] }, { name: 'Case', mesh: 0 }]; } }));
  assert.deepEqual(m.parts.map((p) => p.names), [['Box', 'Lid'], ['Box', 'Case']]);
  assert.equal(m.parts[1].start + m.parts[1].count, m.indices.length, 'the runs follow the divided triangles');
  // Which triangles (by the height of their middle) bend.
  const heights = (cut) => { const on = [], off = []; for (let i = 0; i < m.indices.length; i += 3) (cut.data[cut.piece[cut.indices[i]] * 12 + 3] ? on : off).push((m.positions[m.indices[i] * 3 + 1] + m.positions[m.indices[i + 1] * 3 + 1] + m.positions[m.indices[i + 2] * 3 + 1]) / 3); return [on, off]; };
  const [lid, rest] = heights(cutMesh(m, 1, { part: { names: ['Lid'] } }));
  assert.equal(lid.length, rest.length); assert.ok(Math.min(...lid) >= -1e-6 && Math.max(...rest) <= 1e-6);
  const [top, below] = heights(cutMesh(m, 1, { part: { boxes: [{ y0: 0.3 }] } }));
  assert.ok(top.length && below.length && Math.min(...top) >= 0.3 && Math.max(...below) < 0.3);
  assert.equal(heights(cutMesh(m, 1, { part: { names: ['Box'] } }))[1].length, 0, 'an object with everything in it');
  assert.equal(heights(cutMesh(m, 1))[0].length, 0);
  const tilted = cutMesh(m, 1, { part: { boxes: [{ y1: 0, z0: 0, tilt: 1 }] } }), flat = cutMesh(m, 1, { part: { boxes: [{ y1: 0, z0: 0 }] } });
  assert.ok(heights(tilted)[0].length > heights(flat)[0].length);
});

test('cracks: the distance to the border is 0 between two pieces', () => {
  const m = parse(cubeGlb()), c = cutMesh(m, 1), nv = m.positions.length / 3, by = new Map();
  assert.equal(c.edge.length, c.piece.length);
  assert.ok(c.edge.some((v) => v > 0.05));
  c.extra.forEach((v, i) => { if (!by.has(v)) by.set(v, [v]); by.get(v).push(nv + i); });
  // A corner two pieces share: inside one of them at most.
  for (const all of by.values()) assert.ok(all.filter((v) => c.edge[v] > 1e-6).length <= 1);
});

test('pieces from a list: in the file’s coordinates, or said what is wrong', () => {
  const m = parse(cubeGlb({ node: { translation: [5, 0, 0] } })), seeds = [[4, 0, 0], [6, 0, 0]];
  near(m.center[0], 5); near(m.scale, 1 / Math.sqrt(3));
  const list = readPieces({ about: 'x', seeds, pieces: [{ seed: 1, centre: [6, 0, 0], rand: [0.1, 0.2, 0.3], dir: [0, 1, 0] }] });
  const c = cutMesh(m, 1, { pieces: list });
  assert.equal(c.pieces, 2); near(c.unit, m.scale);
  const at = [0, 1].map((i) => [...c.data.subarray(i * 12, i * 12 + 12)]).sort((a, b) => b[0] - a[0]);
  near(at[0][0], m.scale); near(at[0][4], 0.1); near(at[0][6], 0.3); assert.deepEqual(at[0].slice(7, 11), [1, 0, 1, 0]);
  assert.equal(at[1][7], 0);
  assert.equal(readPieces({ seeds, pieces: [{ seed: 0, jaw: true }] }).pieces[0].part, true);
  for (const [v, m] of [[{}, /seeds/], [{ seeds: [[1, 2]] }, /seeds/], [{ seeds, pieces: [{ seed: 7 }] }, /seed/], [{ seeds, pieces: [{ seed: 0, rand: [1] }] }, /rand/], [null, /seeds/]]) assert.throws(() => readPieces(v), m);
});

test('bending turns around any line', () => {
  const r = around({ x: 2, y: 0, z: 0 }, 90); near(r[3 + 2], 1); near(r[3 + 1], 0); // up goes to the viewer
  assert.deepEqual([...around({ x: 0, y: 0, z: 0 }, 90)], [1, 0, 0, 0, 1, 0, 0, 0, 1]);
});

test('turning: yaw to the right, pitch forward, roll clockwise', () => {
  const at = (o, p) => { const m = rotation({ yaw: 0, pitch: 0, roll: 0, ...o }); return [0, 1, 2].map((r) => m[r] * p[0] + m[3 + r] * p[1] + m[6 + r] * p[2]); };
  near(at({ yaw: 90 }, [0, 0, 1])[0], 1);
  near(at({ pitch: 90 }, [0, 1, 0])[2], 1);
  near(at({ roll: 90 }, [0, 1, 0])[0], 1);
  near(at({ yaw: 90, roll: 90 }, [0, 0, 1])[1], -1);
});

test('motion blur: more moments for more movement, none when still', () => {
  const k = (b) => [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: b, ease: 'linear' }];
  const look = { yaw: 0, pitch: 0, roll: 0, dist: 3.6, fov: 35, material: 'chrome', break: 0, spin: 1, seed: 1, light: 100 };
  const clip = (kf, shutter = 0.5) => ({ kf, shutter, model: look });
  assert.equal(posesOf(look, clip({ 'model.yaw': k(360) }, 0), 0.5, 30).length, 1);
  assert.equal(posesOf(look, clip({}), 0.5, 30).length, 1);
  const slow = posesOf(look, clip({ 'model.yaw': k(90) }), 0.5, 30), fast = posesOf(look, clip({ 'model.yaw': k(720) }), 0.5, 30);
  assert.ok(slow.length > 1 && fast.length > slow.length && fast.length <= 24, `${slow.length} ${fast.length}`);
  near(fast.reduce((s, p) => s + p.yaw, 0) / fast.length, 360, 1e-6);
  near(fast.at(-1).yaw - fast[0].yaw, (720 * 0.5) / 30 * (1 - 1 / fast.length), 1e-6);
  // Numbers inside a field too, without touching the clip's look.
  const bent = { ...look, bend: 0 }, b = posesOf(bent, clip({ 'model.bend': k(900), 'model.innerAt.y': k(1) }), 0.5, 30);
  assert.ok(b.length > 1 && b[0].bend < b.at(-1).bend && b[0].innerAt.y < b.at(-1).innerAt.y);
  assert.equal(bent.bend, 0);
});

test('a project file with other names for the pieces (centre, jaw) opens as the tools would read it', (t) => {
  const { normalizeProject, newClip, newTrack, EMPTY_PROJECT, DEFAULT_MODEL } = project, tr = newTrack('media', EMPTY_PROJECT);
  const open = (pieces) => normalizeProject(JSON.parse(JSON.stringify({ ...EMPTY_PROJECT, tracks: [tr], clips: [newClip('model', tr.id, 0, 1, { id: 'm', media: 'x.glb', model: { ...DEFAULT_MODEL, break: 0.5, pieces } })] }))).clips[0].model;
  const seeds = [[1, 2, 3], [4, 5, 6]];
  const m = open({ about: 'x', seeds, pieces: [{ seed: 1, centre: [6, 0, 0], jaw: true }] });
  assert.deepEqual(m.pieces, readPieces({ seeds, pieces: [{ seed: 1, center: [6, 0, 0], part: true }] }));
  assert.deepEqual(open(m.pieces).pieces, m.pieces, 'saved and opened again: the same');
  const said = t.mock.method(console, 'warn', () => {});
  const bad = open({ seeds, pieces: [{ seed: 9 }] });
  assert.ok(!bad.pieces && bad.break === 0.5, 'only the list is left out');
  assert.equal(said.mock.callCount(), 1);
});
