// Track and clip housekeeping: lock, rename, reorder and size tracks; color
// labels; enable / disable clips (disabled clips don't play or export).

import { editor, labelNext, setProject, toast } from './editor';
import { Clip, Project, Track } from './project';

export interface ClipColor { id: string; name: string; hex: string }

/** Color labels (our own names). */
export const CLIP_COLORS: ClipColor[] = [
  { id: 'coral', name: 'Coral', hex: '#ff6b6b' },
  { id: 'amber', name: 'Amber', hex: '#ffb020' },
  { id: 'lime', name: 'Lime', hex: '#a3e635' },
  { id: 'mint', name: 'Mint', hex: '#34d399' },
  { id: 'sky', name: 'Sky', hex: '#38bdf8' },
  { id: 'iris', name: 'Iris', hex: '#8b7cf6' },
  { id: 'rose', name: 'Rose', hex: '#f472b6' },
  { id: 'slate', name: 'Slate', hex: '#94a3b8' },
];
export const colorById = (id: string | undefined) => CLIP_COLORS.find((c) => c.id === id);

export const TRACK_MIN_H = 26;
export const TRACK_MAX_H = 160;

// ---------------------------------------------------------------- locks

export const trackOf = (p: Project, c: Clip): Track | undefined => p.tracks.find((t) => t.id === c.track);
export const isLocked = (p: Project, c: Clip) => !!trackOf(p, c)?.locked;
/** The ids not on locked tracks. */
export const unlockedIds = (p: Project, ids: string[]) => ids.filter((id) => { const c = p.clips.find((x) => x.id === id); return !!c && !isLocked(p, c); });

const trackName = (p: Project, id: string) => p.tracks.find((t) => t.id === id)?.name ?? 'track';

export function setTrackLocked(id: string, locked: boolean) {
  const p = editor.get().project;
  if (!p.tracks.some((t) => t.id === id)) return;
  labelNext(`${locked ? 'Lock' : 'Unlock'} ${trackName(p, id)}`);
  setProject((q) => ({ ...q, tracks: q.tracks.map((t) => (t.id === id ? { ...t, locked } : t)) }));
  // Locked clips can't stay selected.
  if (locked) editor.set((s) => ({ selection: s.selection.filter((cid) => s.project.clips.find((c) => c.id === cid)?.track !== id) }));
}

export const toggleTrackLock = (id: string) => setTrackLocked(id, !editor.get().project.tracks.find((t) => t.id === id)?.locked);

export function renameTrack(id: string, name: string) {
  setProject((q) => ({ ...q, tracks: q.tracks.map((t) => (t.id === id ? { ...t, name } : t)) }), `track:${id}`);
}

/** Move a track to position `index` (0 = top layer). */
export function moveTrackTo(id: string, index: number) {
  const p = editor.get().project;
  const from = p.tracks.findIndex((t) => t.id === id);
  if (from < 0) return;
  const to = Math.max(0, Math.min(p.tracks.length - 1, index));
  if (to === from) return;
  labelNext(`Move ${trackName(p, id)}`);
  setProject((q) => {
    const tracks = q.tracks.filter((t) => t.id !== id);
    tracks.splice(to, 0, q.tracks[from]);
    return { ...q, tracks };
  });
}

/** Row height of a track (px); null goes back to the default. */
export function setTrackHeight(id: string, h: number | null, key = `trackh:${id}`) {
  setProject((q) => ({
    ...q,
    tracks: q.tracks.map((t) => {
      if (t.id !== id) return t;
      if (h === null) { const { height: _h, ...rest } = t; return rest; }
      return { ...t, height: Math.round(Math.max(TRACK_MIN_H, Math.min(TRACK_MAX_H, h))) };
    }),
  }), key);
}

// ---------------------------------------------------------------- clip labels and enable

const label1 = (cs: Clip[]) => (cs.length === 1 ? (cs[0].kind === 'text' ? cs[0].text?.content.split('\n')[0] || 'text' : cs[0].media ?? cs[0].kind) : `${cs.length} clips`);

/** Color label for clips (null clears it). */
export function setClipColor(ids: string[] = editor.get().selection, color: string | null) {
  const p = editor.get().project;
  const targets = p.clips.filter((c) => ids.includes(c.id));
  if (!targets.length) return;
  const set = new Set(targets.map((c) => c.id));
  labelNext(color ? `Label ${label1(targets)} ${colorById(color)?.name ?? color}` : `Clear label on ${label1(targets)}`);
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (set.has(c.id) ? { ...c, color: color ?? undefined } : c)) }));
}

/** Enable or disable clips; without `enabled` it toggles (all disabled -> enable, otherwise disable). */
export function setClipsEnabled(ids: string[] = editor.get().selection, enabled?: boolean) {
  const p = editor.get().project;
  const targets = p.clips.filter((c) => ids.includes(c.id) && !isLocked(p, c));
  if (!targets.length) { toast('Select the clips to enable or disable'); return; }
  const on = enabled ?? targets.every((c) => c.disabled);
  const set = new Set(targets.map((c) => c.id));
  labelNext(`${on ? 'Enable' : 'Disable'} ${label1(targets)}`);
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (set.has(c.id) ? { ...c, disabled: on ? undefined : true } : c)) }));
  toast(on ? 'Enabled: plays and exports again' : 'Disabled: skipped in the preview and the export');
}
