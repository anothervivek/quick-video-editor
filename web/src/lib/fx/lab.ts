// The Shader Lab's state and what its buttons do. A shader of the project is
// saved as you type, whenever it compiles; until then the text waits here as a
// draft, so the edit never shows a broken shader and nothing typed gets lost.

import { createStore } from '../store';
import { editor, labelNext, setProject, toast } from '../editor';
import { select } from '../actions';
import { addEffectClip } from '../timeline-actions';
import { applyTransition } from '../library-actions';
import { collides, fpsOf, insertTrack, newClip, newTrack, toFrame, type Clip, type Project, type Track } from '../project';
import { ShaderDef, isShaderId, paramKeys, shaderDefaults } from '../shaders';
import { asOneStep } from '../mcp/registry';
import { checkDef, freeId, slug } from './check';
import { compileErrors, ShaderError } from './compile';
import { myShaders } from './library';
import { dropShader, putShader, shaderRef } from './ops';
import type { SHADER_TEMPLATES } from './templates';

export interface LabState {
  open: boolean;
  /** The shader being looked at, and whether it is the project's or the one in "My shaders". */
  id: string | null;
  from: 'project' | 'mine';
  /** Text that doesn't compile yet, by shader. */
  drafts: Record<string, ShaderDef>;
  errors: Record<string, ShaderError[]>;
  /** Where the sliders stand while trying a shader out. */
  values: Record<string, Record<string, number>>;
}
export const lab = createStore<LabState>({ open: false, id: null, from: 'project', drafts: {}, errors: {}, values: {} });

/** The shader a selected clip uses, to open the Lab on it. */
function selectedShader(): string | null {
  const s = editor.get();
  const c = s.project.clips.find((x) => x.id === (s.selectedTransition ?? s.selection[0]));
  const ids = c ? (s.selectedTransition ? [c.transition?.id] : [c.effect?.id, ...c.effects.map((e) => e.id)]) : [];
  return ids.find((id): id is string => !!id && isShaderId(id) && !!s.project.shaders?.[id]) ?? null;
}

export function openLab(id?: string, from: LabState['from'] = 'project') {
  const have = editor.get().project.shaders ?? {};
  const pick = id ?? selectedShader() ?? (lab.get().id && have[lab.get().id!] ? lab.get().id : Object.keys(have)[0] ?? null);
  editor.set({ playing: false });
  lab.set({ open: true, id: pick, from });
}
export const closeLab = () => lab.set({ open: false });

/** What the Lab shows for a shader: the draft, else the saved one. */
export function labDef(id: string | null, from: LabState['from'], p: Project): ShaderDef | undefined {
  if (!id) return undefined;
  return from === 'mine' ? myShaders.get().map[id] : lab.get().drafts[id] ?? p.shaders?.[id];
}

/** Change the project's shader: saved when it compiles, else kept as a draft with its errors. */
export function editShader(def: ShaderDef) {
  const { [def.id]: _, ...drafts } = lab.get().drafts, checked = checkDef(def, {});
  const errors: ShaderError[] = checked.def ? compileErrors(checked.def) : checked.errors.map((message) => ({ part: 'setup', line: 0, message }));
  if (errors.length || !checked.def) return lab.set({ drafts: { ...drafts, [def.id]: def }, errors: { ...lab.get().errors, [def.id]: errors } });
  lab.set({ drafts, errors: { ...lab.get().errors, [def.id]: [] } });
  const next = checked.def;
  if (JSON.stringify(editor.get().project.shaders?.[def.id]) !== JSON.stringify(next)) { labelNext(`Edit shader ${next.name}`); setProject((p) => putShader(p, next), 'shader:' + def.id); }
}

const taken = () => ({ ...editor.get().project.shaders, ...lab.get().drafts });

function addDef(def: ShaderDef, label: string) {
  labelNext(label);
  setProject((p) => putShader(p, def));
  lab.set({ id: def.id, from: 'project' });
}

export function newShader(t: (typeof SHADER_TEMPLATES)[number]) {
  const { def } = checkDef(t.def, taken());
  if (def) addDef(def, `New shader ${def.name}`);
}

export function duplicateShader(def: ShaderDef) {
  const name = `${def.name} copy`;
  addDef({ ...structuredClone(def), name, id: freeId(slug(name), taken()) }, `Duplicate shader ${def.name}`);
}

/** A shader of "My shaders" into this project, to use or change it here. */
export function copyIn(def: ShaderDef) {
  if (!editor.get().project.shaders?.[def.id]) addDef(def, `Add shader ${def.name}`);
  else lab.set({ id: def.id, from: 'project' });
}

export function removeShader(id: string) {
  const s = lab.get(), { [id]: _, ...drafts } = s.drafts;
  labelNext(`Delete shader ${editor.get().project.shaders?.[id]?.name ?? ''}`);
  setProject((p) => dropShader(p, id));
  lab.set({ drafts, id: Object.keys(editor.get().project.shaders ?? {})[0] ?? null, from: 'project' });
}

// ---------------------------------------------------------------- using one

type Values = Record<string, number>;
const visual = (c?: Clip) => !!c && !['audio', 'effect'].includes(c.kind);

/** The one picture clip that is selected, if any. */
export function targetClip(p: Project, selection: string[]): Clip | undefined {
  const c = selection.length === 1 ? p.clips.find((x) => x.id === selection[0]) : undefined;
  return visual(c) && !p.tracks.find((t) => t.id === c!.track)?.locked ? c : undefined;
}

const bring = (def: ShaderDef) => { if (!editor.get().project.shaders?.[def.id]) setProject((p) => putShader(p, def)); };
const patch = (id: string, fn: (c: Clip) => Partial<Clip>) => setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...fn(c) } : c)) }));

export interface DropPlace { track?: string | null; start?: number }

/** On the timeline: an effect as a layer over everything, a transition at the cut, a generator as a clip. */
export const placeShader = (def: ShaderDef, values?: Values, at?: DropPlace) => asOneStep(async () => {
  bring(def);
  const ref = shaderRef(def, values);
  if (def.kind === 'effect') {
    const id = addEffectClip(def.id, at as never);
    if (id) patch(id, () => ({ effect: ref }));
  } else if (def.kind === 'transition') {
    applyTransition(def.id);
    const into = editor.get().selectedTransition;
    const c = into ? editor.get().project.clips.find((x) => x.id === into) : undefined;
    if (c?.transition?.id === def.id) patch(c.id, (x) => ({ transition: { ...x.transition!, params: ref.params } }));
  } else addGenerator(def, ref.params, at);
}, `Add ${def.name}`);

/** Another effect for a layer that is there. */
export const swapLayer = (clipId: string, def: ShaderDef) => asOneStep(async () => {
  bring(def);
  patch(clipId, (c) => ({ effect: shaderRef(def), kf: Object.fromEntries(Object.entries(c.kf).filter(([k]) => !k.startsWith('effect.'))) }));
}, `Effect layer: ${def.name}`);

/** An effect on one clip. */
export const placeOnClip = (def: ShaderDef, clipId: string, values?: Values) => asOneStep(async () => {
  bring(def);
  patch(clipId, (c) => ({ effects: [...c.effects, shaderRef(def, values)] }));
  toast(`${def.name} added to the clip`);
}, `Add ${def.name}`);

export const GENERATOR_DURATION = 5;
function addGenerator(def: ShaderDef, params: Values, at?: DropPlace) {
  const fps = fpsOf(editor.get().project), start = toFrame(at?.start ?? editor.get().time, fps), dur = toFrame(GENERATOR_DURATION, fps);
  let id = '';
  setProject((p0) => {
    const free = (t: Track) => t.type === 'media' && !t.locked && !collides(p0, t.id, start, start + dur, new Set());
    let p = p0, track = at?.track === 'new' ? undefined : p0.tracks.find((t) => t.id === at?.track && free(t)) ?? p0.tracks.find(free);
    if (!track) { track = newTrack('media', p); p = insertTrack(p, track); }
    const c = newClip('shader', track.id, start, dur, { graded: false, effect: { id: def.id, params } });
    id = c.id;
    return { ...p, clips: [...p.clips, c] };
  });
  select([id], true);
}

/** Make the sliders' positions the shader's own starting values. */
export function valuesAsDefaults(def: ShaderDef, values: Values): ShaderDef {
  const all = { ...shaderDefaults(def), ...values };
  return { ...def, params: def.params.map((p) => { const v = paramKeys(p).map((k) => all[k]); return { ...p, def: v.length > 1 ? v : v[0] }; }) };
}

