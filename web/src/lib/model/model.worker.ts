// Loads a .glb and cuts it into pieces away from the page, so a big model
// never freezes it.

import { parseGlb } from './glb';
import { cutMesh } from './chunks';

const MAX_IMAGE = 4096;

async function decode(im: { mime: string; data: Uint8Array }): Promise<ImageBitmap | null> {
  const o: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  try {
    const blob = new Blob([im.data as unknown as BlobPart], { type: im.mime });
    const b = await createImageBitmap(blob, o);
    const k = MAX_IMAGE / Math.max(b.width, b.height);
    if (k >= 1) return b;
    b.close();
    return await createImageBitmap(blob, { ...o, resizeWidth: Math.max(1, Math.round(b.width * k)), resizeHeight: Math.max(1, Math.round(b.height * k)), resizeQuality: 'high' });
  } catch {
    return null; // a picture in a format the browser can't read: the model shows its plain color
  }
}

self.onmessage = async (e: MessageEvent) => {
  const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);
  try {
    const m = e.data;
    if (m.type === 'cut') {
      const c = cutMesh(m, m.seed, m.how);
      post({ cut: c }, [c.extra.buffer, c.piece.buffer, c.edge.buffer, c.indices.buffer, c.data.buffer, c.wire.lines.buffer, c.wire.piece.buffer]);
      return;
    }
    const res = await fetch(m.url);
    if (!res.ok) throw new Error('The file is missing');
    const mesh = parseGlb(await res.arrayBuffer());
    const bitmaps = await Promise.all(mesh.images.map(decode));
    const wraps = mesh.images.map((i) => [i.wrapS, i.wrapT]);
    const { positions, normals, uvs, colors, indices, groups, parts, center, scale } = mesh;
    post({ model: { positions, normals, uvs, colors, indices, groups, parts, center, scale, bitmaps, wraps } },
      [positions.buffer, normals.buffer, uvs.buffer, colors.buffer, indices.buffer, ...bitmaps.filter((b): b is ImageBitmap => !!b)]);
  } catch (err) {
    post({ error: (err as Error).message || 'The model can’t be read' });
  }
};
