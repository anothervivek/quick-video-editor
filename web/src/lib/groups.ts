// Clip groups: clips that share `group` select, move, trim and delete as one.
// Clicking a grouped clip selects the whole group; ⌥-click (or double-click)
// picks a single member to edit inside the group.

import { editor, labelNext, setProject, toast } from './editor';
import { Clip, Project, clipEnd, uid } from './project';
import { isLocked } from './track-tools';

const EDGE_EPS = 1 / 240;

export const groupOf = (c: Clip | undefined) => c?.group ?? null;

/** Every clip of a group. */
export function groupMembers(p: Project, group: string | null | undefined): Clip[] {
  return group ? p.clips.filter((c) => c.group === group) : [];
}

/** `ids` plus every other member of the groups they belong to (locked clips left out). */
export function withGroups(p: Project, ids: string[]): string[] {
  const out = new Set(ids);
  const groups = new Set(p.clips.filter((c) => c.group && out.has(c.id)).map((c) => c.group!));
  if (!groups.size) return ids;
  for (const c of p.clips) if (c.group && groups.has(c.group) && !isLocked(p, c)) out.add(c.id);
  return [...out];
}

/** Is every member of the clip's group selected (the group acts as one)? Members on locked tracks don't count: they can't be. */
export function wholeGroupSelected(p: Project, c: Clip, selection: string[]): boolean {
  if (!c.group) return false;
  return groupMembers(p, c.group).every((m) => selection.includes(m.id) || isLocked(p, m));
}

/** Group the clips (at least two). Clips already in other groups join the new one. Returns the group id. */
export function groupClips(ids = editor.get().selection): string | null {
  const p = editor.get().project;
  const all = new Set(withGroups(p, ids));
  const picked = p.clips.filter((c) => all.has(c.id) && !isLocked(p, c));
  if (picked.length < 2) { toast('Select two or more clips to group them'); return null; }
  const g = uid('g');
  const set = new Set(picked.map((c) => c.id));
  labelNext(`Group ${picked.length} clips`);
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (set.has(c.id) ? { ...c, group: g } : c)) }));
  editor.set({ selection: [...set] });
  return g;
}

/** Ungroup the groups of the clips; they stay selected. */
export function ungroupClips(ids = editor.get().selection): number {
  const p = editor.get().project;
  const groups = new Set(p.clips.filter((c) => ids.includes(c.id) && c.group).map((c) => c.group!));
  if (!groups.size) { toast('The selection has no group'); return 0; }
  labelNext(groups.size > 1 ? `Ungroup ${groups.size} groups` : 'Ungroup');
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (c.group && groups.has(c.group) ? { ...c, group: undefined } : c)) }));
  return groups.size;
}

/** Click on a clip: the clip and its group (single = just the clip, for editing inside a group). */
export function clickSelection(p: Project, c: Clip, single: boolean): string[] {
  return single || !c.group ? [c.id] : withGroups(p, [c.id]);
}

/**
 * The clips a trim of `c`'s edge moves together: when its whole group is
 * selected, every member whose same edge lines up with it (a template's clips
 * that all end together trim as one); otherwise just `c`.
 */
export function trimTargets(p: Project, c: Clip, side: 'l' | 'r', selection: string[]): Clip[] {
  if (!wholeGroupSelected(p, c, selection)) return [c];
  const edge = side === 'l' ? c.start : clipEnd(c);
  return groupMembers(p, c.group).filter((m) => !isLocked(p, m) && Math.abs((side === 'l' ? m.start : clipEnd(m)) - edge) < EDGE_EPS);
}

/** Groups with their time span and member tracks (for the frames drawn around groups). */
export function groupSpans(p: Project): { id: string; start: number; end: number; tracks: string[]; clips: string[] }[] {
  const map = new Map<string, { id: string; start: number; end: number; tracks: Set<string>; clips: string[] }>();
  for (const c of p.clips) {
    if (!c.group) continue;
    let g = map.get(c.group);
    if (!g) { g = { id: c.group, start: c.start, end: clipEnd(c), tracks: new Set(), clips: [] }; map.set(c.group, g); }
    g.start = Math.min(g.start, c.start);
    g.end = Math.max(g.end, clipEnd(c));
    g.tracks.add(c.track);
    g.clips.push(c.id);
  }
  return [...map.values()].filter((g) => g.clips.length > 1).map((g) => ({ ...g, tracks: [...g.tracks] }));
}
