// Clip audio settings: the effect rack, sound types (roles), presets and the
// simple "quick" sliders that edit rack effects for you.
// The effect catalog itself is shared with the server (shared/audiofx.js).

import * as shared from '../../../../shared/audiofx.js';
import { editor, setProject, toast } from '../editor';
import { fxAuto, remapFxKeys, withoutFxKeys } from './automation';
import { AudioFx, AudioRole, Clip, ClipAudio, DEFAULT_CLIP_AUDIO, DEFAULT_DUCK, Project, SoftClip, Track, uid } from '../project';

export interface EqBand { n: number; type: 'lowshelf' | 'bell' | 'highshelf'; label: string; f: number }
export interface EqPreset { id: string; name: string; params: Record<string, number> }
export interface AudioPresetDef {
  id: string; name: string; role: string; hint: string; fx: [string, Record<string, number>][];
  normalize: number | null; duck?: { on: boolean; amount: number };
}
const { AUDIO_EFFECTS, EFFECT_ORDER, CLASSIC_DENOISE, specOf } = shared;
export const EQ_BANDS = shared.EQ_BANDS as EqBand[];
export const EQ_PRESETS = shared.EQ_PRESETS as unknown as EqPreset[];
export const AUDIO_PRESETS = shared.AUDIO_PRESETS as unknown as AudioPresetDef[];
export const defaultFxParams = (id: string) => shared.defaultFxParams(id) as Record<string, number>;
export const eqResponse = (params: Record<string, number>, freqs: number[], band?: number) => shared.eqResponse(params, freqs, band) as number[];
export const filterResponse = (params: Record<string, number>, freqs: number[]) => shared.filterResponse(params, freqs) as number[];
export const cutResponse = (params: Record<string, number>, freqs: number[]) => shared.cutResponse(params, freqs) as number[];
export { EFFECT_ORDER };

export interface FxParam {
  key: string; label: string; min: number; max: number; step?: number; def: number; unit?: string; hint?: string;
  options?: { value: number; label: string }[];
  /** Keyframes may move it; `log`: on a log scale. */
  anim?: boolean; log?: boolean;
}
export interface FxDef { id: string; name: string; group: string; hint: string; params: FxParam[] }
export const fxDef = (id: string): FxDef | undefined => (AUDIO_EFFECTS as Record<string, FxDef>)[id];
export const FX_LIST: FxDef[] = EFFECT_ORDER.map((id: string) => fxDef(id)!).filter(Boolean);

/** Voice effect ids the server knows (labels live in the Audio tab). */
export const VOICE_IDS = ['none', 'chipmunk', 'deep', 'robot', 'echo', 'telephone', 'megaphone', 'hall'];
const VOICE_SET: Record<string, true> = Object.fromEntries(VOICE_IDS.map((v) => [v, true as const]));

export interface Spec { fx: { id: string; params: Record<string, number>; auto?: Record<string, [number, number][]> }[]; voice?: string }

/** The processing spec of a clip (what the processed copy contains, moving params included), or null. */
export function clipSpec(c: Clip, mediaDur = 0): Spec | null {
  if (!c.media || (c.kind !== 'video' && c.kind !== 'audio')) return null;
  return specOf(audioOf(c), VOICE_SET, fxAuto(c, mediaDur)) as Spec | null;
}

export const audioOf = (c: Clip): ClipAudio => c.audio ?? DEFAULT_CLIP_AUDIO;

// ---------------------------------------------------------------- roles

export const ROLES: { id: Exclude<AudioRole, 'auto'>; label: string; hint: string }[] = [
  { id: 'dialogue', label: 'Dialogue', hint: 'Speech, voiceover, interviews' },
  { id: 'music', label: 'Music', hint: 'Songs and music beds' },
  { id: 'sfx', label: 'Effects', hint: 'Sound effects and hits' },
  { id: 'ambience', label: 'Ambience', hint: 'Room tone, nature, crowd' },
];

const SPEECH_NAME = /voice ?over|narrat|speech|dialog|interview|podcast|^say[- ]/i;

/** The role a clip plays: its own choice, or a guess (videos and voiceovers speak, other audio is music). */
export function roleOf(c: Clip): Exclude<AudioRole, 'auto'> {
  const r = audioOf(c).role;
  if (r && r !== 'auto') return r;
  if (c.kind === 'video') return 'dialogue';
  return c.media && SPEECH_NAME.test(c.media) ? 'dialogue' : 'music';
}

// ---------------------------------------------------------------- edits

/** Change the audio settings of clips (undoable; drags with the same key coalesce). Keyframes stay with their effect. */
export function setAudio(ids: string[], fn: (a: ClipAudio, c: Clip) => ClipAudio, key?: string) {
  const set = new Set(ids);
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => {
      if (!set.has(c.id)) return c;
      const old = audioOf(c), audio = fn(old, c);
      return { ...c, audio, kf: remapFxKeys(c.kf, old.fx, audio.fx) };
    }),
  }), key);
}

/** The classic noise reduction switch, moved into the rack on the first rack edit. */
function migrated(a: ClipAudio): ClipAudio {
  if (!a.denoise) return a;
  const fx = a.fx.some((e) => e.id === 'denoise') ? a.fx : [{ id: 'denoise', on: true, params: { ...defaultFxParams('denoise'), ...CLASSIC_DENOISE } }, ...a.fx];
  return { ...a, denoise: false, fx };
}

export const newFx = (id: string, params: Record<string, number> = {}): AudioFx => ({ id, on: true, params: { ...defaultFxParams(id), ...params } });

export function addFx(ids: string[], id: string, params?: Record<string, number>) {
  setAudio(ids, (a0) => {
    const a = migrated(a0);
    return { ...a, fx: [...a.fx, newFx(id, params)] };
  });
}

export function updateFx(clipId: string, index: number, patch: Partial<AudioFx>, key?: string) {
  setAudio([clipId], (a0) => {
    const a = migrated(a0);
    return { ...a, fx: a.fx.map((e, i) => (i === index ? { ...e, ...patch, params: { ...e.params, ...patch.params } } : e)) };
  }, key);
}

export function removeFx(clipId: string, index: number) {
  setAudio([clipId], (a0) => { const a = migrated(a0); return { ...a, fx: a.fx.filter((_, i) => i !== index) }; });
}

/** Back to its default params, without keyframes. */
export function resetFx(clipId: string, index: number) {
  setAudio([clipId], (a) => ({ ...a, fx: a.fx.map((e, i) => (i === index ? { ...e, params: defaultFxParams(e.id) } : e)) }), `fx-reset:${clipId}`);
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, kf: Object.fromEntries(Object.entries(c.kf).filter(([k]) => !k.startsWith(`audio.fx.${index}.`))) } : c)) }), `fx-reset:${clipId}`);
}

export function moveFx(clipId: string, from: number, to: number) {
  setAudio([clipId], (a0) => {
    const a = migrated(a0);
    if (to < 0 || to >= a.fx.length || from === to) return a;
    const fx = [...a.fx];
    const [e] = fx.splice(from, 1);
    fx.splice(to, 0, e);
    return { ...a, fx };
  });
}

/** Everything back to the defaults (volume and fades stay; they live on the clip). */
export function resetAudio(ids: string[]) {
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) ? { ...c, audio: DEFAULT_CLIP_AUDIO, kf: withoutFxKeys(c.kf, true) } : c)) }));
}

/** Apply a whole-clip preset: type, effect rack, loudness and ducking. */
export function applyPreset(ids: string[], presetId: string) {
  const pr = AUDIO_PRESETS.find((x) => x.id === presetId);
  if (!pr) return;
  const next = (a: ClipAudio): ClipAudio => ({
    ...a,
    denoise: false,
    role: pr.role as AudioRole,
    fx: pr.fx.map(([id, params]) => newFx(id, params)),
    normalize: pr.normalize !== null && pr.normalize !== undefined,
    normMode: 'loudness',
    lufs: pr.normalize ?? a.lufs,
    duck: pr.duck ? { ...DEFAULT_DUCK, ...a.duck, ...pr.duck } : { ...a.duck, on: false },
  });
  // The old rack goes, and its keyframes with it.
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (ids.includes(c.id) ? { ...c, audio: next(audioOf(c)), kf: withoutFxKeys(c.kf) } : c)) }));
  toast(`${pr.name} applied${ids.length > 1 ? ` to ${ids.length} clips` : ''}`);
}

// ---------------------------------------------------------------- quick controls

/** One simple slider that edits a rack effect (added when needed, removed at zero). */
export interface Quick {
  id: string; label: string; hint: string; min: number; max: number; step?: number; unit?: string;
  get(a: ClipAudio): number;
  set(a: ClipAudio, v: number): ClipAudio;
}

const find = (a: ClipAudio, id: string) => a.fx.findIndex((e) => e.id === id && e.on);

/** A quick control bound to one param of one effect; 0 removes the effect. */
function bound(id: string, fxId: string, key: string, label: string, hint: string, opts: { min?: number; max?: number; unit?: string; extra?: Record<string, number>; off?: number } = {}): Quick {
  const off = opts.off ?? 0;
  return {
    id, label, hint, min: opts.min ?? 0, max: opts.max ?? 100, unit: opts.unit ?? '%',
    get: (a) => {
      if (fxId === 'denoise' && a.denoise && find(a, 'denoise') < 0) return CLASSIC_DENOISE.amount;
      const i = find(a, fxId);
      return i < 0 ? off : a.fx[i].params[key] ?? off;
    },
    set: (a0, v) => {
      const a = migrated(a0);
      const i = find(a, fxId);
      if (v === off) return i < 0 ? a : { ...a, fx: a.fx.filter((_, j) => j !== i) };
      if (i < 0) return { ...a, fx: insertOrdered(a.fx, newFx(fxId, { ...opts.extra, [key]: v })) };
      return { ...a, fx: a.fx.map((e, j) => (j === i ? { ...e, params: { ...e.params, [key]: v } } : e)) };
    },
  };
}

/** Insert an effect where it belongs in the usual signal order. */
function insertOrdered(fx: AudioFx[], e: AudioFx): AudioFx[] {
  const rank = (id: string) => EFFECT_ORDER.indexOf(id);
  const at = fx.findIndex((x) => rank(x.id) > rank(e.id));
  return at < 0 ? [...fx, e] : [...fx.slice(0, at), e, ...fx.slice(at)];
}

/** "Clarity": a presence lift and a low-mid dip on the equalizer, 0..100. */
const clarity: Quick = {
  id: 'clarity', label: 'Clarity', hint: 'Lifts presence, lowers mud', min: 0, max: 100, unit: '%',
  get: (a) => {
    const i = find(a, 'eq');
    return i < 0 ? 0 : Math.round(Math.max(0, a.fx[i].params.g4 ?? 0) / 6 * 100);
  },
  set: (a0, v) => {
    const a = migrated(a0);
    const g4 = +(v / 100 * 6).toFixed(1), g2 = -(v / 100 * 4).toFixed(1);
    const i = find(a, 'eq');
    if (i < 0) return v ? { ...a, fx: insertOrdered(a.fx, newFx('eq', { f2: 300, q2: 1.2, g2, f4: 3500, q4: 1, g4 })) } : a;
    return { ...a, fx: a.fx.map((e, j) => (j === i ? { ...e, params: { ...e.params, f2: 300, g2, f4: 3500, g4 } } : e)) };
  },
};

const bass: Quick = {
  id: 'bass', label: 'Bass', hint: 'More or less low end', min: -12, max: 12, step: 0.5, unit: 'dB',
  get: (a) => { const i = find(a, 'eq'); return i < 0 ? 0 : a.fx[i].params.g1 ?? 0; },
  set: (a0, v) => {
    const a = migrated(a0);
    const i = find(a, 'eq');
    if (i < 0) return v ? { ...a, fx: insertOrdered(a.fx, newFx('eq', { f1: 100, g1: v })) } : a;
    return { ...a, fx: a.fx.map((e, j) => (j === i ? { ...e, params: { ...e.params, g1: v } } : e)) };
  },
};
const treble: Quick = {
  id: 'treble', label: 'Treble', hint: 'More or less sparkle', min: -12, max: 12, step: 0.5, unit: 'dB',
  get: (a) => { const i = find(a, 'eq'); return i < 0 ? 0 : a.fx[i].params.g6 ?? 0; },
  set: (a0, v) => {
    const a = migrated(a0);
    const i = find(a, 'eq');
    if (i < 0) return v ? { ...a, fx: insertOrdered(a.fx, newFx('eq', { f6: 9000, g6: v })) } : a;
    return { ...a, fx: a.fx.map((e, j) => (j === i ? { ...e, params: { ...e.params, g6: v } } : e)) };
  },
};

const rumble: Quick = {
  id: 'rumble', label: 'Reduce rumble', hint: 'Cuts wind, handling noise and boom', min: 0, max: 100, unit: '%',
  get: (a) => { const i = find(a, 'cut'); const hp = i < 0 ? 0 : a.fx[i].params.hp ?? 0; return hp < 20 ? 0 : Math.round(((hp - 40) / 140) * 100); },
  set: (a0, v) => {
    const a = migrated(a0);
    const i = find(a, 'cut');
    const hp = v <= 0 ? 0 : Math.round(40 + (v / 100) * 140);
    if (i < 0) return v ? { ...a, fx: insertOrdered(a.fx, newFx('cut', { hp, lp: 0 })) } : a;
    const e = a.fx[i];
    if (!hp && !(e.params.lp > 0)) return { ...a, fx: a.fx.filter((_, j) => j !== i) };
    return { ...a, fx: a.fx.map((x, j) => (j === i ? { ...x, params: { ...x.params, hp } } : x)) };
  },
};

const width = bound('width', 'stereo', 'width', 'Stereo width', '0 = mono, 100 = as recorded', { min: 0, max: 200, off: 100 });

export const QUICK: Record<string, Quick> = {
  noise: bound('noise', 'denoise', 'amount', 'Reduce noise', 'Lowers hiss and steady background noise'),
  isolate: bound('isolate', 'isolate', 'amount', 'Isolate voice', 'Removes background noise and music around the voice'),
  rumble,
  clarity,
  deess: bound('deess', 'deess', 'amount', 'Soften "s" sounds', 'De-esser'),
  reverb: bound('reverb', 'reverb', 'mix', 'Reverb', 'Adds a room around the sound', { extra: { size: 1.4 } }),
  bass, treble, width,
};

export const QUICK_FOR: Record<Exclude<AudioRole, 'auto'>, string[]> = {
  dialogue: ['noise', 'isolate', 'rumble', 'clarity', 'deess', 'reverb'],
  music: ['bass', 'treble', 'width', 'reverb'],
  sfx: ['bass', 'treble', 'reverb', 'width'],
  ambience: ['rumble', 'width', 'reverb'],
};

/** Does the clip's audio differ from the defaults (Audio tab dot)? */
export function audioChanged(c: Clip): boolean {
  const a = audioOf(c);
  return c.volume !== 100 || Object.keys(c.kf ?? {}).some((p) => (p === 'volume' || p.startsWith('audio.')) && c.kf[p].length > 0) || a.denoise || a.normalize || a.voice !== 'none'
    || a.gain !== 0 || a.pan !== 0 || a.mute || a.fx.length > 0 || a.role !== 'auto' || a.duck.on;
}

// ---------------------------------------------------------------- tracks

export function setTrack(id: string, patch: Partial<Track>, key?: string) {
  setProject((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), key);
}

export function setMaster(db: number, key = 'master-volume') {
  setProject((p) => ({ ...p, masterVolume: db }), key);
}

/** The master's soft clip (rounds off peaks after the fader). */
export function setSoftClip(patch: Partial<SoftClip>) {
  setProject((p) => ({ ...p, softClip: { on: true, drive: 0, ceiling: -1, ...p.softClip, ...patch } }), 'master-soft-clip');
}

export function toggleSolo(id: string) {
  const t = editor.get().project.tracks.find((x) => x.id === id);
  if (t) setTrack(id, { solo: !t.solo });
}

/** Does any clip on this track make sound? */
export const trackHasSound = (p: Project, t: Track) => t.type === 'audio' || (t.type === 'media' && p.clips.some((c) => c.track === t.id && c.kind === 'video'));

export const fxKey = () => uid('fx');
