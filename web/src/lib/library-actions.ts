// Edits started from the left library panels: transitions at cuts, effects on
// a clip, sound effects, voiceover and extracted audio.

import { MediaItem, api, uploadFile } from './api';
import { editor, labelNext, refreshMedia, setProject, toast } from './editor';
import { addMedia, select } from './actions';
import { Clip, Project, clipDur, clipEnd, collides, insertTrack, newClip, newTrack, prevAdjacent } from './project';
import { defaultParams, effectById } from './effects';
import { DEFAULT_TRANSITION_DUR, transitionById } from './transitions';

// ---------------------------------------------------------------- transitions

/** A cut: the end of one clip touching the start of the next on the same track. */
export interface Cut { from: Clip; to: Clip; t: number; track: string }

export function cutsOf(p: Project, track?: string): Cut[] {
  const out: Cut[] = [];
  for (const c of p.clips) {
    if (track && c.track !== track) continue;
    if (c.kind === 'audio' || c.kind === 'effect') continue;
    const prev = prevAdjacent(p, c);
    if (prev && prev.kind !== 'audio') out.push({ from: prev, to: c, t: c.start, track: c.track });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The main track: the bottom video track. */
export function mainTrack(p: Project) {
  return [...p.tracks].reverse().find((t) => t.type === 'media');
}

/** How close (s) the playhead must be to count as "at" a cut. */
const NEAR = 0.6;

/** Where a transition should go: the selected cut, a cut at the playhead, or the main-track cut nearest the playhead. */
export function targetCut(p: Project, time: number, selectedTransition: string | null): Cut | null {
  const all = cutsOf(p);
  if (selectedTransition) {
    const sel = all.find((c) => c.to.id === selectedTransition);
    if (sel) return sel;
  }
  // A selected clip: its incoming cut if the playhead is in its first half, else its outgoing cut.
  const sel = editor.get().selection;
  if (sel.length === 1) {
    const c = p.clips.find((x) => x.id === sel[0]);
    if (c) {
      const mid = c.start + clipDur(c) / 2;
      const into = all.find((k) => k.to.id === c.id);
      const outOf = all.find((k) => k.from.id === c.id);
      const pick = time < mid ? into ?? outOf : outOf ?? into;
      if (pick && Math.abs(pick.t - time) < Math.max(NEAR, clipDur(c))) return pick;
    }
  }
  const near = all.filter((k) => Math.abs(k.t - time) < NEAR).sort((a, b) => Math.abs(a.t - time) - Math.abs(b.t - time));
  if (near.length) return near[0];
  const main = mainTrack(p);
  const onMain = main ? all.filter((k) => k.track === main.id) : [];
  if (!onMain.length) return null;
  return onMain.reduce((best, k) => (Math.abs(k.t - time) < Math.abs(best.t - time) ? k : best));
}

/** A transition length that fits both clips (half of it overlaps each side). */
function fitDur(cut: Cut, want: number) {
  return Math.max(0.1, Math.min(want, clipDur(cut.from), clipDur(cut.to)));
}

export function setTransition(cut: Cut, id: string) {
  const dur = fitDur(cut, cut.to.transition?.dur ?? DEFAULT_TRANSITION_DUR);
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === cut.to.id ? { ...c, transition: { id, dur } } : c)) }));
}

/** Apply a transition where the user most likely means it (see targetCut). */
export function applyTransition(id: string) {
  const s = editor.get();
  const cut = targetCut(s.project, s.time, s.selectedTransition);
  if (!cut) return toast('Place two clips side by side on a track, then add a transition between them');
  setTransition(cut, id);
  editor.set({ selectedTransition: cut.to.id, selection: [] });
  toast(`${transitionById(id)?.name ?? 'Transition'} added at ${cut.t.toFixed(1)} s`);
}

/** Apply a transition to every cut (main track first; all video and text tracks). */
export function applyTransitionToAll(id: string) {
  const cuts = cutsOf(editor.get().project);
  if (!cuts.length) return toast('There are no cuts yet: place clips side by side on a track');
  const durs = new Map(cuts.map((k) => [k.to.id, fitDur(k, k.to.transition?.dur ?? DEFAULT_TRANSITION_DUR)]));
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (durs.has(c.id) ? { ...c, transition: { id, dur: durs.get(c.id)! } } : c)) }));
  toast(`${transitionById(id)?.name ?? 'Transition'} added to ${cuts.length} cut${cuts.length > 1 ? 's' : ''}`);
}

/** Apply a transition at the cut nearest to timeline time `t` on `track` (drops on the timeline). */
export function applyTransitionNear(id: string, track: string | null, t: number) {
  const p = editor.get().project;
  const cuts = cutsOf(p, track ?? undefined);
  if (!cuts.length) return toast('Drop a transition between two clips that touch');
  const cut = cuts.reduce((best, k) => (Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best));
  setTransition(cut, id);
  editor.set({ selectedTransition: cut.to.id, selection: [] });
}

/** Remove every transition. */
export function clearTransitions() {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.transition ? { ...c, transition: null } : c)) }));
}

// ---------------------------------------------------------------- effects on clips

/** Add an effect (default params) to a clip's own effect stack. */
/**
 * Tap an effect for a clip. Browsing replaces: the effect tapped last is
 * swapped for the new one; tapping an effect the clip has takes it off;
 * `stack` (⇧-click) adds it on top instead.
 */
export function applyEffectToClip(clipId: string, effectId: string, opts: { stack?: boolean } = {}) {
  const def = effectById(effectId);
  const clip = editor.get().project.clips.find((c) => c.id === clipId);
  if (!def || !clip) return;
  // An effect layer: swap its effect.
  if (clip.kind === 'effect') {
    if (clip.effect?.id === effectId) return;
    labelNext(`Effect layer: ${def.name}`);
    setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, effect: { id: effectId, params: defaultParams(def) } } : c)) }));
    return;
  }
  const has = clip.effects.findIndex((e) => e.id === effectId);
  if (has >= 0 && !opts.stack) {
    labelNext(`Remove ${def.name}`);
    setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, effects: c.effects.filter((_, i) => i !== has) } : c)) }));
    toast(`${def.name} removed`);
    return;
  }
  const ref = { id: effectId, params: defaultParams(def) };
  const swap = !opts.stack && clip.effects.length > 0;
  const prev = swap ? effectById(clip.effects[clip.effects.length - 1].id)?.name : null;
  labelNext(swap ? `Effect: ${prev} → ${def.name}` : `Add ${def.name}`);
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => (c.id === clipId ? { ...c, effects: swap ? [...c.effects.slice(0, -1), ref] : [...c.effects, ref] } : c)),
  }));
  if (!swap && clip.effects.length) toast(`${def.name} stacked on top (${clip.effects.length + 1} effects)`);
}

/** Take effects off a clip: one by index, or all. */
export function removeClipEffect(clipId: string, index?: number) {
  labelNext(index === undefined ? 'Remove all effects' : 'Remove effect');
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, effects: index === undefined ? [] : c.effects.filter((_, i) => i !== index) } : c)) }));
}

// ---------------------------------------------------------------- audio

const postJson = async <T,>(url: string, body?: BodyInit, type?: string): Promise<T> => {
  const res = await fetch(url, { method: 'POST', body, headers: type ? { 'Content-Type': type } : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json as T;
};

export interface SfxEntry { id: string; name: string; category: string; duration: number; file: string }

export const sfxUrl = (s: SfxEntry) => `/sfx/${encodeURIComponent(s.file)}`;
export const listSfx = () => fetch('/api/sfx').then((r) => r.json() as Promise<SfxEntry[]>);

/** Put an audio media item on a free audio track at `start` (playhead by default). */
export function addAudioAt(item: MediaItem, start = editor.get().time) {
  addMedia(item, { track: null, start });
}

/** Copy a sound effect into the media folder and add it at the playhead. */
export async function useSfx(s: SfxEntry, start = editor.get().time) {
  try {
    const item = await postJson<MediaItem>(`/api/sfx/${encodeURIComponent(s.id)}/use`);
    await refreshMedia();
    addAudioAt(item, start);
  } catch (e) {
    toast((e as Error).message);
  }
}

/** Save a recording as a media file and add it at `start`. */
const VIDEO_FILE = /\.(mp4|mov|m4v|mkv|webm|avi|mts|mxf)$/i;

/**
 * Bring music in straight from files: audio files as they are, and video files
 * as just their sound (the video copy is not kept). The first one lands on the
 * timeline at the playhead. Returns the new audio items.
 */
export async function importAudioFiles(files: File[]): Promise<MediaItem[]> {
  const out: MediaItem[] = [];
  for (const f of files) {
    const isVideo = VIDEO_FILE.test(f.name) || f.type.startsWith('video/');
    if (!isVideo && !(f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac|aiff?|opus)$/i.test(f.name))) continue;
    const entry = { name: f.name, progress: 0 };
    editor.set((s) => ({ uploads: [...s.uploads, entry] }));
    try {
      const up = (await uploadFile(`/api/media/upload?name=${encodeURIComponent(f.name)}`, f, (p) => { entry.progress = p; editor.set((s) => ({ uploads: [...s.uploads] })); })) as { name: string };
      if (isVideo) {
        const item = await postJson<MediaItem>(`/api/media/${encodeURIComponent(up.name)}/extract-audio`);
        await api.trashMedia(up.name).catch(() => {});
        out.push(item);
      } else {
        out.push({ name: up.name } as MediaItem);
      }
    } catch (e) {
      toast(`${f.name}: ${(e as Error).message}`);
    } finally {
      editor.set((s) => ({ uploads: s.uploads.filter((u) => u !== entry) }));
    }
  }
  if (!out.length) return out;
  const items = await refreshMedia();
  const full = out.map((o) => items.find((i) => i.name === o.name)).filter((i): i is MediaItem => !!i && !i.error);
  if (full[0]) addAudioAt(full[0]);
  if (full.length) toast(full.length === 1 ? `Added ${full[0].name}` : `Added ${full[0].name}; ${full.length - 1} more in Your music`);
  return full;
}

export async function saveVoiceover(blob: Blob, start: number) {
  const n = editor.get().media.filter((m) => /^Voiceover/.test(m.name)).length + 1;
  const item = await postJson<MediaItem>(`/api/voiceover?name=${encodeURIComponent(`Voiceover ${n}`)}`, blob, blob.type || 'application/octet-stream');
  await refreshMedia();
  addAudioAt(item, start);
  return item;
}

/**
 * Extract a video clip's sound into its own audio clip right under it (same
 * trim and speed, linked to it), and mute the video clip.
 */
export async function extractClipAudio(clipId: string) {
  const c0 = editor.get().project.clips.find((c) => c.id === clipId);
  if (!c0 || c0.kind !== 'video' || !c0.media) return toast('Pick a video clip on the timeline');
  const media = editor.get().media.find((m) => m.name === c0.media);
  if (media && !media.hasAudio) return toast('This video has no sound');
  let item: MediaItem;
  try {
    item = await postJson<MediaItem>(`/api/media/${encodeURIComponent(c0.media)}/extract-audio`);
  } catch (e) {
    return toast((e as Error).message);
  }
  await refreshMedia();
  let newId = '';
  setProject((p0) => {
    const c = p0.clips.find((x) => x.id === clipId) ?? c0;
    const start = c.start, end = clipEnd(c);
    let p = p0;
    let track = p.tracks.find((t) => t.type === 'audio' && !collides(p, t.id, start, end, new Set()))?.id;
    if (!track) { const t = newTrack('audio', p); p = insertTrack(p, t); track = t.id; }
    const audio = newClip('audio', track, start, item.duration, {
      media: item.name, in: c.in, out: c.out, speed: c.speed, curve: c.curve, reverse: c.reverse, preservePitch: c.preservePitch,
      volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut, kf: c.kf.volume ? { volume: c.kf.volume } : {}, audio: c.audio, linkedTo: c.id,
    });
    newId = audio.id;
    const clips = p.clips.map((x) => {
      if (x.id !== c.id) return x;
      const { volume: _v, ...kf } = x.kf;
      return { ...x, volume: 0, kf };
    });
    return { ...p, clips: [...clips, audio] };
  });
  if (newId) select([newId], true);
  toast('Audio extracted onto its own track; the video clip is now muted');
}

// ---------------------------------------------------------------- your own stickers (PNG images)

export const STICKER_IMAGE_RE = /\.(png|webp)$/i;
const STICKER_SCALE = 40;

/** Add an image as a sticker: smaller, on an overlay track above the main video, at the playhead. */
export function addImageSticker(item: MediaItem, at?: { track: string | null; start: number }) {
  if (item.error) return toast(`Can't use ${item.name}: ${item.error}`);
  const dur = 3;
  let id = '';
  setProject((p0) => {
    let p = p0;
    const start = Math.max(0, at?.start ?? editor.get().time);
    const main = mainTrack(p);
    let track = at?.track && at.track !== 'new' ? p.tracks.find((t) => t.id === at.track && t.type === 'media' && !collides(p, t.id, start, start + dur, new Set()))?.id : undefined;
    track ??= p.tracks.find((t) => t.type === 'media' && t.id !== main?.id && !collides(p, t.id, start, start + dur, new Set()))?.id;
    if (!track) { const t = newTrack('media', p); p = insertTrack(p, t); track = t.id; }
    const clip = newClip('image', track, start, dur, { media: item.name, scale: STICKER_SCALE, graded: false });
    id = clip.id;
    return { ...p, clips: [...p.clips, clip] };
  });
  if (id) select([id], true);
}

/** Import PNG/WebP files as stickers; the first one is added at the playhead. */
export async function importStickers(files: File[]) {
  const ok = files.filter((f) => STICKER_IMAGE_RE.test(f.name));
  if (ok.length < files.length) toast('Stickers must be .png or .webp images (transparent backgrounds work best)');
  const names: string[] = [];
  for (const f of ok) {
    try {
      const res = (await uploadFile(`/api/media/upload?name=${encodeURIComponent(f.name)}`, f, () => {})) as { name: string };
      names.push(res.name);
    } catch (e) {
      toast((e as Error).message);
    }
  }
  if (!names.length) return;
  const items = await refreshMedia();
  const first = items.find((m) => m.name === names[0]);
  if (first) addImageSticker(first);
  if (names.length > 1) toast(`Imported ${names.length} stickers`);
}
