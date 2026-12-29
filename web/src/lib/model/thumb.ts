// The small picture of a 3D model in the library and on the timeline. The page
// draws it once; the server keeps it like the thumbnails it makes itself.

import { api, type MediaItem } from '../api';
import { composeFrame } from '../compose';
import { prepareModels } from '../model3d';
import { DEFAULT_MODEL, newClip, normalizeProject, type Project } from '../project';
import { Renderer } from '../renderer';
import { createStore } from '../store';

/** Goes up when a model's picture was made, so the images load again. */
export const modelThumbs = createStore<Record<string, number>>({});
const asked = new Set<string>();
let line: Promise<void> = Promise.resolve();

/** Draw and keep the picture of a model that has none yet (once, one model at a time). */
export function makeModelThumb(name: string) {
  if (asked.has(name)) return;
  asked.add(name);
  line = line.then(() => draw(name)).catch(() => {}); // no picture: the icon stays
}
export const forgetModelThumb = (name: string) => { asked.delete(name); };

async function draw(name: string) {
  const w = 320, h = 200;
  const clip = newClip('model', 't', 0, 1, { media: name, model: { ...DEFAULT_MODEL, yaw: -28, pitch: 10, dist: 3.5 } });
  const project: Project = normalizeProject({
    canvas: { w, h, fps: 30, background: '#1a1b20', bgMode: 'color' } as Project['canvas'],
    tracks: [{ id: 't', type: 'media', name: '', hidden: false, muted: false }], clips: [clip],
  });
  await prepareModels(project.clips);
  const cv = document.createElement('canvas'), r = new Renderer(cv);
  try {
    r.setOutput(w, h, w, h, '#1a1b20');
    r.draw(composeFrame(0.5, { project, media: [] as MediaItem[], getLut: () => null }, r, { video: () => null, image: () => null }), false);
    const jpeg = await new Promise<Blob | null>((done) => cv.toBlob(done, 'image/jpeg', 0.88));
    if (!jpeg) return;
    const res = await fetch(api.thumbUrl(name), { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: jpeg });
    if (res.ok) modelThumbs.set({ [name]: (modelThumbs.get()[name] ?? 0) + 1 });
  } finally {
    r.dispose();
  }
}
