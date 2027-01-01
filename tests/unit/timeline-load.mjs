// Bundles the editor's TypeScript modules for Node, with just enough of a browser around them.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(ROOT, 'web', 'src', 'lib');

/** Something that answers every property and call with itself: stands in for DOM nodes. */
const anything = () => {
  const f = () => p;
  const p = new Proxy(f, {
    get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : k === 'then' ? undefined : k === 'length' || k === 'width' || k === 'height' ? 0 : p),
    set: () => true,
  });
  return p;
};

function browser() {
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  const win = new EventTarget();
  Object.assign(win, { innerWidth: 1480, innerHeight: 920, devicePixelRatio: 1, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  const doc = new EventTarget();
  Object.assign(doc, { createElement: anything, body: anything(), documentElement: anything(), querySelector: () => null, querySelectorAll: () => [], fonts: anything() });
  const define = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  // Timers the modules start while loading must not keep the test run alive.
  for (const k of ['setInterval', 'setTimeout']) { const start = globalThis[k]; define(k, (...a) => start(...a).unref()); }
  for (const [k, v] of Object.entries({
    window: win, document: doc, localStorage: store, sessionStorage: store, location: new URL('http://localhost/'), requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    fetch: async () => { throw new Error('offline'); }, Image: anything(), EventSource: anything(), HTMLVideoElement: class {}, HTMLElement: class {}, HTMLCanvasElement: class {}, ImageData: class {}, confirm: () => true,
    addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win),
  })) define(k, v);
}

let loaded;
/** { editor, project, actions, timeline, trim, groups, tracks, compound, anim, history, keymap, store, ... } */
export function load() {
  loaded ??= (async () => {
    browser();
    const names = { editor: 'editor', project: 'project', actions: 'actions', timeline: 'timeline-actions', trim: 'trim-tools', groups: 'groups', tracks: 'track-tools', compound: 'compound', anim: 'anim', history: 'history', keymap: 'keymap', store: 'store', chapters: 'chapters', speedCurves: 'speed-curves', templates: 'templates', commands: 'commands', curves: 'curves', smart: 'ai/smart', ripple: 'transcript/ripple', moments: 'shorts/moments', styles: 'text-styles', pack: 'text-style-pack', fonts: 'fonts', animations: 'animations', capcut: 'capcut-convert', remap: 'time-remap', frames: 'frame-stream' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-unit-'));
    const out = path.join(dir, 'lib.mjs');
    try {
      await esbuild.build({
        stdin: { contents: Object.entries(names).map(([k, f]) => `export * as ${k} from './${f}';`).join('\n'), resolveDir: LIB, loader: 'ts' },
        bundle: true, format: 'esm', platform: 'browser', outfile: out, logLevel: 'error', loader: { '.css': 'empty' },
        define: { 'import.meta.env': '{}' }, external: ['@mediapipe/*', '@huggingface/*'],
      });
      return await import(pathToFileURL(out).href);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })();
  return loaded;
}

/** Load the modules with an empty edit: a main video track, an overlay, text and audio track, and some media. */
export async function fresh(fps = 30) {
  const q = await load();
  const P = q.project;
  const tracks = [['text', 'T'], ['media', 'O'], ['media', 'M'], ['audio', 'A']].map(([type, id]) => ({ id, type, name: id, hidden: false, muted: false }));
  const media = [['a.mp4', 'video', 20], ['b.mp4', 'video', 12.345], ['s.wav', 'audio', 60], ['p.jpg', 'image', 0]]
    .map(([name, kind, duration]) => ({ name, kind, duration, width: 1920, height: 1080, fps: kind === 'video' ? 30 : 0, hasAudio: true }));
  q.compound.nest.set({ stack: [] });
  q.editor.editor.set({
    project: { ...P.EMPTY_PROJECT, media: [], canvas: { ...P.DEFAULT_CANVAS, fps, auto: false }, tracks }, media, selection: [], selectedTransition: null, time: 0,
    past: [], future: [], ripple: false, linkage: true, snapping: true, toast: null,
  });
  const get = () => q.editor.editor.get();
  const put = (...clips) => { q.editor.updateProject((p) => ({ ...p, clips: [...p.clips, ...clips] })); return clips; };
  return {
    ...q, P, get, put,
    clips: () => get().project.clips,
    clip: (id) => get().project.clips.find((c) => c.id === id),
    on: (track) => [...P.clipsOn(get().project, track)],
    video: (id, start, from, to, extra = {}) => P.newClip('video', 'M', start, 1, { id, media: 'a.mp4', in: from, out: to, ...extra }),
    text: (id, start, dur, extra = {}) => P.newClip('text', 'T', start, dur, { id, text: { ...P.DEFAULT_TEXT, content: id }, ...extra }),
    set: (patch) => q.editor.editor.set(patch),
  };
}
