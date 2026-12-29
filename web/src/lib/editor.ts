// App state + history. Components read slices with useEditor(selector).
// Timeline edits live in ./actions, playback + compositing in ./engine.

import { useMemo } from 'react';
import { createStore, useStore } from './store';
import { api, LutEntry, MediaItem, Preset, StabStatus } from './api';
import { DEFAULT_PARAMS, GradeParams, normalizeParams } from './grade';
import { Lut3D, decodeImage, lutFromImage, parseCube, sampleLut } from './lut';
import { EMPTY_PROJECT, Project, newClip, newTrack, normalizeProject, sortOffline, tidyProject, usedMedia } from './project';
import { sampleFor, sampleThumb } from './samples';

export type LeftTab = 'media' | 'audio' | 'text' | 'stickers' | 'effects' | 'transitions' | 'captions' | 'transcript' | 'multicam' | 'script' | 'shorts' | 'review' | 'filters';
/** 'clip' shows the selected clip, or the project settings when nothing is selected. */
export type RightTab = 'clip' | 'color';
export type ColorSection = 'basic' | 'curves' | 'wheels' | 'hsl' | 'effects';

export interface LutInfo { layout?: string; error?: string; thumb?: string }

/**
 * One undo step: the look and the edit together. In `past` the label names the
 * step that followed the snapshot; in `future` the step that leads into it
 * (lib/history.ts names unlabeled steps by comparing the snapshots).
 */
export interface Snapshot { params: GradeParams; project: Project; label?: string; at?: number }

export interface EditorState {
  /** Every file in the media folder, whichever project it came in with; useProjectMedia() is this project's. */
  media: MediaItem[];
  project: Project;
  selection: string[]; // clip ids
  time: number;
  playing: boolean;
  loop: boolean;
  preparing: number; // media files still being prepared for preview

  params: GradeParams;
  past: Snapshot[];
  future: Snapshot[];

  luts: LutEntry[];
  lutInfo: Record<string, LutInfo>;
  lutsVersion: number;
  presets: Preset[];

  leftTab: LeftTab;
  rightTab: RightTab;
  colorSection: ColorSection;
  stab: Record<string, StabStatus>; // `${media}|${level}`
  rev: Record<string, StabStatus>; // reversed copies, by media name
  split: number | null;
  bypass: boolean;
  previewMuted: boolean;
  exportOpen: boolean;
  uploads: { name: string; progress: number }[];
  toast: string | null;

  helpOpen: boolean;
  /** Selected transition (the id of the clip it leads into), shown in the inspector instead of a clip. */
  selectedTransition: string | null;
  leftW: number; // panel widths, px (remembered)
  rightW: number;

  snapping: boolean;
  ripple: boolean;
  /** Overlays, text, stickers and effects starting inside a main-track clip move with it. */
  linkage: boolean;
  pps: number | null; // timeline zoom, px per second (null = fit)
  timelineHeight: number;
  /** Clip whose crop is being edited on the canvas (crop mode), or null. */
  cropping: string | null;
}

function savedWidth(side: string, fallback: number) {
  const v = Number(localStorage.getItem(`qve.panel.${side}`));
  return Number.isFinite(v) && v >= 200 ? v : fallback;
}

export const editor = createStore<EditorState>({
  media: [],
  project: { ...EMPTY_PROJECT, media: [] },
  selection: [],
  time: 0,
  playing: false,
  loop: false,
  preparing: 0,
  params: DEFAULT_PARAMS,
  past: [],
  future: [],
  luts: [],
  lutInfo: {},
  lutsVersion: 0,
  presets: [],
  leftTab: 'media',
  rightTab: 'clip',
  colorSection: 'basic',
  stab: {},
  rev: {},
  split: null,
  bypass: false,
  previewMuted: false,
  exportOpen: false,
  uploads: [],
  toast: null,
  helpOpen: false,
  selectedTransition: null,
  leftW: savedWidth('left', 300),
  rightW: savedWidth('right', 320),
  snapping: true,
  ripple: false,
  linkage: true,
  pps: null,
  timelineHeight: 280,
  cropping: null,
});

export const useEditor = <U>(selector: (s: EditorState) => U) => useStore(editor, selector);

// ---------------------------------------------------------------- toast

let toastTimer = 0;
export function toast(msg: string) {
  editor.set({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => editor.set({ toast: null }), 3200);
}

// ---------------------------------------------------------------- history

let lastPush = 0;
let lastKey = '';
const snap = (s: EditorState): Snapshot => ({ params: s.params, project: s.project });
let nextLabel: string | undefined;
/** Name the next undo step ("Split talk.mp4"); shown in the History panel. */
export function labelNext(label: string) {
  nextLabel = label;
}
const takeLabel = () => { const l = nextLabel; nextLabel = undefined; return l; };
const stamped = (s: EditorState): Snapshot => {
  const label = takeLabel();
  return { ...snap(s), at: Date.now(), ...(label ? { label } : {}) };
};

/**
 * The whole edit for saving and exporting. While a compound clip is open in
 * the timeline the store holds its view; lib/compound.ts sets this to rebuild
 * the full project.
 */
let rootResolver: (p: Project) => Project = (p) => p;
export function setRootResolver(fn: (p: Project) => Project) {
  rootResolver = fn;
}
export function rootProject(p: Project = editor.get().project): Project {
  return rootResolver(p);
}

/**
 * Apply a change as an undo step. Changes with the same `key` in quick
 * succession (a slider drag) collapse into one step. A change that leaves
 * everything as it was is not a step.
 */
function commit(patch: Partial<Snapshot>, key?: string) {
  const s = editor.get();
  if (patch.project && patch.project !== s.project) patch = { ...patch, project: tidyProject(patch.project) };
  if ((patch.project ?? s.project) === s.project && (patch.params ?? s.params) === s.params) { takeLabel(); return; }
  const now = performance.now();
  const coalesce = !!key && key === lastKey && now - lastPush < 600;
  lastPush = now;
  lastKey = key ?? '';
  if (coalesce) takeLabel();
  editor.set({ ...patch, past: coalesce ? s.past : [...s.past.slice(-99), stamped(s)], future: [] });
}

export function setParams(update: (p: GradeParams) => GradeParams, key = 'params') {
  commit({ params: update(editor.get().params) }, key);
}

/** Replace all params as a single undo step (presets, reset all). */
export function replaceParams(next: GradeParams) {
  commit({ params: next });
}

export function setProject(update: (p: Project) => Project, key?: string) {
  commit({ project: update(editor.get().project) }, key);
}

let pushed: { past: Snapshot[]; before: Snapshot[]; future: Snapshot[] } | null = null;

/** Start a gesture (drag): record one undo step, then update live with updateProject(). */
export function pushHistory() {
  const s = editor.get();
  lastKey = '';
  const past = [...s.past.slice(-99), stamped(s)];
  pushed = { past, before: s.past, future: s.future };
  editor.set({ past, future: [] });
}

/** Forget the step pushHistory() recorded (the gesture changed nothing). What could be redone before still can. */
export function dropHistory() {
  const p = pushed;
  pushed = null;
  editor.set((s) => (p && s.past === p.past ? { past: p.before, future: p.future } : { past: s.past.slice(0, -1) }));
}

export function updateProject(update: (p: Project) => Project) {
  editor.set((s) => ({ project: update(s.project) }));
}

/** The part of the selection that still exists in project p. */
const pruneSelection = (s: EditorState, p: Project) => {
  const ids = new Set(p.clips.map((c) => c.id));
  return { selection: s.selection.filter((id) => ids.has(id)), selectedTransition: s.selectedTransition && ids.has(s.selectedTransition) ? s.selectedTransition : null };
};

export function undo() {
  const s = editor.get();
  if (!s.past.length) return;
  lastKey = '';
  const prev = s.past[s.past.length - 1];
  editor.set({
    params: prev.params, project: prev.project, ...pruneSelection(s, prev.project),
    past: s.past.slice(0, -1), future: [{ ...snap(s), label: prev.label, at: prev.at }, ...s.future],
  });
}

export function redo() {
  const s = editor.get();
  if (!s.future.length) return;
  lastKey = '';
  const next = s.future[0];
  editor.set({
    params: next.params, project: next.project, ...pruneSelection(s, next.project),
    future: s.future.slice(1), past: [...s.past, { ...snap(s), label: next.label, at: next.at }],
  });
}

// ---------------------------------------------------------------- media library

let known: Set<string> | null = null;

/** Read the media folder. Files that are new since the last look (imports, recordings, voiceovers) join the open project. */
export async function refreshMedia() {
  const { items } = await api.media();
  const fresh = known ? items.filter((m) => !known!.has(m.name)).map((m) => m.name) : [];
  known = new Set(items.map((m) => m.name));
  editor.set({ media: items });
  addToProject(fresh);
  return items;
}

/** Add files to the open project's media (not an undo step). */
export function addToProject(names: string[]) {
  const p = editor.get().project;
  const list = p.media ?? [];
  const add = names.filter((n) => !list.includes(n));
  if (!add.length) return;
  list.push(...add); // in place: see Project.media
  editor.set({ project: { ...p, media: list } });
}

/** Take a file off the open project's media list. */
export function dropFromProject(name: string) {
  const p = editor.get().project;
  const i = p.media?.indexOf(name) ?? -1;
  if (i >= 0) p.media!.splice(i, 1);
  editor.set({ project: { ...p } });
}

/** Names of the files that belong to the open project: imported into it or used by it. */
export function projectMediaNames(p: Project = editor.get().project): Set<string> {
  return new Set([...(p.media ?? []), ...usedMedia(p), ...usedMedia(rootProject(p))]);
}

/** The open project's media files. */
export function useProjectMedia(): MediaItem[] {
  const media = useEditor((s) => s.media);
  const project = useEditor((s) => s.project);
  return useMemo(() => { const mine = projectMediaNames(project); return media.filter((m) => mine.has(m.name)); }, [media, project]);
}

/** Is this image file a LUT (strip, grid, Hald) rather than a picture? */
export async function looksLikeLut(file: File): Promise<boolean> {
  try {
    lutFromImage(await decodeImage(file));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- LUT library

// The library can hold thousands of LUTs, so only the list is read up front. A
// LUT's file is read when something uses it: the edit, an export, or its card
// coming on screen. The ones used last stay in memory.
const LUTS_KEPT = 32;
const lutCache = new Map<string, Lut3D>();
const lutLoads = new Map<string, Promise<Lut3D | null>>();
/** Never dropped from memory: the LUTs an export or a snapshot needs. */
const lutPins = new Set<string>();

/** A LUT that is in memory; otherwise null, and it loads in the background (lutsVersion goes up when it is there). */
export function getLut(id: string | null): Lut3D | null {
  if (!id) return null;
  const hit = lutCache.get(id);
  if (hit) { lutCache.delete(id); lutCache.set(id, hit); return hit; } // most recently used
  if (!lutLoads.has(id)) loadLut(id).then((lut) => { if (lut) editor.set((s) => ({ lutsVersion: s.lutsVersion + 1 })); });
  return null;
}

/** Read a LUT into memory. Null when it isn't in the library or can't be read. */
export function loadLut(id: string): Promise<Lut3D | null> {
  const hit = lutCache.get(id);
  if (hit) return Promise.resolve(hit);
  const running = lutLoads.get(id);
  if (running) return running;
  const s = editor.get();
  const entry = s.luts.find((l) => l.id === id);
  if (!entry || s.lutInfo[id]?.error) return Promise.resolve(null);
  const load: Promise<Lut3D | null> = readLut(entry).then(({ lut, layout }) => {
    if (lutLoads.get(id) !== load) return lut; // the file changed meanwhile
    lutCache.set(id, lut);
    for (const k of lutCache.keys()) { if (lutCache.size <= LUTS_KEPT + lutPins.size) break; if (k !== id && !lutPins.has(k)) lutCache.delete(k); }
    if (editor.get().lutInfo[id]?.layout !== layout) editor.set((st) => ({ lutInfo: { ...st.lutInfo, [id]: { ...st.lutInfo[id], layout } } }));
    return lut;
  }, (err) => {
    editor.set((st) => ({ lutInfo: { ...st.lutInfo, [id]: { error: (err as Error).message } } }));
    return null;
  }).finally(() => { if (lutLoads.get(id) === load) lutLoads.delete(id); });
  lutLoads.set(id, load);
  return load;
}

/** Load every LUT an edit uses, before something renders it in one go (export, snapshot, color matching). */
export async function ensureLuts(p: Project = editor.get().project, params: GradeParams = editor.get().params) {
  const clips = [...p.clips, ...Object.values(p.compounds ?? {}).flatMap((q) => q.clips)];
  const ids = new Set([params.lut.id, ...clips.map((c) => c.adjust?.lut?.id)].filter((x): x is string => !!x));
  for (const id of ids) lutPins.add(id);
  await Promise.all([...ids].map(loadLut));
}

async function readLut(entry: LutEntry): Promise<{ lut: Lut3D; layout: string }> {
  const res = await api.lutFile(entry.id);
  if (!res.ok) throw new Error('Could not read file');
  if (entry.ext === 'cube') {
    const lut = parseCube(await res.text());
    return { lut, layout: `.cube ${lut.size}³` };
  }
  return lutFromImage(await decodeImage(await res.blob()));
}

export async function refreshLuts() {
  const list = await api.luts();
  const s = editor.get();
  const before = new Map(s.luts.map((l) => [l.id, l.mtime]));
  const info: Record<string, LutInfo> = { '': s.lutInfo[''] ?? {} };
  const same = new Set<string>();
  for (const l of list) if (before.get(l.id) === l.mtime) { same.add(l.id); if (s.lutInfo[l.id]) info[l.id] = s.lutInfo[l.id]; }
  for (const id of [...lutCache.keys()]) if (!same.has(id)) lutCache.delete(id);
  for (const id of [...lutLoads.keys()]) if (!same.has(id)) lutLoads.delete(id);
  editor.set({ luts: list, lutInfo: info, lutsVersion: s.lutsVersion + 1 });
  if (!info[''].thumb) drawPlainThumb().catch(() => {});
}

// ---------------------------------------------------------------- LUT thumbnails

const thumbCanvas = document.createElement('canvas');

function drawThumb(src: ImageData, lut: Lut3D | null): string {
  let out = src;
  if (lut) {
    out = new ImageData(src.width, src.height);
    const px = new Float32Array(3);
    for (let i = 0; i < src.data.length; i += 4) {
      sampleLut(lut, src.data[i] / 255, src.data[i + 1] / 255, src.data[i + 2] / 255, px);
      out.data[i] = px[0] * 255; out.data[i + 1] = px[1] * 255; out.data[i + 2] = px[2] * 255; out.data[i + 3] = 255;
    }
  }
  thumbCanvas.width = src.width;
  thumbCanvas.height = src.height;
  thumbCanvas.getContext('2d')!.putImageData(out, 0, 0);
  return thumbCanvas.toDataURL('image/jpeg', 0.85);
}

/** The "None" card: a photo without a LUT. */
async function drawPlainThumb() {
  const thumb = drawThumb(await sampleThumb('lake'), null);
  editor.set((s) => ({ lutInfo: { ...s.lutInfo, '': { thumb } } }));
}

const thumbQueue = new Set<string>();
let thumbsRunning = false;

/** Ask for the thumbnail of a LUT (its card is on screen). They are drawn a few at a time, newest request first. */
export function wantLutThumb(id: string) {
  thumbQueue.delete(id);
  thumbQueue.add(id);
  if (!thumbsRunning) drawThumbs();
}

async function drawThumbs() {
  thumbsRunning = true;
  try {
    while (thumbQueue.size) {
      const ids = [...thumbQueue].slice(-6);
      for (const id of ids) thumbQueue.delete(id);
      const luts = await Promise.all(ids.map(loadLut));
      const photos = await Promise.all(ids.map((id) => sampleThumb(sampleFor(id, id.split('/')[0]))));
      const done: Record<string, string> = {};
      luts.forEach((lut, i) => { if (lut) done[ids[i]] = drawThumb(photos[i], lut); });
      editor.set((s) => {
        const lutInfo = { ...s.lutInfo };
        for (const id of Object.keys(done)) lutInfo[id] = { ...lutInfo[id], thumb: done[id] };
        return { lutInfo };
      });
      await new Promise((r) => setTimeout(r)); // keep the UI responsive
    }
  } finally { thumbsRunning = false; }
}

// ---------------------------------------------------------------- presets

export async function refreshPresets() {
  editor.set({ presets: await api.presets() });
}

export async function savePreset(name: string) {
  await api.savePreset(name, editor.get().params);
  await refreshPresets();
  toast(`Saved preset "${name}"`);
}

export function applyPreset(p: Preset) {
  replaceParams(normalizeParams(p.params as Partial<GradeParams>));
  toast(`Applied "${p.name}"`);
}

export async function deletePreset(name: string) {
  await api.deletePreset(name);
  await refreshPresets();
}


// ---------------------------------------------------------------- session persistence
// The open edit is saved next to the user's files (server side), so it
// survives restarts of the app and of the browser alike.

const LOCAL_KEY = 'qve.session.v2';
const OLD_SESSION_KEY = 'qve.session.v1';
let restored = false;

export function saveSession(unloading = false) {
  if (!restored) return; // never overwrite the saved edit with the empty startup state
  const s = editor.get();
  api.saveSession({ project: rootProject(s.project), params: s.params, time: s.time }, unloading).catch(() => {});
}

export function applySaved(saved: { project?: Partial<Project>; params?: unknown; time?: unknown }, media: MediaItem[]) {
  // Clips whose media file is missing are kept aside (project.offline) for "Relink media".
  const { project, missing } = sortOffline(normalizeProject(saved.project), new Set(media.map((m) => m.name)));
  if (missing) toast(`${missing} media file${missing > 1 ? 's are' : ' is'} missing: those clips are offline. Use Relink in the top bar.`);
  editor.set({
    project,
    params: normalizeParams(saved.params as Partial<GradeParams>),
    time: Number(saved.time) || 0,
  });
}

export async function restoreSession(media: MediaItem[]) {
  try {
    const saved = await api.session().catch(() => null);
    if (saved && typeof saved === 'object') return applySaved(saved, media);
    // Older versions kept the session in the browser.
    const local = localStorage.getItem(LOCAL_KEY);
    if (local) return applySaved(JSON.parse(local), media);
    // Sessions from the single-clip version: one clip, its trim and its grade.
    const old = localStorage.getItem(OLD_SESSION_KEY);
    if (!old) return;
    const prev = JSON.parse(old);
    const item = media.find((m) => m.name === prev.clip);
    let project: Project = { ...EMPTY_PROJECT, media: [] };
    if (item && !item.error) {
      const track = newTrack('media', project);
      const start = Number(prev.trim?.start) || 0;
      const end = Number(prev.trim?.end) || item.duration;
      const clip = newClip('video', track.id, 0, end - start, { media: item.name, in: start, out: end });
      project = { ...project, canvas: { ...project.canvas, w: item.width, h: item.height, fps: Math.round(item.fps) || 30 }, tracks: [track], clips: [clip] };
    }
    editor.set({ project: normalizeProject(project), params: normalizeParams(prev.params) });
  } catch { /* ignore a corrupt session */ } finally {
    restored = true;
  }
}
