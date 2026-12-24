// Everything that edits the timeline, plus import and the transport.

import { askAboutDuplicates, findDuplicates } from './review/duplicates';
import { api, uploadFile, MediaItem } from './api';
import { addToProject, dropFromProject, editor, projectMediaNames, toast, setProject, refreshMedia, looksLikeLut } from './editor';
import * as engine from './engine';
import { splitClip } from './anim';
import { TextClipSpec, textClipsFor } from './text-styles';
import { insertTemplate, isTemplateId } from './templates';
import {
  Clip, ClipKind, Project, TextStyle, Track, TrackType, DEFAULT_TEXT,
  clipDur, clipEnd, collides, freeStart, insertTrack, newClip, newTrack, projectDuration, trackAccepts, trackFor, uid,
} from './project';

export const IMAGE_DURATION = 5;
export const TEXT_DURATION = 3;

// ---------------------------------------------------------------- transport

export function seek(t: number) {
  const s = editor.get();
  const time = Math.min(Math.max(t, 0), Math.max(projectDuration(s.project), 0));
  editor.set({ time });
  engine.seeked(time);
}

export function togglePlay() {
  engine.isPlaying() ? engine.pause() : engine.play();
}

export function stepFrames(n: number) {
  engine.pause();
  seek(editor.get().time + n / (editor.get().project.canvas.fps || 30));
}

export function select(ids: string[], openLayer = false) {
  editor.set((s) => ({
    selection: ids,
    rightTab: openLayer ? 'clip' : s.rightTab,
  }));
}

// ---------------------------------------------------------------- import

const VIDEO_RE = /\.(mp4|mov|m4v|mkv|webm|avi|mts|mxf)$/i;
const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const AUDIO_RE = /\.(mp3|wav|m4a|aac|ogg|flac|aiff?|opus)$/i;

/**
 * Import files. 'media' sends everything to media/, 'lut' sends images and
 * .cube to luts/, 'auto' decides per file (an image whose size matches a LUT
 * layout is a LUT, any other image is media).
 */
export async function importFiles(files: File[], target: 'auto' | 'media' | 'lut' = 'auto') {
  const luts: File[] = [];
  let media: File[] = [];
  const reused: string[] = [];
  let skipped = 0;
  for (const f of files) {
    if (/\.cube$/i.test(f.name)) luts.push(f);
    else if (IMAGE_RE.test(f.name)) {
      if (target === 'lut' || (target === 'auto' && (await looksLikeLut(f)))) luts.push(f);
      else media.push(f);
    } else if (target !== 'lut' && (VIDEO_RE.test(f.name) || AUDIO_RE.test(f.name))) media.push(f);
    else skipped++;
  }
  if (skipped) toast(`Skipped ${skipped} unsupported file${skipped > 1 ? 's' : ''}`);

  for (const f of luts) {
    await uploadFile(`/api/luts/upload?name=${encodeURIComponent(f.name)}`, f, () => {}).catch((e) => toast(e.message));
  }
  if (luts.length) {
    toast(`Added ${luts.length} LUT${luts.length > 1 ? 's' : ''}`);
    editor.set({ leftTab: 'filters' });
  }

  // Same bytes already in the library (or twice in this drop)? Ask first.
  if (media.length) {
    let dups = await findDuplicates(media).catch(() => []);
    // On disk from another project: use that file here, nothing to ask.
    const mine = projectMediaNames();
    const elsewhere = dups.filter((d) => !d.inBatch && !mine.has(d.existing));
    if (elsewhere.length) {
      const files = new Set(elsewhere.map((d) => d.file));
      media = media.filter((f) => !files.has(f));
      dups = dups.filter((d) => !files.has(d.file));
      reused.push(...elsewhere.map((d) => d.existing));
    }
    if (dups.length) {
      const skip = await askAboutDuplicates(dups, media.length);
      if (skip === null) return;
      if (skip) {
        const drop = new Set(dups.map((d) => d.file));
        media = media.filter((f) => !drop.has(f));
        // Skipped files that are in the library still land on an empty timeline.
        for (const d of dups) if (!d.inBatch) reused.push(d.existing);
        if (!media.length) toast(`Skipped ${dups.length} duplicate${dups.length > 1 ? 's' : ''}`);
      }
    }
  }

  const names: string[] = [];
  for (const f of media) {
    const entry = { name: f.name, progress: 0 };
    editor.set((s) => ({ uploads: [...s.uploads, entry] }));
    try {
      const res = (await uploadFile(`/api/media/upload?name=${encodeURIComponent(f.name)}`, f, (p) => {
        entry.progress = p;
        editor.set((s) => ({ uploads: [...s.uploads] }));
      })) as { name: string };
      names.push(res.name);
    } catch (e) {
      toast((e as Error).message);
    }
    editor.set((s) => ({ uploads: s.uploads.filter((u) => u !== entry) }));
  }
  if (media.length || reused.length) {
    const items = await refreshMedia();
    addToProject(reused);
    editor.set({ leftTab: 'media' });
    // An empty timeline gets the imports straight away, in order.
    if (!editor.get().project.clips.length) {
      for (const name of [...reused, ...names]) {
        const item = items.find((i) => i.name === name);
        if (item && !item.error) addMedia(item);
      }
    }
  }
}

/** Take a file out of the open project. It goes to the Trash too, unless another saved project uses it. */
export async function removeMedia(item: MediaItem, used = editor.get().project.clips.some((c) => c.media === item.name)) {
  const mine = projectMediaNames().has(item.name);
  const users: string[] = await fetch(`/api/media/${encodeURIComponent(item.name)}/projects`).then((r) => (r.ok ? r.json() : []), () => []);
  const others = users.filter((n) => !mine || n !== editor.get().project.name);
  const keep = others.length > 0;
  if (keep && !mine) return toast(`"${others[0]}" uses this file, so it stays`);
  if (!confirm(`${mine ? `Remove "${item.name}" from this project?` : `Move "${item.name}" to the Trash?`}${used ? ' Its clips will be removed from the timeline.' : ''}${keep ? ' The file stays: another project uses it.' : mine ? ' The file goes to the Trash.' : ''}`)) return;
  if (used) setProject((p) => ({ ...p, clips: p.clips.filter((c) => c.media !== item.name) }));
  dropFromProject(item.name);
  if (keep) return;
  engine.forgetMedia(item.name);
  try {
    await api.trashMedia(item.name);
    toast(`Moved ${item.name} to Trash`);
  } catch (err) {
    toast((err as Error).message);
  }
  await refreshMedia();
}

// ---------------------------------------------------------------- adding clips

function clipForMedia(item: MediaItem, track: string, start: number): Clip {
  const kind: ClipKind = item.kind === 'audio' ? 'audio' : item.kind === 'image' ? 'image' : 'video';
  const dur = kind === 'image' ? IMAGE_DURATION : item.duration;
  return newClip(kind, track, start, dur, { media: item.name });
}

/** Match the canvas to the first visual clip while the user hasn't chosen a size. */
export function adoptCanvas(p: Project, item: MediaItem): Project {
  if (!p.canvas.auto || item.kind === 'audio' || p.clips.some((c) => c.kind === 'video' || c.kind === 'image')) return p;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { ...p, canvas: { ...p.canvas, w: even(item.width), h: even(item.height), fps: item.fps ? Math.round(item.fps * 100) / 100 : p.canvas.fps } };
}

/** Find (or create) a track of `type` where [start, start+dur) is free. */
function placeOnFreeTrack(p: Project, type: TrackType, start: number, dur: number): { p: Project; track: string } {
  const free = p.tracks.find((t) => t.type === type && !t.locked && !collides(p, t.id, start, start + dur, new Set()));
  if (free) return { p, track: free.id };
  const track = newTrack(type, p);
  return { p: insertTrack(p, track), track: track.id };
}

/**
 * Add media to the timeline. Without a drop position, video and images go to
 * the end of the main (bottom) video track and audio goes to the playhead.
 * `at.track` may be a track id, null (any free track) or 'new'.
 */
export function addMedia(item: MediaItem, at?: { track: string | null; start: number }) {
  if (item.error) return toast(`Can't use ${item.name}: ${item.error}`);
  let clip: Clip | null = null;
  setProject((p0) => {
    let p = adoptCanvas(p0, item);
    const type = trackFor(item.kind === 'audio' ? 'audio' : item.kind === 'image' ? 'image' : 'video');
    const probe = clipForMedia(item, '', 0);
    const dur = clipDur(probe);
    let track: string;
    let start: number;
    if (at) {
      const target = at.track ? p.tracks.find((t) => t.id === at.track) : undefined;
      const s0 = Math.max(0, at.start);
      if (at.track === 'new') {
        const t = newTrack(type, p);
        p = insertTrack(p, t);
        track = t.id;
        start = s0;
      } else if (target && target.type === type && !collides(p, target.id, s0, s0 + dur, new Set())) {
        track = target.id;
        start = s0;
      } else {
        ({ p, track } = placeOnFreeTrack(p, type, s0, dur));
        start = s0;
      }
    } else if (type === 'media') {
      let main = [...p.tracks].reverse().find((t) => t.type === 'media');
      if (!main) { main = newTrack('media', p); p = insertTrack(p, main); }
      track = main.id;
      start = p.clips.filter((c) => c.track === main!.id).reduce((m, c) => Math.max(m, clipEnd(c)), 0);
    } else {
      start = editor.get().time;
      ({ p, track } = placeOnFreeTrack(p, type, start, dur));
    }
    clip = { ...probe, track, start };
    return { ...p, clips: [...p.clips, clip] };
  });
  addToProject([item.name]);
  if (clip) select([(clip as Clip).id]);
}

export const TEXT_PRESETS: { id: string; label: string; style: Partial<TextStyle>; y: number; x?: number }[] = [
  { id: 'title', label: 'Title', style: { content: 'Title', size: 120, bold: true }, y: 0.5 },
  { id: 'subtitle', label: 'Subtitle', style: { content: 'Subtitle', size: 56, bold: false }, y: 0.62 },
  { id: 'caption', label: 'Caption', style: { content: 'Caption text', size: 44, bold: true, background: true, shadow: false }, y: 0.85 },
  { id: 'outline', label: 'Outline', style: { content: 'BOLD', size: 140, bold: true, stroke: 6, color: '#ffffff', strokeColor: '#000000', shadow: false, font: 'Impact, "Arial Black", sans-serif' }, y: 0.5 },
  { id: 'lower', label: 'Lower third', style: { content: 'Name Surname\nRole', size: 42, align: 'left', background: true, bgOpacity: 70, shadow: false }, y: 0.8, x: 0.24 },
  { id: 'serif', label: 'Serif', style: { content: 'A quiet moment', size: 84, bold: false, italic: true, font: 'Georgia, serif' }, y: 0.5 },
];

/**
 * Add text at the playhead (or a drop point). `presetId` is a TEXT_PRESETS id,
 * a look id or a title id from text-styles.ts; titles may add several clips
 * (a countdown adds one clip per number, back to back).
 */
export function addText(presetId = 'title', at?: { track: string | null; start: number }) {
  if (isTemplateId(presetId)) { insertTemplate(presetId, at); return; }
  const preset = TEXT_PRESETS.find((t) => t.id === presetId);
  const specs: TextClipSpec[] = preset
    ? [{ text: { ...DEFAULT_TEXT, ...preset.style }, x: preset.x ?? 0.5, y: preset.y, at: 0, dur: TEXT_DURATION, anim: {} }]
    : textClipsFor(presetId, TEXT_DURATION) ?? [{ text: { ...DEFAULT_TEXT, ...TEXT_PRESETS[0].style }, x: 0.5, y: TEXT_PRESETS[0].y, at: 0, dur: TEXT_DURATION, anim: {} }];
  const start = Math.max(0, at?.start ?? editor.get().time);
  const span = Math.max(...specs.map((c) => c.at + c.dur));
  const ids: string[] = [];
  setProject((p0) => {
    let p = p0;
    let track: string;
    const target = at?.track ? p.tracks.find((t) => t.id === at.track && t.type === 'text') : undefined;
    if (at?.track === 'new') { const t = newTrack('text', p); p = insertTrack(p, t); track = t.id; }
    else if (target && !collides(p, target.id, start, start + span, new Set())) track = target.id;
    else ({ p, track } = placeOnFreeTrack(p, 'text', start, span));
    const group = specs.length > 1 ? uid('g') : undefined; // multi-part titles move as one (lib/groups.ts)
    const clips = specs.map((c) => newClip('text', track, start + c.at, c.dur, { text: c.text, x: c.x, y: c.y, anim: c.anim, ...(group ? { group } : {}) }));
    ids.push(...clips.map((c) => c.id));
    return { ...p, clips: [...p.clips, ...clips] };
  });
  select(ids.slice(0, 1), true);
}

// ---------------------------------------------------------------- clip edits

export function updateClip(id: string, patch: Partial<Clip>, key = `clip:${id}`) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }), key);
}

export function updateText(id: string, patch: Partial<TextStyle>) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id && c.text ? { ...c, text: { ...c.text, ...patch } } : c)) }), `text:${id}`);
}

/** Split the selected clips (or every clip under the playhead) at the playhead. */
export function splitAtPlayhead() {
  const s = editor.get();
  const t = s.time;
  const under = (c: Clip) => t > c.start + 0.01 && t < clipEnd(c) - 0.01;
  let targets = s.project.clips.filter((c) => s.selection.includes(c.id) && under(c));
  const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
  if (!targets.length) targets = s.project.clips.filter((c) => under(c) && !locked.has(c.track));
  if (!targets.length) return toast('Move the playhead over a clip to split it');
  const ids = new Set(targets.map((c) => c.id));
  const added: string[] = [];
  setProject((p) => ({
    ...p,
    clips: p.clips.flatMap((c) => {
      if (!ids.has(c.id)) return [c];
      const [left, right] = splitClip(c, t - c.start, uid('c'));
      added.push(right.id);
      return [left, right];
    }),
  }));
  select(added.length === 1 ? added : []);
}

/** Delete clips. With ripple on, later clips on the same track move left to close the gap. */
export function deleteClips(ids = editor.get().selection) {
  if (!ids.length) return;
  const { ripple } = editor.get();
  const gone = new Set(ids);
  setProject((p) => {
    let clips = p.clips.filter((c) => !gone.has(c.id));
    if (ripple) {
      for (const del of p.clips.filter((c) => gone.has(c.id)).sort((a, b) => b.start - a.start)) {
        const d = clipDur(del);
        clips = clips.map((c) => (c.track === del.track && c.start >= clipEnd(del) - 1e-4 ? { ...c, start: c.start - d } : c));
      }
    }
    return { ...p, clips };
  });
  editor.set({ selection: [] });
}

export function duplicateClips(ids = editor.get().selection) {
  if (!ids.length) return;
  const added: string[] = [];
  setProject((p) => {
    let clips = [...p.clips];
    for (const id of ids) {
      const c = clips.find((x) => x.id === id);
      if (!c) continue;
      const proj = { ...p, clips };
      const start = freeStart(proj, c.track, clipEnd(c), clipDur(c), new Set());
      const copy: Clip = { ...c, id: uid('c'), start: start ?? clipEnd(c) };
      if (start === null) continue;
      clips = [...clips, copy];
      added.push(copy.id);
    }
    return { ...p, clips };
  });
  select(added);
}

/** Trim the selected clip's start (Q) or end (W) to the playhead. */
export function trimToPlayhead(side: 'start' | 'end') {
  const s = editor.get();
  const t = s.time;
  const c = s.project.clips.find((x) => s.selection.includes(x.id) && t > x.start && t < clipEnd(x))
    ?? s.project.clips.find((x) => t > x.start && t < clipEnd(x));
  if (!c) return;
  const [left, right] = splitClip(c, t - c.start, c.id);
  setProject((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? (side === 'start' ? { ...right, fadeIn: c.fadeIn, anim: c.anim, transition: c.transition } : { ...left, fadeOut: c.fadeOut, anim: c.anim }) : x)) }));
}

/** Remove empty gaps on a track: clips slide left until they touch. */
export function closeGaps(trackId: string) {
  setProject((p) => {
    let at = 0;
    const moved = new Map<string, number>();
    for (const c of p.clips.filter((x) => x.track === trackId).sort((a, b) => a.start - b.start)) {
      moved.set(c.id, at);
      at += clipDur(c);
    }
    return { ...p, clips: p.clips.map((c) => (moved.has(c.id) ? { ...c, start: moved.get(c.id)! } : c)) };
  });
}

// ---------------------------------------------------------------- tracks

export function addTrack(type: TrackType) {
  setProject((p) => insertTrack(p, newTrack(type, p)));
}

export function updateTrack(id: string, patch: Partial<Track>) {
  setProject((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}

export function deleteTrack(id: string) {
  setProject((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== id), clips: p.clips.filter((c) => c.track !== id) }));
  editor.set((s) => ({ selection: s.selection.filter((cid) => s.project.clips.some((c) => c.id === cid)) }));
}

/** Move a track up (towards the top layer) or down. */
export function moveTrack(id: string, dir: -1 | 1) {
  setProject((p) => {
    const i = p.tracks.findIndex((t) => t.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= p.tracks.length) return p;
    const tracks = [...p.tracks];
    [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
    return { ...p, tracks };
  });
}

export { trackAccepts };
