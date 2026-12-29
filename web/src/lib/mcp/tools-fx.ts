// FX tools: custom shaders (make, change, use), generated scenes, 3D models,
// the beat grid, many keyframes at once, several tool calls as one step,
// shader packs, and comparing the edit with a reference video.

import guide from '../../../../docs/FX.md?raw';
import { api } from '../api';
import { editor, setProject } from '../editor';
import { clipDur, collides, fpsOf, insertTrack, newClip, newTrack, projectDuration, toFrame, type Clip, type EffectRef, type ModelLook, type Project } from '../project';
import { DEFAULT_MODEL } from '../project';
import { GLSL_HELPERS } from '../effects';
import { ShaderDef, isShaderId, shaderDefaults } from '../shaders';
import { renderFrame } from '../../components/viewer/snapshot';
import { checkDef } from '../fx/check';
import { MAX_BPM, MIN_BPM } from '../fx/beats';
import { beatFromSong } from '../fx/beat-view';
import { compileErrors, errorText } from '../fx/compile';
import { likeness } from '../fx/compare';
import { simplifyKeyframes } from '../fx/keyfit';
import { loadMyShaders, myShaders, readPackFile, saveMyShaders, savePackFile } from '../fx/library';
import { dropShader, putShader, usersOf } from '../fx/ops';
import { mergeShaders, readPack, writePack } from '../fx/pack';
import { SHADER_TEMPLATES } from '../fx/templates';
import { select } from '../actions';
import { cancelJob } from './jobs';
import { clipSummary, findClip, findClips, r3, stamp } from './describe';
import { KEY_ITEM, MAX_KEYS, UNITS, checkProperty, clock, readKeys, readSamples, withKeys } from './keys';
import { projectShader, shaderValues, useShader } from './shader-args';
import { b64 } from './tools-view';
import { Args, ToolResult, arr, bool, defineTools, fail, getTool, ids, int, must, num, obj, reply, runTool, str } from './registry';

const P = () => editor.get().project;
const patchClip = (id: string, fn: (c: Clip) => Clip) => setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? fn(c) : c)) }));

const SHADER_FIELDS: Args = {
  name: str('Name people see'),
  kind: str('effect changes a picture, transition goes from one clip to the next, generator draws a clip of its own', ['effect', 'transition', 'generator']),
  category: str('Group in the library'),
  params: arr(obj({}, [], '{key, label, type: float|int|bool|choice|color|point|angle, def, min, max, step, unit, options}', true), 'Sliders. In GLSL: u_<key>'),
  inputs: arr(obj({}, [], '{key, label, from: clip|matte|below|previous}', true), 'Extra pictures. In GLSL: tex(<key>, uv)'),
  buffers: arr(obj({}, [], '{name, glsl: "vec4 buffer(vec2 uv) {...}", scale}', true), 'Helper pictures drawn first. In GLSL: tex(<name>, uv)'),
  common: str('GLSL functions shared by the buffers and the final pass'),
  glsl: str('Final pass: vec4 effect(vec2 uv), vec4 transition(vec2 uv) or vec4 generate(vec2 uv)'),
  samples: int('Average this many moments of the frame\'s shutter (motion blur)', { min: 1, max: 64 }),
  runup: int('With a "previous" input: earlier frames run before a frame that is jumped to (default 12)', { min: 0, max: 240 }),
  note: str('A note for whoever edits it'),
};

/** Check a definition and compile it. Fails with every problem, or returns it with what is still broken. */
function build(raw: Args, taken: Record<string, unknown>, allowBroken: boolean): { def: ShaderDef; broken: string[] } {
  const { def, errors } = checkDef(raw, taken);
  if (!def) return fail(`The shader isn't complete: ${errors.join('; ')}`);
  const broken = compileErrors(def).map(errorText);
  if (broken.length && !allowBroken) fail(`The shader doesn't compile, nothing was saved (allow_broken keeps it anyway):\n${broken.join('\n')}`);
  return { def, broken };
}

const brief = (d: ShaderDef) => ({
  id: d.id, name: d.name, kind: d.kind, ...(d.category ? { category: d.category } : {}),
  params: d.params.map((p) => ({ key: p.key, type: p.type, def: p.def, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.options ? { options: p.options } : {}) })),
  ...(d.inputs?.length ? { inputs: d.inputs.map((i) => ({ key: i.key, from: i.from })) } : {}),
});

/** The part of docs/FX.md about writing shaders. */
function guideText() {
  const parts = guide.split(/^## /m).slice(1).filter((s) => /^(Shader language|Where shaders are used)/.test(s)).map((s) => '## ' + s.trim());
  const pick = ['effect', 'transition'].map((id) => SHADER_TEMPLATES.find((t) => t.id === id)!.def);
  const helpers = [...GLSL_HELPERS.matchAll(/^(?:float|vec[234]|mat[234])\s+\w+\s*\([^)]*\)/gm)].map((m) => m[0]);
  return `${parts.join('\n\n')}\n\nHelpers that are always there: ${helpers.join('; ')}; vec2 canvasUV(vec2 uv) (where a point of this picture sits on the canvas).\n\n## Examples (arguments of create_shader)\n${pick.map((d) => JSON.stringify({ name: d.name, kind: d.kind, params: d.params }) + '\nglsl:\n' + d.glsl).join('\n\n')}`;
}

/** A place for a new clip: the track asked for, a free one, or a new one. */
function placeClip(kind: 'shader' | 'model', a: Args, extra: Partial<Clip>): Clip {
  const fps = fpsOf(P()), start = toFrame(a.start ?? editor.get().time, fps), dur = Math.max(1 / fps, toFrame(a.duration ?? 5, fps));
  let made: Clip | null = null;
  setProject((p0) => {
    let p: Project = p0, track = a.track as string | undefined;
    if (track && track !== 'new') {
      const t = p.tracks.find((x) => x.id === track);
      if (!t) fail(`No track ${track}. describe_timeline lists the track ids.`);
      if (t!.type !== 'media') fail(`${track} is a ${t!.type} track; this needs a media track`);
      if (t!.locked) fail(`Track ${track} is locked`);
      if (collides(p, track, start, start + dur, new Set())) fail(`Track ${track} is taken between ${start} and ${r3(start + dur)} s. Use another track or "new".`);
    } else {
      const free = track === 'new' ? undefined : p.tracks.find((x) => x.type === 'media' && !x.locked && !collides(p, x.id, start, start + dur, new Set()));
      if (free) track = free.id;
      else { const t = newTrack('media', p); p = insertTrack(p, t); track = t.id; }
    }
    made = newClip(kind, track!, start, dur, { graded: false, ...extra });
    return { ...p, clips: [...p.clips, made] };
  });
  select([made!.id], true);
  return made!;
}

const INPUTS = obj({}, [], 'Pictures by input key: {clip: id} or {media: name, time: seconds}; {} takes one off', true);
const PARAMS = obj({}, [], 'Values by param key: a number, #rrggbb or [r,g,b] for a color, [x,y] for a point, an option\'s name for a choice', true);

// ---------------------------------------------------------------- several calls as one step

/** Not in a batch: they change what is open, move through history, or outlive the call. */
const ALONE = /^(undo|redo|jump_history|open_project|new_project|save_project|restore_version|import_capcut_project|import_media|export|cancel_export|open_compound|close_compound|apply_edit|_.*)$/;
const REF = /^\$([A-Za-z0-9_]+)((?:\.[A-Za-z_]\w*|\.\d+|\[\d+\])+)$/;

/** Put results of earlier steps where the arguments say "$1.id". */
function fill(v: unknown, results: Map<string, unknown>): unknown {
  if (Array.isArray(v)) return v.map((x) => fill(x, results));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, results)]));
  const m = typeof v === 'string' ? REF.exec(v) : null;
  if (!m || (/^\d+$/.test(m[1]) && /^\.\d+$/.test(m[2]))) return v; // "$5.99" is a price
  if (!results.has(m[1])) return fail(`${v}: there is no earlier step "${m[1]}"`);
  let at: unknown = results.get(m[1]);
  for (const part of m[2].match(/[^.[\]]+/g)!) {
    // "$1.id" of a step that returned a list means its first item.
    if (Array.isArray(at) && !/^\d+$/.test(part)) at = at[0];
    at = at && typeof at === 'object' ? (at as Args)[part] : undefined;
  }
  return at === undefined ? fail(`${v}: step "${m[1]}" returned no ${m[2].slice(1)}`) : at;
}

const words = (r: ToolResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
function dataOf(r: ToolResult): unknown {
  const t = words(r), i = t.indexOf('\n');
  try { return JSON.parse(i < 0 ? t : t.slice(i + 1)); } catch { return undefined; }
}
const idOf = (d: unknown): unknown => { const x = Array.isArray(d) ? d[0] : d; return x && typeof x === 'object' ? (x as Args).id ?? (x as Args).into ?? (x as Args).clip_id : undefined; };

// ---------------------------------------------------------------- frames of a reference

function picture(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('The reference picture could not be read')); i.src = url; });
}

/** A frame of a media file, w x h. */
async function mediaFrame(name: string, t: number, fps: number, w: number, h: number): Promise<CanvasImageSource> {
  const res = await fetch(api.framesUrl({ media: name, from: Math.max(0, t), dur: 1 / fps, fps, w, h }));
  const buf = res.ok ? new Uint8ClampedArray(await res.arrayBuffer()) : new Uint8ClampedArray(0);
  if (buf.length < w * h * 4) fail(`${name} has no frame at ${r3(t)} s`);
  return createImageBitmap(new ImageData(buf.slice(0, w * h * 4), w, h));
}

// ---------------------------------------------------------------- tools

defineTools([
  {
    name: 'shader_guide', title: 'How to write shaders', readOnly: true, input: obj({}),
    description: 'The language of custom shaders (functions, uniforms, params, inputs, buffers) and where they are used, with two examples. Read it before create_shader.',
    run: () => guideText(),
  },
  {
    name: 'create_shader', title: 'Create a shader', label: (a) => `Making the shader ${a.name ?? ''}`,
    input: obj({ id: str('"sh:my-look" (default: from the name)'), ...SHADER_FIELDS, library: bool('Also keep it in the person\'s own library, for other projects'), allow_broken: bool('Save it even when it doesn\'t compile') }, ['name', 'kind', 'glsl']),
    description: 'Make a new video effect, transition or generated scene from GLSL (see shader_guide). It is compiled first; errors come back with the part and line and nothing is saved. Then use it with apply_effect, apply_transition or add_generator. Its params are sliders and can have keyframes.',
    run: async (a) => {
      const { library, allow_broken, ...raw } = a;
      const have = P().shaders ?? {};
      if (raw.id && have[raw.id]) fail(`There is already a shader ${raw.id}: change it with update_shader`);
      const { def, broken } = build(raw, have, !!allow_broken);
      setProject((p) => putShader(p, def));
      if (library) await saveMyShaders([def]);
      return reply(`Made ${def.name}${broken.length ? ` (it does not compile yet: ${broken.join('; ')})` : ''}`, { ...brief(def), values: shaderDefaults(def) });
    },
  },
  {
    name: 'update_shader', title: 'Change a shader', label: (a) => `Changing ${P().shaders?.[a.shader_id]?.name ?? 'a shader'}`,
    input: obj({ shader_id: str('Shader id'), changes: obj(SHADER_FIELDS, [], 'Only the fields you pass change; a list (params, inputs, buffers) is replaced whole'), allow_broken: bool('Save it even when it doesn\'t compile') }, ['shader_id', 'changes']),
    description: 'Change a custom shader of the project: everything that uses it changes with it. Compiled first, as in create_shader. Clips keep the values of params that still exist.',
    run: (a) => {
      const old = projectShader(a.shader_id);
      if (!Object.keys(a.changes).length) fail('changes is empty');
      const users = usersOf(P(), old.id);
      if (a.changes.kind && a.changes.kind !== old.kind && users.length) fail(`${old.id} is in use as ${old.kind}; its kind can't change`);
      const { def, broken } = build({ ...old, ...a.changes }, {}, !!a.allow_broken);
      setProject((p) => putShader(p, def));
      return reply(`Changed ${def.name}${users.length ? ` (used by ${users.length} clip(s))` : ''}${broken.length ? ` (it does not compile: ${broken.join('; ')})` : ''}`, brief(def));
    },
  },
  {
    name: 'get_shader', title: 'Get a shader', readOnly: true,
    input: obj({ shader_id: str('Shader id') }, ['shader_id']),
    description: 'The whole definition of a custom shader with its GLSL, who uses it, and its compile errors if it has any.',
    run: async (a) => {
      let def = P().shaders?.[a.shader_id];
      if (!def) { await loadMyShaders(); def = myShaders.get().map[a.shader_id]; }
      if (!def) return fail(`No shader "${a.shader_id}" (list_shaders)`);
      const errors = compileErrors(def).map(errorText);
      return reply(def.name, { ...def, usedBy: usersOf(P(), def.id), ...(errors.length ? { errors } : {}) });
    },
  },
  {
    name: 'list_shaders', title: 'List custom shaders', readOnly: true,
    input: obj({ kind: str('Only this kind', ['effect', 'transition', 'generator']) }),
    description: 'Custom shaders (effects, transitions, generated scenes): those of this project with how many clips use each, and those in the person\'s own library (usable by id too).',
    run: async (a) => {
      await loadMyShaders().catch(() => {});
      const p = P(), all = (m: Record<string, ShaderDef>) => Object.values(m).filter((d) => !a.kind || d.kind === a.kind);
      const mine = all(p.shaders ?? {}), lib = all(myShaders.get().map).filter((d) => !p.shaders?.[d.id]);
      return reply(`${mine.length} in this project, ${lib.length} more in the library`, { project: mine.map((d) => ({ ...brief(d), used: usersOf(p, d.id).length })), library: lib.map(brief) });
    },
  },
  {
    name: 'delete_shader', title: 'Delete a shader', destructive: true, label: () => 'Deleting a shader',
    input: obj({ shader_id: str('Shader id'), force: bool('Also when it is used: its effects, transitions, layers and generated clips go with it') }, ['shader_id']),
    description: 'Take a custom shader out of the project. Refused while something uses it, unless force is set. The person\'s library is not touched.',
    run: (a) => {
      const def = projectShader(a.shader_id), users = usersOf(P(), def.id);
      if (users.length && !a.force) fail(`${def.name} is used by ${users.length} clip(s): ${users.slice(0, 12).join(', ')}. force: true removes it from them too.`);
      setProject((p) => dropShader(p, def.id));
      return reply(`Deleted ${def.name}`, { clips: users });
    },
  },
  {
    name: 'add_generator', title: 'Add a generated scene', label: () => 'Adding a scene',
    input: obj({
      shader_id: str('A shader of kind generator'), start: num('Timeline time (default: the playhead)', { min: 0 }), duration: num('Seconds (default 5)', { min: 0.01 }),
      track: str('Media track id, or "new" (default: a free media track)'), params: PARAMS, inputs: INPUTS,
    }, ['shader_id']),
    description: 'Put a clip on the timeline that a custom generator shader draws. It fills the canvas and takes transform, mask, blend, effects, transitions and keyframes (effect.params.<key>) like a video.',
    run: async (a) => {
      const def = await useShader(a.shader_id, 'generator');
      const c = placeClip('shader', a, { effect: { id: def.id, ...shaderValues(def, a, { params: shaderDefaults(def) }) } });
      return reply(`Added ${def.name} as ${c.id}`, clipSummary(c));
    },
  },
  {
    name: 'set_shader_inputs', title: 'Set shader values', label: () => 'Adjusting a shader',
    input: obj({ clip_id: str('Clip id'), at: str('"effect" (an effect layer or generated clip, default when it has one), "transition", or the number of one of the clip\'s effects ("0" = first)'), params: PARAMS, inputs: INPUTS }, ['clip_id']),
    description: 'Change params and connected pictures of a custom shader that is already on a clip. Only what you pass changes; a param with keyframes loses them.',
    run: (a) => {
      const c = findClip(a.clip_id);
      if (!a.params && !a.inputs) fail('Give params and/or inputs');
      const at = a.at ?? (c.effect ? 'effect' : c.effects.length ? '0' : 'transition');
      if (!/^(effect|transition|\d+)$/.test(at)) fail('at must be "effect", "transition" or the number of an effect');
      const ref = at === 'effect' ? c.effect : at === 'transition' ? c.transition : c.effects[Number(at)];
      if (!ref) fail(`${c.id} has no ${/\d/.test(at) ? `effect number ${at} (it has ${c.effects.length}, counted from 0)` : at}`);
      if (!isShaderId(ref!.id)) fail(`${ref!.id} is not a custom shader`);
      const def = projectShader(ref!.id), had = { params: { ...shaderDefaults(def), ...ref!.params }, inputs: ref!.inputs };
      const v = shaderValues(def, a, had), { inputs: _, ...rest } = ref!;
      const next = { ...rest, ...v } as EffectRef;
      const path = /\d/.test(at) ? `effects.${at}` : at;
      patchClip(c.id, (x) => {
        const kf = { ...x.kf };
        for (const k of Object.keys(shaderValues(def, a, { params: {} }).params)) delete kf[`${path}.params.${k}`];
        return { ...x, kf, ...(at === 'effect' ? { effect: next } : at === 'transition' ? { transition: next as unknown as Clip['transition'] } : { effects: x.effects.map((e, i) => (i === Number(at) ? next : e)) }) };
      });
      return reply(`Updated ${def.name} on ${c.id}`, next);
    },
  },
  {
    name: 'add_model', title: 'Add a 3D model', label: () => 'Adding a 3D model',
    input: obj({
      media: str('A .glb file from list_media'), start: num('Timeline time (default: the playhead)', { min: 0 }), duration: num('Seconds (default 5)', { min: 0.01 }), track: str('Media track id, or "new"'),
      look: obj({}, [], `yaw, pitch, roll (degrees), dist (camera distance in model radii, ${DEFAULT_MODEL.dist}), fov, material (original|chrome|xray|clay|wire), break (0 whole .. 1 flown apart), spin, seed, light (0..200 %), env ({clip} or {media, time}: what chrome reflects)`, true),
    }, ['media']),
    description: 'Put a 3D model (.glb) on the timeline. Animate it with keyframes on model.yaw, model.dist, model.break and the other numbers.',
    run: (a) => {
      const m = editor.get().media.find((x) => x.name.toLowerCase() === String(a.media).toLowerCase());
      if (!m) fail(`No media named "${a.media}". list_media shows the library; import_media brings in local files.`);
      if (!/\.glb$/i.test(m!.name)) fail(`${m!.name} is not a .glb model`);
      const D = DEFAULT_MODEL, look = (a.look ?? {}) as Partial<ModelLook>;
      must(look, obj({
        ...Object.fromEntries(Object.entries(D).filter(([, v]) => typeof v === 'number').map(([k]) => [k, num('')])),
        dist: num('', { min: 0.1, max: 100 }), fov: num('', { min: 5, max: 120 }), break: num('', { min: 0, max: 1 }), light: num('', { min: 0, max: 200 }),
        material: str('', ['original', 'chrome', 'xray', 'clay', 'wire']), env: obj({ clip: str(''), media: str(''), time: num('', { min: 0 }) }),
      }), 'look');
      if (look.env?.clip) findClip(look.env.clip);
      const c = placeClip('model', a, { media: m!.name, model: { ...D, ...look } });
      return reply(`Added ${m!.name} as ${c.id}`, clipSummary(c));
    },
  },

  // ---------------------------------------------------------------- tempo and keyframes
  {
    name: 'set_beat_grid', title: 'Set the beat grid', label: () => 'Setting the tempo',
    input: obj({ bpm: num('Beats per minute', { min: MIN_BPM, max: MAX_BPM }), offset: num('Timeline time of the first beat, seconds (default 0)', { min: 0 }), from_song: bool('Work it out from the music on the timeline'), off: bool('Remove the grid') }),
    description: 'Give the edit a tempo: the ruler shows beats and bars, edits snap to them, shaders get uBeat, and set_keyframes_batch takes times in beats. Beat 0 is at offset.',
    run: async (a) => {
      if (a.off) { setProject((p) => { const { beat: _, ...canvas } = p.canvas; return { ...p, canvas }; }); return 'The beat grid is off'; }
      let beat = P().canvas.beat;
      if (a.from_song) {
        beat = await beatFromSong(P(), editor.get().selection);
      } else if (a.bpm === undefined && !(beat && a.offset !== undefined)) fail('Give bpm, or from_song: true');
      const next = { bpm: a.bpm ?? beat!.bpm, offset: a.offset ?? beat?.offset ?? 0 };
      setProject((p) => ({ ...p, canvas: { ...p.canvas, beat: next } }));
      return reply(`${next.bpm} bpm, first beat at ${next.offset} s`, next);
    },
  },
  {
    name: 'set_keyframes_batch', title: 'Set many keyframes', label: () => 'Animating',
    input: obj({
      tracks: arr(obj({
        clip_id: str('Clip id'), property: str('As in set_keyframes'), keyframes: arr(KEY_ITEM, 'Keyframes', { max: MAX_KEYS }),
        samples: obj({ values: arr({ type: 'number' }, 'One value per frame', { min: 1, max: 20_000 }), start: num('Time of the first one (default 0)'), fps: num('Values per second (default: the canvas rate)', { min: 1, max: 1000 }), tolerance: num('Largest error allowed, in the value\'s units (default 0.3% of its range)', { min: 0 }) }, ['values'], 'Instead of keyframes: a sampled curve, turned into the fewest keys that follow it'),
        mode: str('replace (default), merge or clear', ['replace', 'merge', 'clear']),
      }, ['clip_id', 'property']), 'One entry per animated property', { min: 1, max: 1000 }),
      time_unit: str('Key times are seconds from the clip start (clip, default), timeline seconds, or beats of the grid', UNITS),
    }, ['tracks']),
    description: 'Keyframes for many clips and properties in one call and one undo step. Times in clip seconds, timeline seconds or beats. Dense curves (a value for every frame) are fitted with few eased keys.',
    run: (a) => {
      const next = new Map<string, Clip>(), out: Args[] = [];
      for (const [i, t] of (a.tracks as Args[]).entries()) {
        const c = next.get(t.clip_id) ?? findClip(t.clip_id);
        if (P().tracks.find((x) => x.id === c.track)?.locked) fail(`${c.id} is on a locked track. Unlock it first (set_track with locked: false).`);
        try {
          checkProperty(P(), c, t.property);
          const at = clock(P(), c, a.time_unit);
          if (t.mode !== 'clear' && !t.keyframes?.length === !t.samples) fail('give keyframes or samples');
          const keys = t.mode === 'clear' ? [] : t.samples ? readSamples(t.samples, at, fpsOf(P())) : readKeys(c, t.property, t.keyframes, at, false);
          next.set(c.id, { ...c, kf: withKeys(c.kf, t.property, keys, t.mode) });
          out.push({ clip_id: c.id, property: t.property, keys: next.get(c.id)!.kf[t.property]?.length ?? 0 });
        } catch (e) { fail(`tracks[${i}]: ${(e as Error).message}`); }
      }
      setProject((p) => ({ ...p, clips: p.clips.map((c) => (next.has(c.id) ? { ...c, kf: next.get(c.id)!.kf } : c)) }));
      return reply(`Animated ${out.length} propert${out.length === 1 ? 'y' : 'ies'} of ${next.size} clip(s)`, out);
    },
  },
  {
    name: 'simplify_keyframes', title: 'Simplify keyframes', label: () => 'Simplifying keyframes',
    input: obj({ clip_ids: ids(), property: str('Only this property (default: all)'), tolerance: num('Largest change allowed, in the value\'s units (default 0.3% of its range)', { min: 0 }) }, ['clip_ids']),
    description: 'Replace dense keyframes (imported, tracked or recorded, one per frame) with the few eased keys that follow the same curve, easy to edit by hand.',
    run: (a) => {
      const fps = fpsOf(P()), out: Args[] = [], next = new Map<string, Clip['kf']>();
      for (const c of findClips(a.clip_ids)) {
        const kf = { ...c.kf };
        for (const [path, keys] of Object.entries(kf)) {
          if (a.property && path !== a.property) continue;
          const vs = keys.map((k) => k.v), tol = a.tolerance ?? (Math.max(...vs) - Math.min(...vs)) * 0.003;
          kf[path] = simplifyKeyframes(keys, tol, fps);
          if (kf[path].length < keys.length) out.push({ clip_id: c.id, property: path, before: keys.length, after: kf[path].length });
        }
        next.set(c.id, kf);
      }
      if (!out.length) return 'Nothing to simplify: no property needs fewer keyframes';
      setProject((p) => ({ ...p, clips: p.clips.map((c) => (next.has(c.id) ? { ...c, kf: next.get(c.id)! } : c)) }));
      return reply(`Simplified ${out.length} propert${out.length === 1 ? 'y' : 'ies'}`, out);
    },
  },

  // ---------------------------------------------------------------- several calls as one step
  {
    name: 'apply_edit', title: 'Run several edits as one', label: (a) => (a.label ? String(a.label).slice(0, 40) : `${a.steps?.length ?? 0} edits`),
    input: obj({
      steps: arr(obj({ tool: str('Tool name (any editing or reading tool)'), args: obj({}, [], 'Its arguments. "$1.id" is the id step 1 returned, "$1.clips[0].id" a deeper field, "$bg.id" of the step named bg', true), as: str('A name for this step\'s result') }, ['tool']), 'Tool calls, run in order', { min: 1, max: 1000 }),
      label: str('Name of the undo step'),
    }, ['steps']),
    description: 'Run a list of tool calls as one undo step: all of them, or none (an error stops and takes everything back). Later steps can use ids that earlier ones made. Much faster than calling one by one.',
    run: async (a, ctx) => {
      const s0 = editor.get(), results = new Map<string, unknown>(), out: Args[] = [];
      const undoAll = () => editor.set({ project: s0.project, params: s0.params, past: s0.past, future: s0.future, selection: s0.selection, selectedTransition: s0.selectedTransition });
      const steps = a.steps as { tool: string; args?: Args; as?: string }[];
      for (const [i, st] of steps.entries()) {
        const no = `Step ${i + 1} (${st.tool})`;
        let r: ToolResult;
        try {
          if (ctx.signal.aborted) fail('was canceled');
          if (!getTool(st.tool)) fail('there is no such tool');
          if (ALONE.test(st.tool)) fail('this tool can\'t be part of a batch: call it on its own');
          r = await runTool(st.tool, fill(st.args ?? {}, results) as Args, ctx);
          if (r.isError) fail(words(r));
          const d = dataOf(r) as Args | undefined;
          if (d?.job_id && d.status === 'running') { cancelJob(d.job_id); fail('this takes too long for a batch: call it on its own'); }
          results.set(String(i + 1), d);
          if (st.as) results.set(st.as, d);
        } catch (e) {
          undoAll();
          return fail(`${no}: ${(e as Error).message}\nNothing was changed (${i} step(s) before it were taken back).`);
        }
        // One undo step however long the list is (history itself keeps 100).
        const s = editor.get();
        if (s.project !== s0.project || s.params !== s0.params) editor.set({ past: [...s0.past.slice(-99), { project: s0.project, params: s0.params, at: Date.now() }], future: [] });
        const id = idOf(results.get(String(i + 1)));
        out.push({ step: i + 1, ...(st.as ? { as: st.as } : {}), ...(id !== undefined ? { id } : {}), did: words(r).split('\n')[0].slice(0, 120) });
        ctx.progress((i + 1) / steps.length, no);
      }
      return reply(`Did ${steps.length} step(s)`, out);
    },
  },

  // ---------------------------------------------------------------- packs
  {
    name: 'export_fx_pack', title: 'Export a shader pack', readOnly: true,
    input: obj({ name: str('Name of the pack'), shader_ids: arr({ type: 'string' }, 'Shaders to put in (default: every one of the project)'), author: str('Who made it') }, ['name']),
    description: 'Save custom shaders as a .qvfx file in the exports folder, to share or use in other projects. Returns its path.',
    run: async (a) => {
      if (!a.name.trim()) fail('The pack needs a name');
      await loadMyShaders().catch(() => {});
      const have = { ...myShaders.get().map, ...P().shaders };
      const list = (a.shader_ids ?? Object.keys(P().shaders ?? {})).map((id: string) => have[id] ?? fail(`No shader "${id}" (list_shaders)`));
      if (!list.length) fail('This project has no custom shaders');
      const f = await savePackFile(a.name, writePack({ name: a.name, author: a.author, shaders: [...new Set(list)] as ShaderDef[] }));
      return reply(`Saved ${list.length} shader(s) to ${f.file}`, f);
    },
  },
  {
    name: 'import_fx_pack', title: 'Import a shader pack', label: () => 'Adding a shader pack',
    input: obj({ path: str('Full path of a .qvfx file'), pack: str('Or: the text of one'), to: str('project (default) or library (the person\'s own, for every project)', ['project', 'library']), replace: bool('Replace shaders that have the same id (default: the new ones get another id)') }),
    description: 'Add the shaders of a .qvfx pack to the project (or the person\'s library). Returns the ids to use them by, and what is wrong with any that could not be added.',
    run: async (a) => {
      if (!a.path === !a.pack) fail('Give path or pack');
      const { pack, problems } = readPack(a.pack ?? await readPackFile(a.path));
      const ok = pack.shaders.filter((d) => { const e = compileErrors(d); if (e.length) problems.push(`${d.name} doesn't compile: ${errorText(e[0])}`); return !e.length; });
      if (!ok.length) fail(`Nothing to add from ${pack.name}. ${problems.join('; ')}`);
      let added: Record<string, string>;
      if (a.to === 'library') added = await saveMyShaders(ok, !!a.replace);
      else {
        const m = mergeShaders(P().shaders ?? {}, ok, !!a.replace);
        added = m.ids;
        setProject((p) => ({ ...p, shaders: m.shaders }));
      }
      return reply(`Added ${ok.length} shader(s) from ${pack.name}`, { ids: added, ...(problems.length ? { problems } : {}) });
    },
  },

  // ---------------------------------------------------------------- compare with a reference
  {
    name: 'compare_frames', title: 'Compare with a reference', readOnly: true,
    input: obj({
      reference: str('Video or picture from list_media to compare with'),
      times: arr({ type: 'number', minimum: 0 }, 'Timeline times in seconds (max 16)', { max: 16 }),
      count: int('Evenly spaced frames when times is not given (default 6)', { min: 1, max: 16 }),
      offset: num('Reference time = timeline time + this (default 0)'),
      size: int('Longest side of each picture in px, also what is measured (default 480)', { min: 120, max: 960 }),
      image: bool('Return the pictures too (default true); false = only the numbers'),
    }, ['reference']),
    description: 'Render frames of the edit next to the same moments of a reference video, with a difference picture (4x brighter) and numbers per frame: mean difference (0..255), PSNR (dB) and SSIM (1 = same). Use it to rebuild a look or a film exactly.',
    run: async (a, ctx) => {
      const p = P(), fps = fpsOf(p), dur = projectDuration(p);
      const m = editor.get().media.find((x) => x.name.toLowerCase() === String(a.reference).toLowerCase());
      if (!m) fail(`No media named "${a.reference}". list_media shows the library; import_media brings in local files.`);
      if (m!.kind === 'audio' || !m!.width) fail(`${m!.name} has no picture`);
      if (!p.clips.length || dur <= 0) fail('The timeline is empty, there is nothing to compare yet');
      const n = a.count ?? 6, off = a.offset ?? 0;
      const times: number[] = (a.times?.length ? a.times : Array.from({ length: n }, (_, i) => (dur * (i + 0.5)) / n)).map((t: number) => toFrame(Math.min(t, Math.max(0, dur - 1 / fps)), fps));
      const k = Math.min(1, (a.size ?? 480) / Math.max(p.canvas.w, p.canvas.h)), w = Math.max(8, Math.round(p.canvas.w * k)), h = Math.max(8, Math.round(p.canvas.h * k));
      const gap = 6, label = 22, sheet = document.createElement('canvas');
      sheet.width = 3 * w + 4 * gap; sheet.height = times.length * (h + label + gap) + gap + label;
      const g = sheet.getContext('2d')!;
      g.fillStyle = '#111114'; g.fillRect(0, 0, sheet.width, sheet.height);
      g.fillStyle = '#e8e8ee'; g.font = '600 13px -apple-system, sans-serif';
      ['Edit', 'Reference', 'Difference x4'].forEach((s, i) => g.fillText(s, gap + i * (w + gap) + 2, 16));
      const small = document.createElement('canvas');
      small.width = w; small.height = h;
      const c = small.getContext('2d', { willReadFrequently: true })!;
      c.imageSmoothingQuality = 'high';
      /** Both pictures are made at full size and shrunk the same way, so shrinking adds no difference of its own. */
      const shrink = (src: CanvasImageSource, sw: number, sh: number) => {
        const s = Math.min(w / sw, h / sh);
        c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
        c.drawImage(src, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
        return c.getImageData(0, 0, w, h);
      };
      const fit = Math.min(1, 4096 / Math.max(m!.width, m!.height)), rw = Math.round(m!.width * fit), rh = Math.round(m!.height * fit);
      const still = m!.kind === 'image' ? await picture((await api.prepare(m!.name)).url) : null;
      const rows: Args[] = [];
      for (const [i, t] of times.entries()) {
        if (ctx.signal.aborted) fail('Canceled');
        const ours = await createImageBitmap(await renderFrame({ t, type: 'image/png' }));
        const A = shrink(ours, ours.width, ours.height);
        const ref = still ?? await mediaFrame(m!.name, t + off, fps, rw, rh);
        const B = still ? shrink(still, still.naturalWidth, still.naturalHeight) : shrink(ref, rw, rh);
        const r = likeness(A.data, B.data, w, h);
        rows.push({ time: r3(t), mad: r3(r.mad), psnr: Math.round(r.psnr * 10) / 10, ssim: Math.round(r.ssim * 1e4) / 1e4 });
        const D = c.createImageData(w, h);
        for (let j = 0; j < D.data.length; j += 4) { for (let q = 0; q < 3; q++) D.data[j + q] = Math.abs(A.data[j + q] - B.data[j + q]) * 4; D.data[j + 3] = 255; }
        const y = label + gap + i * (h + label + gap);
        [A, B, D].forEach((d, q) => g.putImageData(d, gap + q * (w + gap), y));
        g.fillText(`${stamp(t)}  ·  difference ${r.mad.toFixed(2)}  ·  ${r.psnr.toFixed(1)} dB  ·  SSIM ${r.ssim.toFixed(4)}`, gap + 2, y + h + 16);
        ctx.progress((i + 1) / times.length, `Frame ${i + 1} of ${times.length}`);
      }
      const mean = (f: string) => rows.reduce((s, r) => s + r[f], 0) / rows.length;
      const worst = rows.reduce((b, r) => (r.ssim < b.ssim ? r : b));
      const res = reply(`Compared ${rows.length} frame(s) with ${m!.name}`, { mean: { mad: r3(mean('mad')), psnr: Math.round(mean('psnr') * 10) / 10, ssim: Math.round(mean('ssim') * 1e4) / 1e4 }, worst: worst.time, frames: rows });
      if (a.image === false) return res;
      const blob = await new Promise<Blob>((ok, no) => sheet.toBlob((b) => (b ? ok(b) : no(new Error('Could not encode the sheet'))), 'image/jpeg', 0.85));
      return { content: [...res.content, { type: 'image', data: await b64(blob), mimeType: 'image/jpeg' }] } as ToolResult;
    },
  },
]);
