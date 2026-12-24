// Version history: automatic snapshots of the edit (every few minutes while you
// work, and right before risky changes), kept per project on disk by
// server/versions.js. Any version can be previewed, restored (one undo step) or
// restored as a copy (a new project file).

import { editor, labelNext, pushHistory, rootProject, toast } from '../editor';
import { GradeParams, normalizeParams } from '../grade';
import { Clip, Project, normalizeProject, projectDuration, sortOffline } from '../project';
import { createStore, useStore } from '../store';
import { closeAllCompounds } from '../compound';
import { renderFrame } from '../../components/viewer/snapshot';
import { hasPicture } from '../exporter';
import { keys } from '../platform';

export type VersionReason = 'auto' | 'manual' | 'before-risky' | 'before-restore' | 'assistant' | 'recovered';

export interface VersionEntry {
  id: string;
  at: number;
  reason: VersionReason;
  label: string | null;
  clips: number;
  duration: number;
  w: number;
  h: number;
  name?: string | null;
  thumb: boolean;
}

export interface VersionData { id: string; at: number; reason: VersionReason; label: string | null; data: { project: Project; params: GradeParams } }

export const REASON_LABEL: Record<VersionReason, string> = {
  auto: 'Autosave', manual: 'Saved by you', 'before-risky': 'Before a big change', 'before-restore': 'Before restoring',
  assistant: 'Before an assistant edit', recovered: 'Recovered after a crash',
};

interface VersionsState { open: boolean; list: VersionEntry[]; loading: boolean; key: string; minutes: number; saving: boolean }
const savedMinutes = () => { const v = Number(localStorage.getItem('qve.versions.minutes')); return Number.isFinite(v) && v > 0 ? v : 5; };
export const versions = createStore<VersionsState>({ open: false, list: [], loading: false, key: '_session', minutes: savedMinutes(), saving: false });
export const useVersions = <U>(sel: (s: VersionsState) => U) => useStore(versions, sel);

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

/** Versions are kept per project: its name, or the unsaved session. */
export const projectKey = (p: Project = editor.get().project) => (rootProject(p).name || '').trim() || '_session';
export const versionThumbUrl = (v: VersionEntry, key = versions.get().key) => `/api/versions/${encodeURIComponent(key)}/${v.id}/thumb`;

export async function listVersions(key = projectKey()): Promise<VersionEntry[]> {
  versions.set({ loading: true, key });
  try {
    const list = await json<VersionEntry[]>(await fetch(`/api/versions?project=${encodeURIComponent(key)}`));
    versions.set({ list, loading: false });
    return list;
  } catch (err) {
    versions.set({ loading: false });
    throw err;
  }
}

export async function loadVersion(id: string, key = versions.get().key): Promise<VersionData> {
  return json<VersionData>(await fetch(`/api/versions/${encodeURIComponent(key)}/${encodeURIComponent(id)}`));
}

export async function deleteVersion(id: string, key = versions.get().key) {
  await json(await fetch(`/api/versions/${encodeURIComponent(key)}/${encodeURIComponent(id)}`, { method: 'DELETE' }));
  versions.set((s) => ({ list: s.list.filter((v) => v.id !== id) }));
}

// ---------------------------------------------------------------- thumbnails

const KIND_COLOR: Record<string, string> = {
  video: '#1fb5be', image: '#3d8bfd', audio: '#2fbf71', text: '#a98bff', sticker: '#ff8fbf', effect: '#ff9f43', compound: '#e8c547',
};

/** A small drawing of the timeline: one row per track, one block per clip. */
export function drawSchematic(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, p: Project, w: number, h: number) {
  ctx.fillStyle = '#121215';
  ctx.fillRect(0, 0, w, h);
  const dur = Math.max(1, projectDuration(p));
  const rows = Math.max(1, p.tracks.length);
  const pad = Math.round(h * 0.08);
  const rh = Math.min(Math.round(h * 0.2), (h - pad * 2) / rows);
  const top = (h - rh * rows) / 2;
  p.tracks.forEach((t, i) => {
    const y = top + i * rh;
    ctx.fillStyle = i % 2 ? '#18181c' : '#1c1c21';
    ctx.fillRect(pad, y, w - pad * 2, rh - 2);
    for (const c of p.clips) {
      if (c.track !== t.id) continue;
      const x0 = pad + ((w - pad * 2) * c.start) / dur;
      const x1 = pad + ((w - pad * 2) * (c.start + clipDurOf(c))) / dur;
      ctx.fillStyle = KIND_COLOR[c.kind] ?? '#888';
      ctx.globalAlpha = t.hidden || t.muted ? 0.4 : 0.9;
      const r = Math.min(3, rh / 4);
      roundRect(ctx, x0 + 0.5, y + 1.5, Math.max(2, x1 - x0 - 1), rh - 5, r);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  });
}
const clipDurOf = (c: Clip) => ((c.kind === 'video' || c.kind === 'audio') && !c.freeze ? (c.out - c.in) / Math.max(0.01, c.speed || 1) : c.out - c.in);
function roundRect(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function thumbnailFor(p: Project, current: boolean): Promise<Blob | null> {
  try {
    if (current && p.clips.some((c) => c.kind !== 'audio') && hasPicture(editor.get().time)) {
      const png = await renderFrame();
      const bmp = await createImageBitmap(png);
      const k = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
      const cv = new OffscreenCanvas(Math.max(2, Math.round(bmp.width * k)), Math.max(2, Math.round(bmp.height * k)));
      cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height);
      return await cv.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    }
    const cv = new OffscreenCanvas(320, 180);
    drawSchematic(cv.getContext('2d')!, p, 320, 180);
    return await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- snapshots

const lastSaved = new Map<string, Project>(); // key -> the project object last snapshotted
let lastRiskyAt = 0;

/**
 * Save a version now. `state` defaults to the edit as it is; pass an earlier
 * state (from undo history) to keep that instead. Returns null when nothing
 * changed since the last automatic version.
 */
export async function snapshotNow(reason: VersionReason = 'manual', label?: string, state?: { project: Project; params: GradeParams }): Promise<VersionEntry | null> {
  const s = editor.get();
  const current = !state || state.project === s.project;
  const project = rootProject(state?.project ?? s.project);
  const params = state?.params ?? s.params;
  if (!project.clips.length && !(project.offline?.length)) return null;
  const key = projectKey(project);
  if (reason === 'auto' && lastSaved.get(key) === project) return null;
  lastSaved.set(key, project);
  const meta = { clips: project.clips.length, duration: projectDuration(project), w: project.canvas.w, h: project.canvas.h, name: project.name ?? null };
  versions.set({ saving: true });
  try {
    const res = await json<{ id: string; key: string; at: number }>(await fetch('/api/versions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: key, reason, label, data: { project, params }, meta }),
    }));
    const thumb = await thumbnailFor(project, current);
    if (thumb) await fetch(`/api/versions/${encodeURIComponent(res.key)}/${res.id}/thumb`, { method: 'PUT', body: thumb }).catch(() => {});
    const entry: VersionEntry = { id: res.id, at: res.at, reason, label: label ?? null, ...meta, thumb: !!thumb };
    if (versions.get().key === key) versions.set((st) => ({ list: [entry, ...st.list.filter((v) => v.id !== entry.id)] }));
    return entry;
  } finally {
    versions.set({ saving: false });
  }
}

/**
 * Call before a change that touches a lot at once (assistant batch edits, layouts
 * applied to many clips, ripple deletes across tracks): keeps the edit as it is now.
 * At most one such version every 10 s.
 */
export async function beforeRisky(label: string, reason: VersionReason = 'before-risky'): Promise<VersionEntry | null> {
  const now = Date.now();
  if (now - lastRiskyAt < 10_000) return null;
  lastRiskyAt = now;
  return snapshotNow(reason, label).catch(() => null);
}

/** How big a single edit step was: clips removed, changed and the tracks involved. */
export function changeSize(a: Project, b: Project): { removed: number; changed: number; added: number; tracks: number } {
  const after = new Map(b.clips.map((c) => [c.id, c]));
  const before = new Set(a.clips.map((c) => c.id));
  const tracks = new Set<string>();
  let removed = 0, changed = 0;
  for (const c of a.clips) {
    const n = after.get(c.id);
    if (!n) { removed++; tracks.add(c.track); } else if (n !== c) { changed++; tracks.add(c.track); }
  }
  let added = 0;
  for (const c of b.clips) if (!before.has(c.id)) added++;
  return { removed, changed, added, tracks: tracks.size };
}

/** Is this one step a big change worth a safety version? */
export function isRisky(d: ReturnType<typeof changeSize>): boolean {
  return d.removed >= 4 || d.removed + d.changed >= 10 || (d.removed >= 1 && d.tracks >= 2 && d.changed + d.removed >= 3);
}

const describe = (d: ReturnType<typeof changeSize>) => {
  const parts = [d.removed && `${d.removed} clip${d.removed > 1 ? 's' : ''} removed`, d.changed && `${d.changed} changed`].filter(Boolean);
  return `Before: ${parts.join(', ')}${d.tracks > 1 ? ` on ${d.tracks} tracks` : ''}`;
};

let stopFn: (() => void) | null = null;

/**
 * Start automatic versions: every `minutes` while the edit changes, and a version
 * of the state before any single step that changes a lot. Returns a stop function.
 */
export function startVersioning(opts: { minutes?: number; risky?: boolean } = {}): () => void {
  stopFn?.();
  const minutes = opts.minutes ?? versions.get().minutes;
  let last = editor.get();
  const timer = window.setInterval(() => {
    const p = editor.get().project;
    if (p.clips.length && lastSaved.get(projectKey(p)) !== rootProject(p)) snapshotNow('auto').catch(() => {});
  }, Math.max(1000, minutes * 60_000));
  const unsub = opts.risky === false ? () => {} : editor.subscribe(() => {
    const s = editor.get();
    const prev = last;
    last = s;
    if (s.project === prev.project || s.past === prev.past || s.past.length < 1) return;
    const top = s.past[s.past.length - 1];
    if (top.project !== prev.project || s.future.length) return; // only new steps, not undo / redo
    if (prev.project.nestOf !== s.project.nestOf) return; // opening / closing a compound clip
    const d = changeSize(prev.project, s.project);
    if (!isRisky(d) || Date.now() - lastRiskyAt < 10_000) return;
    lastRiskyAt = Date.now();
    snapshotNow('before-risky', top.label ? `Before: ${top.label}` : describe(d), { project: prev.project, params: prev.params }).catch(() => {});
  });
  const stop = () => { clearInterval(timer); unsub(); if (stopFn === stop) stopFn = null; };
  stopFn = stop;
  return stop;
}

/** Change how often automatic versions are saved (minutes). */
export function setVersionInterval(minutes: number) {
  localStorage.setItem('qve.versions.minutes', String(minutes));
  versions.set({ minutes });
  if (stopFn) startVersioning({ minutes });
}

// ---------------------------------------------------------------- restore

/** The saved edit with clips whose media is missing moved to `offline`. */
function prepare(data: VersionData['data']): { project: Project; params: GradeParams } {
  const known = new Set(editor.get().media.map((m) => m.name));
  return { project: sortOffline(normalizeProject(data.project), known).project, params: normalizeParams(data.params) };
}

const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Replace the edit with a version (one undo step; the current edit is kept as a version first). */
export async function restoreVersion(id: string, key = versions.get().key): Promise<void> {
  const v = await loadVersion(id, key);
  await snapshotNow('before-restore', `Before restoring the version from ${when(v.at)}`).catch(() => null);
  closeAllCompounds();
  const { project, params } = prepare(v.data);
  labelNext(`Restore version from ${when(v.at)}`);
  pushHistory();
  editor.set({ project, params, selection: [], selectedTransition: null, cropping: null });
  lastSaved.set(projectKey(project), editor.get().project);
  toast(`Restored the version from ${when(v.at)}. Undo with ${keys('⌘Z')}.`);
}

/** Save a version as a new project file ("<name> (version Dec 23, 14:05)") and return its name. */
export async function restoreAsCopy(id: string, key = versions.get().key): Promise<string> {
  const v = await loadVersion(id, key);
  const base = (v.data.project.name || 'Untitled').trim();
  const name = `${base} (version ${when(v.at).replace(/[/:]/g, '.')})`;
  const project = { ...v.data.project, name };
  const meta = { duration: projectDuration(project), w: project.canvas.w, h: project.canvas.h, clips: project.clips.length };
  const res = await json<{ name: string }>(await fetch(`/api/projects/${encodeURIComponent(name)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, params: v.data.params, meta }),
  }));
  return res.name;
}
