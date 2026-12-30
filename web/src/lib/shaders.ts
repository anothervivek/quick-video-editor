// Custom shaders: effects, transitions and generators written in GLSL and kept
// in the project (docs/FX.md is the contract). Pure data and lookup here; the
// renderer compiles them, compose.ts resolves their params and inputs.

/** Where an extra picture comes from. Exactly one of the fields. */
export interface InputRef {
  /** Another clip of the same timeline, placed on the canvas as it looks at this moment (it may be disabled or on a hidden track: "source only"). */
  clip?: string;
  /** A file: an image, or a video read at `time` + the time since the clip started. */
  media?: string;
  time?: number;
  /** Of a clip: only its cutout, white where the subject is (it has to have one; "Effects only" is enough). */
  part?: 'cutout';
}

export interface ShaderParam {
  key: string; // [a-z][a-z0-9_]*, the uniform's name is u_<key>
  label: string;
  /** color: three numbers 0..1 stored as <key>_r, <key>_g, <key>_b. point: <key>_x, <key>_y (0..1, y down). */
  type: 'float' | 'int' | 'bool' | 'choice' | 'color' | 'point' | 'angle';
  min?: number; max?: number; step?: number; unit?: string;
  def: number | number[];
  options?: string[]; // choice: stored as the index
}

/** clip: chosen by the user (InputRef). matte: the host clip's own cutout (white = keep). below: the picture under this clip. previous: this effect's own last output (echo, trails). */
export interface ShaderInput { key: string; label: string; from: 'clip' | 'matte' | 'below' | 'previous' }

/** A buffer drawn before the final pass and read there as tex(<name>, uv). Buffers may read the ones before them. */
export interface ShaderBuffer { name: string; glsl: string; scale?: number }

export interface ShaderDef {
  id: string; // 'sh:<slug>'
  name: string;
  kind: 'effect' | 'transition' | 'generator';
  category?: string;
  params: ShaderParam[];
  inputs?: ShaderInput[];
  buffers?: ShaderBuffer[];
  /** Functions shared by the buffers and the final pass. */
  common?: string;
  /** Final pass: `vec4 effect(vec2 uv)`, `vec4 transition(vec2 uv)` or `vec4 generate(vec2 uv)`. */
  glsl: string;
  /** Transitions and moving effects: average this many moments of the frame's shutter (uShutter gives each one's offset). */
  samples?: number;
  /** 'previous' input: frames to run up before a frame that is reached by a jump (default 12). */
  runup?: number;
  note?: string;
}

export const SHADER_PREFIX = 'sh:';
export const isShaderId = (id: string) => id.startsWith(SHADER_PREFIX);
export const MAX_SHADER_VALUES = 64;
export const MAX_SHADER_INPUTS = 8;

/** Stored keys of a param, in uniform order: one, or three for a color, two for a point. */
export function paramKeys(p: ShaderParam): string[] {
  return p.type === 'color' ? ['r', 'g', 'b'].map((x) => `${p.key}_${x}`) : p.type === 'point' ? ['x', 'y'].map((x) => `${p.key}_${x}`) : [p.key];
}

export function shaderDefaults(def: ShaderDef): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of def.params) paramKeys(p).forEach((k, i) => { out[k] = Array.isArray(p.def) ? p.def[i] ?? 0 : p.def; });
  return out;
}

const KEY = /^[a-z][a-z0-9_]*$/i;
const KINDS = ['effect', 'transition', 'generator'];

/** Keep the shaders of a file that have the right shape; anything else is dropped so the project still opens. */
export function normalizeShaders(raw: unknown): Record<string, ShaderDef> {
  const out: Record<string, ShaderDef> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, v] of Object.entries(raw as Record<string, ShaderDef>)) {
    if (!v || typeof v !== 'object' || !isShaderId(id) || !KINDS.includes(v.kind) || typeof v.glsl !== 'string') continue;
    const arr = <T,>(x: T[] | undefined) => (Array.isArray(x) ? x.filter((q) => !!q && typeof q === 'object') : []);
    out[id] = {
      ...v, id, name: String(v.name || id.slice(3)),
      params: arr(v.params).filter((p) => KEY.test(p.key)),
      inputs: arr(v.inputs).filter((p) => KEY.test(p.key)).slice(0, MAX_SHADER_INPUTS),
      buffers: arr(v.buffers).filter((b) => KEY.test(b.name) && typeof b.glsl === 'string'),
    };
  }
  return out;
}
