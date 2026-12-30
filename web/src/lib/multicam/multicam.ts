// Audio sync and multicam.
//
// Sync: the server cross-correlates the clips' sound (server/sync.js) and the
// clips are moved so the same moment lines up on the timeline.
//
// Multicam: synced clips become one multicam (project.multicams). Its video
// is a run of ordinary video clips on one track, each showing one angle
// (clip.mc = {group, source}) and muted; its sound is an audio clip from the
// chosen source (an external mic or one camera). Because the pieces are plain
// clips, the preview and the export match by construction, and trims, cuts
// and the transcript work on them like on any clip. Switching angles swaps a
// piece's media and moves its in/out along the group's shared clock:
//   group time = source time + source.zero
//
// All edits are exported functions (UI, shortcuts and MCP tools call them).

import { editor, labelNext, setProject, toast } from '../editor';
import { select } from '../actions';
import { splitClip } from '../anim';
import { createStore } from '../store';
import { Clip, MulticamGroup, MulticamSource, Project, TrackType, clipDur, clipEnd, collides, insertTrack, newClip, newTrack, uid, soundless, withClock } from '../project';

export interface SyncResult { clip: string; media: string; offset: number; confidence: number; ref: boolean; error?: string }
export interface MulticamState { lastSync: SyncResult[] | null; busy: boolean }
export const multicamStore = createStore<MulticamState>({ lastSync: null, busy: false });

const EPS = 1e-3;
const fps = () => editor.get().project.canvas.fps || 30;
const mediaInfo = (name?: string) => editor.get().media.find((m) => m.name === name);
const hasSound = (c: Clip) => c.kind === 'audio' || (c.kind === 'video' && !!mediaInfo(c.media)?.hasAudio);

function freeTrack(p: Project, type: TrackType, start: number, end: number, ignore: Set<string>): { p: Project; track: string } {
  const free = p.tracks.find((t) => t.type === type && !t.locked && !collides(p, t.id, start, end, ignore));
  if (free) return { p, track: free.id };
  const t = newTrack(type, p);
  return { p: insertTrack(p, t), track: t.id };
}

// ---------------------------------------------------------------- sync by audio

/** Offsets of media files against `ref` from their sound (server/sync.js). */
export async function measureOffsets(ref: string, others: string[]): Promise<{ media: string; offset: number; confidence: number; error?: string }[]> {
  const res = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref, others }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Sync failed (${res.status})`);
  return body.results;
}

/** Clips that can be synced: video or audio with sound, constant 1x speed, not reversed. */
export function syncable(p: Project, ids: string[]): { clips: Clip[]; problem: string | null } {
  const clips = p.clips.filter((c) => ids.includes(c.id) && (c.kind === 'video' || c.kind === 'audio') && c.media);
  if (clips.length < 2) return { clips, problem: 'Select two or more video or audio clips of the same moment' };
  const silent = clips.find((c) => !hasSound(c));
  if (silent) return { clips, problem: `${silent.media} has no sound to sync by` };
  const odd = clips.find((c) => c.reverse || soundless(c) || (c.curve && c.curve.length > 1) || Math.abs((c.speed || 1) - 1) > 1e-6);
  if (odd) return { clips, problem: `${odd.media}: set its speed to 1x (and turn off reverse) before syncing` };
  if (new Set(clips.map((c) => c.media)).size < 2) return { clips, problem: 'These clips come from the same file' };
  return { clips, problem: null };
}

/**
 * Line the clips up by their sound. The reference (the clip with the longest
 * recording, unless `refId`) stays put; the others move (onto their own
 * tracks when they'd overlap). Returns the measured offsets.
 */
export async function syncByAudio(ids: string[] = editor.get().selection, refId?: string): Promise<SyncResult[]> {
  const p0 = editor.get().project;
  const { clips, problem } = syncable(p0, ids);
  if (problem) throw new Error(problem);
  const ref = clips.find((c) => c.id === refId)
    ?? [...clips].sort((a, b) => (mediaInfo(b.media)?.duration ?? 0) - (mediaInfo(a.media)?.duration ?? 0))[0];
  multicamStore.set({ busy: true });
  try {
    const others = [...new Set(clips.filter((c) => c.media !== ref.media).map((c) => c.media!))];
    const measured = await measureOffsets(ref.media!, others);
    const off = new Map(measured.map((m) => [m.media, m]));
    const results: SyncResult[] = clips.map((c) => {
      if (c.media === ref.media) return { clip: c.id, media: c.media!, offset: c.id === ref.id ? 0 : NaN, confidence: 1, ref: c.id === ref.id };
      const m = off.get(c.media!);
      return { clip: c.id, media: c.media!, offset: m?.offset ?? NaN, confidence: m?.confidence ?? 0, ref: false, ...(m?.error ? { error: m.error } : {}) };
    });
    applySync(ref.id, results);
    multicamStore.set({ lastSync: results });
    return results;
  } finally {
    multicamStore.set({ busy: false });
  }
}

/** Move clips to their synced places. `offset` = seconds the clip's recording started after the reference's. */
export function applySync(refId: string, results: { clip: string; offset: number }[]) {
  labelNext(`Sync ${results.length} clips by audio`);
  setProject((p0) => {
    const ref = p0.clips.find((c) => c.id === refId);
    if (!ref) return p0;
    const want = new Map<string, number>();
    for (const r of results) {
      const c = p0.clips.find((x) => x.id === r.clip);
      if (!c || !Number.isFinite(r.offset)) continue;
      want.set(c.id, c.id === refId ? c.start : ref.start - ref.in + r.offset + c.in);
    }
    // Nothing may start before 0: move the whole set later if needed.
    const shift = Math.max(0, -Math.min(...want.values()));
    const moving = new Set(want.keys());
    let p: Project = { ...p0, clips: p0.clips.filter((c) => !moving.has(c.id)) };
    // The reference first (keeps its track), then the others, each on a track where it fits.
    const order = [...want.keys()].sort((a, b) => (a === refId ? -1 : b === refId ? 1 : 0));
    for (const id of order) {
      const c = p0.clips.find((x) => x.id === id)!;
      const start = want.get(id)! + shift;
      const end = start + clipDur(c);
      let track = c.track;
      if (collides(p, track, start, end, new Set())) ({ p, track } = freeTrack(p, c.kind === 'audio' ? 'audio' : 'media', start, end, new Set()));
      p = { ...p, clips: [...p.clips, { ...c, start, track }] };
    }
    return p;
  });
}

// ---------------------------------------------------------------- multicam

export const groupOf = (p: Project, id: string | undefined): MulticamGroup | undefined => p.multicams?.find((g) => g.id === id);
export const angleLabel = (g: MulticamGroup, source: number) => g.sources[source]?.label ?? `Camera ${source + 1}`;
/** Indices of the group's camera angles. */
export const angles = (g: MulticamGroup) => g.sources.map((s, i) => (s.kind === 'video' ? i : -1)).filter((i) => i >= 0);

/**
 * Make a multicam from synced clips (their places on the timeline are the
 * sync). Videos become angles; `audioClipId` (default: an audio-only clip,
 * else the first camera) gives the sound. The cameras' own sound is muted.
 * Returns the group id.
 */
export function createMulticam(ids: string[] = editor.get().selection, audioClipId?: string, name?: string): string {
  const p0 = editor.get().project;
  const picked = p0.clips.filter((c) => ids.includes(c.id) && (c.kind === 'video' || c.kind === 'audio') && c.media);
  const videos = picked.filter((c) => c.kind === 'video').sort((a, b) => p0.tracks.findIndex((t) => t.id === b.track) - p0.tracks.findIndex((t) => t.id === a.track) || a.start - b.start);
  if (videos.length < 2) throw new Error('Select two or more synced camera clips (and the mic recording, if any)');
  if (picked.some((c) => c.reverse || soundless(c) || Math.abs((c.speed || 1) - 1) > 1e-6 || (c.curve && c.curve.length > 1))) throw new Error('Multicam clips play at 1x: reset speed and reverse first');
  const audioClip = picked.find((c) => c.id === audioClipId) ?? picked.find((c) => c.kind === 'audio') ?? videos.find(hasSound);
  const sources: MulticamSource[] = videos.map((c, i) => ({ media: c.media!, zero: c.start - c.in, label: `Camera ${i + 1}`, kind: 'video' }));
  let audio = -1;
  if (audioClip?.kind === 'audio') { sources.push({ media: audioClip.media!, zero: audioClip.start - audioClip.in, label: audioLabel(audioClip.media!), kind: 'audio' }); audio = sources.length - 1; }
  else if (audioClip) audio = videos.indexOf(audioClip);
  const vStart = Math.min(...videos.map((c) => c.start)), vEnd = Math.max(...videos.map(clipEnd));
  // On whole frames, so cuts land between two frames.
  const f = fps();
  const G0 = Math.ceil((audioClip ? Math.max(vStart, audioClip.start) : vStart) * f - 1e-6) / f;
  const G1 = Math.floor((audioClip ? Math.min(vEnd, clipEnd(audioClip)) : vEnd) * f + 1e-6) / f;
  if (G1 - G0 < 0.5) throw new Error('These clips hardly overlap. Sync them by audio first.');
  const groupId = uid('mc');
  const count = (p0.multicams?.length ?? 0) + 1;
  const group: MulticamGroup = { id: groupId, name: name ?? `Multicam ${count}`, sources, audio };

  // Segments: at each moment the first camera that has footage.
  const edges = [...new Set([G0, G1, ...videos.flatMap((c) => [c.start, clipEnd(c)])].filter((t) => t >= G0 - EPS && t <= G1 + EPS))].sort((a, b) => a - b);
  const segs: { t0: number; t1: number; src: number }[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const a = edges[k], b = edges[k + 1];
    if (b - a < EPS) continue;
    const mid = (a + b) / 2;
    const src = videos.findIndex((c) => mid >= c.start && mid < clipEnd(c));
    if (src < 0) continue;
    const last = segs[segs.length - 1];
    if (last && last.src === src && Math.abs(last.t1 - a) < EPS) last.t1 = b;
    else segs.push({ t0: a, t1: b, src });
  }
  const gone = new Set(picked.map((c) => c.id));
  const base = videos[0];
  labelNext(`Create ${group.name}`);
  let made: string[] = [];
  setProject((p) => {
    let q: Project = { ...p, clips: p.clips.filter((c) => !gone.has(c.id)), multicams: [...(p.multicams ?? []), group] };
    let vTrack = base.track;
    if (collides(q, vTrack, G0, G1, new Set())) ({ p: q, track: vTrack } = freeTrack(q, 'media', G0, G1, new Set()));
    const pieces = segs.map((s) => {
      const src = sources[s.src];
      const v = videos[s.src];
      return { ...v, id: uid('c'), track: vTrack, start: s.t0, in: s.t0 - src.zero, out: s.t1 - src.zero, fadeIn: 0, fadeOut: 0, transition: null, anim: {}, kf: {}, audio: { ...v.audio, mute: true }, mc: { group: groupId, source: s.src } } as Clip;
    });
    q = { ...q, clips: [...q.clips, ...pieces] };
    if (audio >= 0) {
      const src = sources[audio];
      const from = audioClip!;
      let aTrack = from.kind === 'audio' ? from.track : '';
      if (!aTrack || collides(q, aTrack, G0, G1, new Set())) ({ p: q, track: aTrack } = freeTrack(q, 'audio', G0, G1, new Set()));
      const snd = from.kind === 'audio'
        ? { ...from, id: uid('c'), track: aTrack, start: G0, in: G0 - src.zero, out: G1 - src.zero, mc: { group: groupId, source: audio } }
        : newClip('audio', aTrack, G0, G1 - G0, { media: src.media, in: G0 - src.zero, out: G1 - src.zero, volume: from.volume, audio: { ...from.audio, mute: false }, mc: { group: groupId, source: audio } });
      q = { ...q, clips: [...q.clips, snd] };
    }
    made = pieces.map((c) => c.id);
    // Tracks the sync made for these clips and that are empty now go away.
    const emptied = new Set(picked.map((c) => c.track));
    return { ...q, tracks: q.tracks.filter((t) => !emptied.has(t.id) || q.clips.some((c) => c.track === t.id)) };
  });
  select(made);
  return groupId;
}

function pruneSelection() {
  editor.set((s) => ({ selection: s.selection.filter((id) => s.project.clips.some((c) => c.id === id)) }));
}

const audioLabel = (media: string) => 'Mic · ' + media.replace(/\.[^.]+$/, '');

/** The multicam video piece showing at time t (topmost track first). */
export function segmentAt(p: Project, t: number): Clip | undefined {
  const order = new Map(p.tracks.map((tr, i) => [tr.id, i]));
  return p.clips
    .filter((c) => c.mc && c.kind === 'video' && t >= c.start - EPS && t < clipEnd(c) - EPS)
    .sort((a, b) => (order.get(a.track) ?? 0) - (order.get(b.track) ?? 0))[0];
}

/** The multicam and its clock time at timeline time t (null when no multicam piece is there). */
export function groupTimeAt(p: Project, t: number): { group: MulticamGroup; g: number; piece: Clip } | null {
  const piece = segmentAt(p, t);
  const group = piece && groupOf(p, piece.mc!.group);
  if (!piece || !group) return null;
  const src = group.sources[piece.mc!.source];
  return { group, g: piece.in + (t - piece.start) * (piece.speed || 1) + src.zero, piece };
}

/** The piece moved onto another source along the shared clock, or an error when that source has no footage there. */
export function onSource(p: Project, c: Clip, source: number): Clip | string {
  const g = groupOf(p, c.mc?.group);
  if (!g || !c.mc) return 'Not part of a multicam';
  const from = g.sources[c.mc.source], to = g.sources[source];
  if (!to) return 'No such camera';
  if (source === c.mc.source) return c;
  const d = from.zero - to.zero;
  const inn = c.in + d, out = c.out + d;
  const dur = mediaInfo(to.media)?.duration ?? Infinity;
  if (inn < -0.02 || out > dur + 0.02) return `${to.label} has no footage here`;
  return { ...c, media: to.media, in: Math.max(0, inn), out: Math.min(dur, out), mc: { ...c.mc, source } };
}

/** Join neighbouring pieces of the same multicam that show the same angle again. */
function joinPieces(p: Project, group: string): Project {
  const pieces = p.clips.filter((c) => c.mc?.group === group && c.kind === 'video').sort((a, b) => a.start - b.start);
  const drop = new Set<string>();
  const grow = new Map<string, Clip>();
  let cur = null as Clip | null;
  for (const c of pieces) {
    const prev: Clip | null = cur;
    if (prev && prev.track === c.track && prev.mc!.source === c.mc!.source && Math.abs(clipEnd(prev) - c.start) < EPS && Math.abs(prev.out - c.in) < 2e-3 && !c.transition && !Object.keys(prev.kf).length && !Object.keys(c.kf).length) {
      cur = withClock({ ...prev, out: c.out, fadeOut: c.fadeOut }, prev.clock?.at ?? 0, c.clock?.after ?? 0);
      grow.set(cur.id, cur);
      drop.add(c.id);
    } else cur = c;
  }
  if (!drop.size) return p;
  return { ...p, clips: p.clips.filter((c) => !drop.has(c.id)).map((c) => grow.get(c.id) ?? c) };
}

/**
 * Show `source` over timeline [from, to) of a piece (clamped to where that
 * source has footage): the piece is cut at the range edges and the middle
 * switches. Returns the new project, or an error message.
 */
export function withAngle(p: Project, pieceId: string, source: number, from: number, to: number): Project | string {
  const piece = p.clips.find((x) => x.id === pieceId);
  const g = piece && groupOf(p, piece.mc?.group);
  if (!piece || !g || !piece.mc) return 'Pick a multicam clip';
  const to_ = g.sources[source];
  if (!to_) return 'No such camera';
  if (piece.mc.source === source) return p;
  const zf = g.sources[piece.mc.source].zero;
  const dur = mediaInfo(to_.media)?.duration ?? Infinity;
  // Where the target source has footage, in timeline time along this piece.
  const tlOf = (gt: number) => piece.start + (gt - zf - piece.in) / (piece.speed || 1);
  const frame = 1 / fps();
  let a = Math.max(from, piece.start, tlOf(to_.zero));
  let b = Math.min(to, clipEnd(piece), tlOf(to_.zero + dur));
  if (a - piece.start < frame) a = piece.start;
  if (clipEnd(piece) - b < frame) b = clipEnd(piece);
  if (b - a < frame) return `${to_.label} has no footage here`;
  const parts: Clip[] = [];
  let rest = piece;
  if (a > piece.start + EPS) { const [l, r] = splitClip(rest, a - rest.start, uid('c')); parts.push(l); rest = { ...r, fadeIn: 0 }; }
  let tail: Clip | null = null;
  if (b < clipEnd(piece) - EPS) { const [l, r] = splitClip(rest, b - rest.start, uid('c')); rest = l; tail = { ...r, fadeIn: 0 }; }
  const moved = onSource(p, rest, source);
  if (typeof moved === 'string') return moved;
  parts.push(moved);
  if (tail) parts.push(tail);
  return joinPieces({ ...p, clips: [...p.clips.filter((x) => x.id !== piece.id), ...parts] }, g.id);
}

/** Show `source` in a whole piece (as far as that source has footage). Returns an error message or null. */
export function setPieceAngle(clipId: string, source: number): string | null {
  const p = editor.get().project;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c?.mc) return 'Pick a multicam clip';
  const next = withAngle(p, clipId, source, c.start, clipEnd(c));
  if (typeof next === 'string') return next;
  if (next === p) return null;
  labelNext(`Show ${angleLabel(groupOf(p, c.mc.group)!, source)}`);
  setProject(() => next);
  pruneSelection();
  return null;
}

/**
 * Switch to `source` at timeline time `at` (the playhead). With `cut`, the
 * piece under the playhead is cut there and the rest of it shows the new
 * angle (live switching while playing); without, the whole piece changes.
 * Returns an error message or null.
 */
export function switchAngle(source: number, opts: { cut?: boolean; at?: number } = {}): string | null {
  const p = editor.get().project;
  const at = Math.round((opts.at ?? editor.get().time) * fps()) / fps(); // cuts land between frames
  const piece = segmentAt(p, at);
  if (!piece) return 'Move the playhead over a multicam clip';
  if (piece.mc!.source === source) return null;
  if (!opts.cut) return setPieceAngle(piece.id, source);
  const g = groupOf(p, piece.mc!.group)!;
  const next = withAngle(p, piece.id, source, at, clipEnd(piece));
  if (typeof next === 'string') return next;
  labelNext(`Cut to ${angleLabel(g, source)}`);
  setProject(() => next);
  pruneSelection();
  return null;
}

/** Take the multicam's sound from another source (a camera or the mic). */
export function setMulticamAudio(groupId: string, source: number): string | null {
  const p = editor.get().project;
  const g = groupOf(p, groupId);
  if (!g || !g.sources[source]) return 'No such source';
  const pieces = p.clips.filter((c) => c.mc?.group === groupId && c.kind === 'audio');
  const moved = new Map<string, Clip>();
  for (const c of pieces) {
    const m = onSource(p, c, source);
    if (typeof m === 'string') return m;
    moved.set(c.id, m);
  }
  labelNext(`Sound from ${angleLabel(g, source)}`);
  setProject((q) => ({
    ...q,
    clips: q.clips.map((c) => moved.get(c.id) ?? c),
    multicams: (q.multicams ?? []).map((x) => (x.id === groupId ? { ...x, audio: source } : x)),
  }));
  return null;
}

export function renameMulticam(groupId: string, name: string) {
  setProject((p) => ({ ...p, multicams: (p.multicams ?? []).map((g) => (g.id === groupId ? { ...g, name: name.trim() || g.name } : g)) }), `mc-name:${groupId}`);
}

export function renameAngle(groupId: string, source: number, label: string) {
  setProject((p) => ({
    ...p,
    multicams: (p.multicams ?? []).map((g) => (g.id === groupId ? { ...g, sources: g.sources.map((s, i) => (i === source ? { ...s, label: label.trim() || s.label } : s)) } : g)),
  }), `mc-angle:${groupId}:${source}`);
}

/** Pieces of a multicam in timeline order: [{clip, source}] (for lists and MCP). */
export function multicamCuts(p: Project, groupId: string): { clip: string; start: number; end: number; source: number }[] {
  return p.clips.filter((c) => c.mc?.group === groupId && c.kind === 'video').sort((a, b) => a.start - b.start)
    .map((c) => ({ clip: c.id, start: c.start, end: clipEnd(c), source: c.mc!.source }));
}

/** Multicams that still have pieces on the timeline. */
export function liveMulticams(p: Project): MulticamGroup[] {
  return (p.multicams ?? []).filter((g) => p.clips.some((c) => c.mc?.group === g.id));
}

export function reportSwitch(err: string | null) {
  if (err) toast(err);
}
