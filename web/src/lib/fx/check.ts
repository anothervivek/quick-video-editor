// Is a shader definition complete and well formed? normalizeShaders() quietly
// repairs what a saved file holds; here every problem is named, for the
// assistant or the person writing it. The GLSL itself is checked by compiling.

import { MAX_SHADER_INPUTS, MAX_SHADER_VALUES, ShaderDef, ShaderInput, ShaderParam, paramKeys } from '../shaders';

export const SHADER_ID = /^sh:[a-z0-9][a-z0-9-]*$/;
const KEY = /^[a-z][a-z0-9_]*$/;
const TYPES: ShaderParam['type'][] = ['float', 'int', 'bool', 'choice', 'color', 'point', 'angle'];
const FROM: ShaderInput['from'][] = ['clip', 'matte', 'below', 'previous'];
export const FINAL = { effect: 'effect', transition: 'transition', generator: 'generate' } as const;
const FIELDS = ['id', 'name', 'kind', 'category', 'params', 'inputs', 'buffers', 'common', 'glsl', 'samples', 'runup', 'note'];
/** Names the shader head uses itself. */
const TAKEN = new Set(['src', 'from', 'to', 'tex', 'effect', 'transition', 'generate', 'buffer', 'main', 'uv']);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 'Glow Pulse!' -> 'glow-pulse' */
export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'shader';
/** A free id for a name. */
export function freeId(name: string, taken: Record<string, unknown>): string {
  const base = 'sh:' + slug(name);
  let id = base;
  for (let n = 2; id in taken; n++) id = `${base}-${n}`;
  return id;
}

/** Range and default a param gets when they are left out. */
function fillParam(p: Record<string, unknown>): ShaderParam {
  const type = (p.type ?? 'float') as ShaderParam['type'];
  const def = p.def ?? (type === 'color' ? [1, 1, 1] : type === 'point' ? [0.5, 0.5] : 0);
  const range = type === 'angle' ? { min: -180, max: 180 } : type === 'float' ? { min: 0, max: 1 } : type === 'int' ? { min: 0, max: 10 } : {};
  return { ...range, ...p, key: String(p.key), label: String(p.label || String(p.key).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())), type, def } as ShaderParam;
}

/** The definition with its defaults filled in, or what is wrong with it. `id` may be left out when there is a name. */
export function checkDef(raw: unknown, taken: Record<string, unknown> = {}): { def?: ShaderDef; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ['the shader must be an object'] };
  for (const k of Object.keys(raw)) if (!FIELDS.includes(k)) errors.push(`${k} is not a known field (known: ${FIELDS.join(', ')})`);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) errors.push('name is missing');
  const id = raw.id === undefined ? freeId(name || 'shader', taken) : String(raw.id);
  if (!SHADER_ID.test(id)) errors.push(`id must look like "sh:my-look" (small letters, digits, dashes), not "${id}"`);
  const kind = raw.kind as ShaderDef['kind'];
  if (!(kind in FINAL)) errors.push(`kind must be effect, transition or generator`);
  for (const k of ['category', 'common', 'note'] as const) if (raw[k] !== undefined && typeof raw[k] !== 'string') errors.push(`${k} must be a string`);
  for (const [k, hi] of [['samples', 64], ['runup', 240]] as const) if (raw[k] !== undefined && !(finite(raw[k]) && (raw[k] as number) >= (k === 'samples' ? 1 : 0) && (raw[k] as number) <= hi)) errors.push(`${k} must be a number up to ${hi}`);

  const list = (k: 'params' | 'inputs' | 'buffers') => {
    if (raw[k] === undefined) return [];
    if (!Array.isArray(raw[k]) || !(raw[k] as unknown[]).every(isObj)) { errors.push(`${k} must be a list of objects`); return []; }
    return raw[k] as Record<string, unknown>[];
  };
  const names = new Set<string>();
  const key = (v: unknown, at: string) => {
    if (typeof v !== 'string' || !KEY.test(v)) errors.push(`${at} must be small letters, digits and _, starting with a letter`);
    else if (names.has(v)) errors.push(`${at}: "${v}" is used twice`);
    else names.add(v);
  };

  const params = list('params').map((p, i) => {
    const at = `params[${i}]`;
    if (typeof p.key !== 'string' || !KEY.test(p.key)) errors.push(`${at}.key must be small letters, digits and _, starting with a letter`);
    const q = fillParam(p);
    if (!TYPES.includes(q.type)) { errors.push(`${at}.type must be one of ${TYPES.join(', ')}`); return q; }
    const n = q.type === 'color' ? 3 : q.type === 'point' ? 2 : 0;
    if (n ? !(Array.isArray(q.def) && q.def.length === n && q.def.every(finite)) : !finite(q.def)) errors.push(`${at}.def must be ${n ? `a list of ${n} numbers` : 'a number'}`);
    for (const k of ['min', 'max', 'step'] as const) if (q[k] !== undefined && !finite(q[k])) errors.push(`${at}.${k} must be a number`);
    if (finite(q.min) && finite(q.max) && q.min >= q.max) errors.push(`${at}: min must be below max`);
    else if (!n && finite(q.def) && ((finite(q.min) && q.def < q.min) || (finite(q.max) && q.def > q.max))) errors.push(`${at}.def is outside min..max`);
    if (q.type === 'choice' && !(Array.isArray(q.options) && q.options.length && q.options.every((o) => typeof o === 'string'))) errors.push(`${at}.options must list the choices`);
    else if (q.type === 'choice' && finite(q.def) && !q.options![q.def]) errors.push(`${at}.def must be the index of an option`);
    return q;
  });
  const stored = params.flatMap((p) => (TYPES.includes(p.type) ? paramKeys(p) : [p.key]));
  for (const k of new Set(stored.filter((x, i) => stored.indexOf(x) !== i))) errors.push(`two params store their value as "${k}"`);
  if (stored.length > MAX_SHADER_VALUES) errors.push(`${stored.length} values are too many (at most ${MAX_SHADER_VALUES}; a color counts as three)`);

  const inputs = list('inputs').map((p, i) => {
    key(p.key, `inputs[${i}].key`);
    if (!FROM.includes(p.from as ShaderInput['from'])) errors.push(`inputs[${i}].from must be one of ${FROM.join(', ')}`);
    return { ...p, label: String(p.label || p.key) } as unknown as ShaderInput;
  });
  if (inputs.length > MAX_SHADER_INPUTS) errors.push(`at most ${MAX_SHADER_INPUTS} inputs`);
  const buffers = list('buffers').map((b, i) => {
    key(b.name, `buffers[${i}].name`);
    if (typeof b.glsl !== 'string' || !/\bvec4\s+buffer\s*\(/.test(b.glsl)) errors.push(`buffers[${i}].glsl needs a function "vec4 buffer(vec2 uv)"`);
    if (b.scale !== undefined && !(finite(b.scale) && b.scale > 0 && b.scale <= 2)) errors.push(`buffers[${i}].scale must be above 0, at most 2`);
    return b as unknown as NonNullable<ShaderDef['buffers']>[number];
  });
  for (const n of names) if (TAKEN.has(n)) errors.push(`"${n}" is a name the shader language uses itself`);

  if (typeof raw.glsl !== 'string') errors.push('glsl is missing');
  else if (kind in FINAL && !new RegExp(`\\bvec4\\s+${FINAL[kind]}\\s*\\(`).test(raw.glsl)) errors.push(`glsl needs a function "vec4 ${FINAL[kind]}(vec2 uv)"`);
  if (errors.length) return { errors };
  const opt = Object.fromEntries((['category', 'common', 'samples', 'runup', 'note'] as const).filter((k) => raw[k] !== undefined && raw[k] !== '').map((k) => [k, raw[k]]));
  return { def: { id, name, kind, ...opt, params, ...(inputs.length ? { inputs } : {}), ...(buffers.length ? { buffers } : {}), glsl: raw.glsl as string }, errors };
}
