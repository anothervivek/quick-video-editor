// Undo history as a list of named steps ("Split talk.mp4", "Add text") for the
// History panel. Steps named with labelNext() keep that name; the rest are
// named by comparing the snapshots before and after.

import { editor, redo, undo, Snapshot } from './editor';
import { createStore, useStore } from './store';
import { GradeParams } from './grade';
import { Clip, Project, filterName, isFilter, remapped } from './project';
import { stickerById } from './stickers';
import { effectDef, generatorName } from './shader-defs';

export interface HistoryEntry {
  index: number; // position: 0 = the oldest kept state
  label: string;
  at?: number;
  current: boolean;
  undone: boolean; // in the redo list
}

/** Short name of a clip for step labels. */
export function clipName(c: Clip, p?: Project): string {
  if (c.kind === 'text') return `“${(c.text?.content.split('\n')[0] || 'Text').slice(0, 24)}”`;
  if (c.kind === 'sticker') return stickerById(c.sticker ?? '')?.name ?? 'sticker';
  if (isFilter(c)) return filterName(c);
  if (c.kind === 'effect') return effectDef(p ?? editor.get().project, c.effect?.id)?.name ?? 'effect';
  if (c.kind === 'shader') return generatorName(p ?? editor.get().project, c);
  if (c.kind === 'compound') return p?.compounds?.[c.nest ?? '']?.name ?? 'compound clip';
  return c.media ?? c.kind;
}

const KIND_NOUN: Record<string, string> = { video: 'video', image: 'photo', text: 'text', audio: 'audio', sticker: 'sticker', effect: 'effect', compound: 'compound clip', shader: 'shader', model: '3D model' };

const FIELD_LABEL: [RegExp, string][] = [
  [/^(start|track)$/, 'Move'],
  [/^(in|out)$/, 'Trim'],
  [/^(speed|curve|reverse|preservePitch|freeze|smooth)$/, 'Speed'],
  [/^(x|y|scale|rotation|flipH|flipV|fit)$/, 'Transform'],
  [/^opacity$/, 'Opacity'],
  [/^blend$/, 'Blend mode'],
  [/^text$/, 'Edit text'],
  [/^kf$/, 'Keyframes'],
  [/^anim$/, 'Animation'],
  [/^(fadeIn|fadeOut)$/, 'Fade'],
  [/^transition$/, 'Transition'],
  [/^(volume|audio)$/, 'Audio'],
  [/^crop$/, 'Crop'],
  [/^mask$/, 'Mask'],
  [/^(chroma|removeBg|cutout|matte|matteMedia)$/, 'Cutout'],
  [/^adjust$/, 'Adjust'],
  [/^(effects|effect)$/, 'Effects'],
  [/^stabilize$/, 'Stabilize'],
  [/^shutter$/, 'Motion blur'],
  [/^echo$/, 'Echo copies'],
  [/^shake$/, 'Camera shake'],
  [/^mirrorEdges$/, 'Mirrored edges'],
  [/^matteMedia$/, 'Matte'],
  [/^group$/, 'Group'],
  [/^disabled$/, 'Enable / disable'],
  [/^color$/, 'Label color'],
];

function changedFields(a: Clip, b: Clip): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: string[] = [];
  for (const k of keys) {
    const x = (a as unknown as Record<string, unknown>)[k], y = (b as unknown as Record<string, unknown>)[k];
    if (x !== y && JSON.stringify(x) !== JSON.stringify(y)) out.push(k);
  }
  return out;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** A name for the change from `a` to `b`. */
export function describeChange(a: Snapshot, b: Snapshot): string {
  if (a.project === b.project) return a.params === b.params ? 'Change' : describeLook(a.params, b.params);
  const pa = a.project, pb = b.project;
  const before = new Map(pa.clips.map((c) => [c.id, c]));
  const after = new Map(pb.clips.map((c) => [c.id, c]));
  const added = pb.clips.filter((c) => !before.has(c.id));
  const removed = pa.clips.filter((c) => !after.has(c.id));
  const changed = pb.clips.filter((c) => before.has(c.id) && before.get(c.id) !== c);

  if (added.length && !removed.length) {
    // A split: an existing clip got shorter and a new one of the same source appeared.
    const split = changed.filter((c) => { const o = before.get(c.id)!; return (c.out !== o.out || c.in !== o.in) && added.some((n) => n.media === c.media && n.kind === c.kind); });
    if (split.length && split.length === added.length) return split.length === 1 ? `Split ${clipName(split[0], pb)}` : `Split ${plural(split.length, 'clip')}`;
    if (added.length === 1) return added[0].kind === 'text' ? 'Add text' : `Add ${KIND_NOUN[added[0].kind]} ${added[0].kind === 'video' || added[0].kind === 'audio' || added[0].kind === 'image' || added[0].kind === 'model' ? clipName(added[0]) : ''}`.trim();
    if (added.every((c) => c.group && c.group === added[0].group)) return `Add template (${plural(added.length, 'clip')})`;
    if (changed.some((c) => c.freeze || before.get(c.id)?.freeze) || added.some((c) => c.freeze)) return 'Freeze frame';
    return `Add ${plural(added.length, 'clip')}`;
  }
  if (removed.length && !added.length) return removed.length === 1 ? `Delete ${clipName(removed[0], pa)}` : `Delete ${plural(removed.length, 'clip')}`;
  if (added.length && removed.length) {
    if (added.some((c) => c.kind === 'compound')) return 'Make compound clip';
    if (removed.some((c) => c.kind === 'compound')) return 'Break apart compound clip';
    return `Replace ${plural(removed.length, 'clip')}`;
  }

  if (pa.tracks !== pb.tracks) {
    if (pb.tracks.length > pa.tracks.length) return 'Add track';
    if (pb.tracks.length < pa.tracks.length) return 'Delete track';
    const ids = (p: Project) => p.tracks.map((t) => t.id).join();
    if (ids(pa) !== ids(pb) && !changed.length) return 'Reorder tracks';
    for (let i = 0; i < pb.tracks.length; i++) {
      const x = pa.tracks.find((t) => t.id === pb.tracks[i].id), y = pb.tracks[i];
      if (!x || x === y) continue;
      if (x.name !== y.name) return `Rename track to “${y.name}”`;
      if (!!x.locked !== !!y.locked) return `${y.locked ? 'Lock' : 'Unlock'} ${y.name}`;
      if (x.hidden !== y.hidden) return `${y.hidden ? 'Hide' : 'Show'} ${y.name}`;
      if (x.muted !== y.muted) return `${y.muted ? 'Mute' : 'Unmute'} ${y.name}`;
      if (!!x.solo !== !!y.solo) return `${y.solo ? 'Solo' : 'Unsolo'} ${y.name}`;
      if (x.height !== y.height) return `Resize ${y.name}`;
      if (x.volume !== y.volume || x.pan !== y.pan) return `Mix ${y.name}`;
    }
  }
  if (changed.length) {
    const fields = new Set(changed.flatMap((c) => changedFields(before.get(c.id)!, c)));
    const what = changed.length === 1 ? clipName(changed[0], pb) : plural(changed.length, 'clip');
    const only = (...ks: string[]) => [...fields].every((f) => ks.includes(f));
    if (changed.some((c) => { const o = before.get(c.id)!; return remapped(c) !== remapped(o) || (c.start === o.start && c.track === o.track && c.out === o.out && JSON.stringify(c.kf?.time) !== JSON.stringify(o.kf?.time)); })) return `Time remap ${what}`;
    if (only('start', 'track', 'kf')) return `Move ${what}`;
    if (only('start', 'in', 'out', 'kf', 'clock', 'fadeIn', 'fadeOut', 'transition', 'curve') && (fields.has('in') || fields.has('out'))) return `Trim ${what}`;
    if (only('group')) return changed.some((c) => c.group) ? `Group ${what}` : `Ungroup ${what}`;
    if (only('disabled')) return `${changed.every((c) => c.disabled) ? 'Disable' : 'Enable'} ${what}`;
    for (const [re, label] of FIELD_LABEL) if ([...fields].some((f) => re.test(f))) return `${label} ${what}`;
    return `Edit ${what}`;
  }
  if (pa.markers !== pb.markers) return pb.markers.length > pa.markers.length ? 'Add marker' : pb.markers.length < pa.markers.length ? 'Delete marker' : 'Edit marker';
  if (pa.canvas !== pb.canvas) return 'Project settings';
  if (pa.masterVolume !== pb.masterVolume) return 'Master volume';
  if (pa.compounds !== pb.compounds) return 'Edit compound clip';
  if (pa.name !== pb.name) return 'Rename project';
  return 'Change';
}

function describeLook(a: GradeParams, b: GradeParams): string {
  const keys = Object.keys(b) as (keyof GradeParams)[];
  const k = keys.find((x) => JSON.stringify(a[x]) !== JSON.stringify(b[x]));
  const names: Record<string, string> = { light: 'Look: light', color: 'Look: color', lut: 'Look: LUT', finish: 'Look: finish', curves: 'Look: curves', wheels: 'Look: color wheels', hsl: 'Look: HSL' };
  return (k && names[k as string]) || 'Color look';
}

const nameCache = new WeakMap<Snapshot, Map<Snapshot, string>>();
function cachedDescribe(a: Snapshot, b: Snapshot): string {
  let m = nameCache.get(a);
  if (!m) { m = new Map(); nameCache.set(a, m); }
  let v = m.get(b);
  if (!v) { v = describeChange(a, b); m.set(b, v); }
  return v;
}

/** Every step: the starting state, the steps done, then the undone (redo) steps. */
export function historyEntries(): HistoryEntry[] {
  const s = editor.get();
  const cur: Snapshot = { params: s.params, project: s.project };
  const states: Snapshot[] = [...s.past, cur, ...s.future];
  const k = s.past.length;
  const out: HistoryEntry[] = [{ index: 0, label: s.past.length >= 100 ? 'Earlier steps' : 'Start', current: k === 0, undone: false }];
  for (let i = 1; i < states.length; i++) {
    // Done steps keep their label on the snapshot before them, undone steps on themselves.
    const label = i <= k ? s.past[i - 1].label : states[i].label;
    const at = i <= k ? s.past[i - 1].at : states[i].at;
    out.push({ index: i, label: label || cachedDescribe(states[i - 1], states[i]), at, current: i === k, undone: i > k });
  }
  return out;
}

/** Go to step `index` of historyEntries() (undo or redo as many times as needed). */
export function jumpToHistory(index: number) {
  const k = editor.get().past.length;
  if (index < k) for (let i = 0; i < k - index; i++) undo();
  else for (let i = 0; i < index - k; i++) redo();
}

// ---------------------------------------------------------------- panel / palette visibility


export const editingUi = createStore<{ history: boolean; palette: boolean }>({ history: localStorage.getItem('qve.history.open') === '1', palette: false });
export const useEditingUi = <U>(sel: (s: { history: boolean; palette: boolean }) => U) => useStore(editingUi, sel);
export function toggleHistory(open = !editingUi.get().history) {
  editingUi.set({ history: open });
  localStorage.setItem('qve.history.open', open ? '1' : '0');
}
export function togglePalette(open = !editingUi.get().palette) {
  editingUi.set({ palette: open });
}
