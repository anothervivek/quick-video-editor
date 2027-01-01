// Makes tiny .glb files for the 3D tests (unit and e2e): a cube with a colored
// face each, or any mesh and JSON.

/** A .glb from its JSON and binary part. */
export function packGlb(json, bin = Buffer.alloc(0), { version = 2 } = {}) {
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(Buffer.from(bin), 0);
  const chunk = (type, d) => { const h = Buffer.alloc(8); h.writeUInt32LE(d.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, d]); };
  const body = Buffer.concat([chunk('JSON', j), ...(b.length ? [chunk('BIN\0', b)] : [])]);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1'); head.writeUInt32LE(version, 4); head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}

export const COLORS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1]];
/** A cube, one mesh part and material a side: +z red, -z green, +x blue, -x yellow, +y cyan, -y magenta. */
export function cubeGlb({ normals = true, node = {}, edit } = {}) {
  const S = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  const parts = [], views = [], accessors = [], primitives = [];
  let at = 0;
  const put = (arr, type, componentType, extra = {}) => {
    const b = Buffer.from(arr.buffer);
    views.push({ buffer: 0, byteOffset: at, byteLength: b.length });
    accessors.push({ bufferView: views.length - 1, componentType, type, count: arr.length / { SCALAR: 1, VEC3: 3 }[type], ...extra });
    parts.push(b, Buffer.alloc((4 - (b.length % 4)) % 4)); at += b.length + ((4 - (b.length % 4)) % 4);
    return accessors.length - 1;
  };
  S.forEach((n, i) => {
    const u = [n[1], n[2], n[0]], v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const p = [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([a, b]) => n.map((x, k) => x + a * u[k] + b * v[k]));
    primitives.push({
      attributes: { POSITION: put(Float32Array.from(p), 'VEC3', 5126), ...(normals ? { NORMAL: put(Float32Array.from([n, n, n, n].flat()), 'VEC3', 5126) } : {}) },
      indices: put(Uint16Array.from([0, 1, 2, 0, 2, 3]), 'SCALAR', 5123), material: i,
    });
  });
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, ...node }], meshes: [{ primitives }],
    materials: COLORS.map((c) => ({ pbrMetallicRoughness: { baseColorFactor: [...c, 1] } })), accessors, bufferViews: views, buffers: [{ byteLength: at }],
  };
  edit?.(json);
  return packGlb(json, Buffer.concat(parts));
}
