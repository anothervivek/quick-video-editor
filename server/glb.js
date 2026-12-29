// A quick look at a .glb (binary glTF 2.0) before it goes into the library: the
// header, the chunks and whether the page can draw what is inside. The page
// reads the shapes themselves (web/src/lib/model/glb.ts).

import fs from 'node:fs';

const PACKED = { KHR_draco_mesh_compression: 'Draco', EXT_meshopt_compression: 'meshopt', KHR_meshopt_compression: 'meshopt' };
const MAX = 512 * 1024 * 1024;
const bad = (m) => { throw new Error(m); };

/** { triangles } of a .glb, or an error in words for the user. */
export async function checkGlb(file, size) {
  if (size > MAX) bad('This model is too big (over 512 MB)');
  const f = await fs.promises.open(file, 'r');
  try {
    const read = async (at, n) => { const b = Buffer.alloc(n); const { bytesRead } = await f.read(b, 0, n, at); return bytesRead === n ? b : bad('The file is cut off'); };
    const h = size >= 20 ? await read(0, 20) : bad('Not a .glb file');
    if (h.toString('latin1', 0, 4) !== 'glTF') bad('Not a .glb file');
    if (h.readUInt32LE(4) !== 2) bad('This .glb is an old version (glTF 1). Save it again as glTF 2.0');
    if (h.readUInt32LE(8) > size) bad('The file is cut off');
    const len = h.readUInt32LE(12);
    if (h.toString('latin1', 16, 20) !== 'JSON') bad('The file is damaged');
    if (20 + len > size) bad('The file is cut off');
    let g;
    try { g = JSON.parse((await read(20, len)).toString('utf8')); } catch (e) { bad(e.message === 'The file is cut off' ? e.message : 'The file is damaged'); }
    // The chunks after it must end inside the file.
    for (let at = 20 + len + ((4 - (len % 4)) % 4); at + 8 <= size;) {
      const n = (await read(at, 8)).readUInt32LE(0);
      if (at + 8 + n > size) bad('The file is cut off');
      at += 8 + n + ((4 - (n % 4)) % 4);
    }
    const prims = (Array.isArray(g?.meshes) ? g.meshes : []).flatMap((m) => m?.primitives ?? []);
    const packed = [...(g.extensionsRequired ?? []), ...prims.flatMap((p) => Object.keys(p?.extensions ?? {}))].map((e) => PACKED[e]).find(Boolean);
    if (packed) bad(`This model is packed with ${packed}, which isn't supported. Export it without compression`);
    if ((g.buffers ?? []).some((b) => b?.uri && !String(b.uri).startsWith('data:'))) bad('This model keeps parts in other files. Save it as one .glb');
    let triangles = 0;
    for (const p of prims) {
      const mode = p?.mode ?? 4, n = g.accessors?.[p?.indices ?? p?.attributes?.POSITION]?.count ?? 0;
      if (mode >= 4) triangles += mode === 4 ? Math.floor(n / 3) : Math.max(0, n - 2);
    }
    if (!triangles) bad('There is no 3D shape in this file');
    return { triangles };
  } finally {
    await f.close();
  }
}
