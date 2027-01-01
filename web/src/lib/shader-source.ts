// A custom shader (shaders.ts) -> the GLSL of each of its passes, and compiler
// messages -> lines of the user's own code. Pure text; the renderer and
// compileShader() (shader-compile.ts) hand it to WebGL.

import { GLSL_HELPERS } from './effects';
import { MAX_SHADER_INPUTS, MAX_SHADER_VALUES, ShaderDef, paramKeys } from './shaders';

/** part: 'main', 'common', 'setup' (params, inputs) or the name of a buffer. line counts from 1 in that part's own text. */
export interface ShaderError { part: string; line: number; message: string }

/** One pass, and which of its lines are the user's. */
export interface ShaderPart { name: string; source: string; common: { at: number; n: number }; body: { at: number; n: number } }

export const SHADER_FN = { effect: 'effect', transition: 'transition', generator: 'generate' } as const;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform sampler2D uTex2;
uniform vec2 uRes;
uniform float uTime;
uniform float uProgress;
uniform float uProgressStep; // how much uProgress moves in one frame
uniform float uIntensity;
uniform float uUnit;
uniform float uFrame;
uniform float uFps;
uniform float uClipTime;
uniform float uBeat;
uniform float uSeed;
uniform mat3 uCanvas;
float uShutter = 0.5; // 0..1: the moment inside the shutter (set per sample)
vec4 tex(sampler2D s, vec2 uv) { return texture(s, vec2(uv.x, 1.0 - uv.y)); }
// Where a point of this picture sits on the whole canvas (0..1): the same point, unless the clip is smaller or turned.
vec2 canvasUV(vec2 uv) { return (uCanvas * vec3(uv, 1.0)).xy; }
`;

const READ: Record<ShaderDef['kind'], string> = {
  effect: 'vec4 src(vec2 uv) { return tex(uTex, uv); }\n',
  transition: 'vec4 from(vec2 uv) { return tex(uTex, uv); }\nvec4 to(vec2 uv) { return tex(uTex2, uv); }\n',
  generator: 'vec4 src(vec2 uv) { return vec4(0.0); }\n',
};

// Light above 1 stays (it is cut at the end of the frame, or by an 8-bit picture).
const HELPERS = GLSL_HELPERS.replace('vec4(clamp(rgb, 0.0, 1.0) * a, a)', 'vec4(max(rgb, 0.0) * a, a)');
// Functions of a text as name(types): the same name with other types is a different function.
const functions = (s: string) => [...s.matchAll(/(?:^|[;}\s])(?:void|float|int|bool|vec[234]|mat[234])\s+(\w+)\s*\(([^(){};]*)\)\s*\{/g)]
  .map((m) => ({ name: m[1], id: `${m[1]}(${m[2].split(',').map((a) => a.trim().replace(/^(?:const\s+)?(?:in\s+)?/, '').split(/\s+/)[0]).join()})` }));
const OURS = Object.fromEntries(Object.entries(READ).map(([k, v]) => [k, functions(HEAD + v + HELPERS)]));

const lines = (s: string) => s.split('\n').length;
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');

/** The passes of a shader in drawing order: its buffers, then 'main'. */
export function shaderParts(def: ShaderDef): ShaderPart[] {
  const known = new Set([...(def.inputs ?? []).map((i) => i.key), ...(def.buffers ?? []).map((b) => b.name)]);
  // tex(name, uv) reads the input or buffer of that name.
  const names = (s: string) => s.replace(/\btex\s*\(\s*([A-Za-z_]\w*)\s*,/g, (m, k: string) => (known.has(k) ? m.replace(new RegExp(`\\b${k}(\\s*,)$`), `in_${k}$1`) : m));
  let head = HEAD + READ[def.kind] + HELPERS;
  for (const p of def.params) head += `uniform ${p.type === 'color' ? 'vec3' : p.type === 'point' ? 'vec2' : 'float'} u_${p.key};\n`;
  for (const i of def.inputs ?? []) head += `uniform sampler2D in_${i.key};\nuniform float has_${i.key};\n`;
  const common = names(def.common ?? '');
  const passes = [...(def.buffers ?? []).map((b) => ({ name: b.name, body: b.glsl, fn: 'buffer' })), { name: 'main', body: def.glsl, fn: SHADER_FN[def.kind] as string }];
  // Every pass knows all buffers (shared code may read them); one that isn't drawn yet is empty.
  for (const b of def.buffers ?? []) head += `uniform sampler2D in_${b.name};\n`;
  return passes.map(({ name, body, fn }) => {
    const code = names(body), plain = noComments(common + '\n' + code);
    // Code brought along from elsewhere may have its own fbm(), luma()...: it uses its own.
    const theirs = new Set(functions(plain).map((x) => x.id));
    const own = [...new Set(OURS[def.kind].filter((x) => theirs.has(x.id)).map((x) => x.name))].map((x) => `#define ${x} my_${x}\n`).join('');
    const pre = head + own;
    const text = pre + common + '\n' + code + '\n';
    const n = name === 'main' ? Math.max(1, Math.min(64, Math.round(def.samples ?? 1))) : 1;
    // An effect that doesn't use uIntensity still follows the layer's Mix and fades.
    const mix = name === 'main' && def.kind === 'effect' && !/\buIntensity\b/.test(plain) ? ' c = mix(src(uv), c, uIntensity);' : '';
    const run = n > 1 ? `vec4 c = vec4(0.0); for (int i_ = 0; i_ < ${n}; i_++) { uShutter = (float(i_) + 0.5) / ${n}.0; c += ${fn}(uv); } c /= ${n}.0;` : `vec4 c = ${fn}(uv);`;
    // Buffers may hold anything (directions, distances); a picture is never negative.
    const keep = name === 'main' ? 'vec4(clamp(c.rgb, 0.0, 1000.0), clamp(c.a, 0.0, 1.0))' : 'clamp(c, -60000.0, 60000.0)';
    const end = `void main() { vec2 uv = vec2(vUv.x, 1.0 - vUv.y); ${run}${mix} outColor = ${keep}; }`;
    const at = lines(pre);
    return { name, source: text + end, common: { at, n: lines(common) }, body: { at: at + lines(common), n: lines(code) } };
  });
}

/** What is wrong before compiling: too many values, names used twice. */
export function shaderSetupErrors(def: ShaderDef): ShaderError[] {
  const out: ShaderError[] = [];
  const say = (message: string) => out.push({ part: 'setup', line: 0, message });
  const values = def.params.reduce((n, p) => n + paramKeys(p).length, 0);
  if (values > MAX_SHADER_VALUES) say(`${values} values: at most ${MAX_SHADER_VALUES} (a color counts as 3, a point as 2)`);
  if ((def.inputs?.length ?? 0) > MAX_SHADER_INPUTS) say(`${def.inputs!.length} inputs: at most ${MAX_SHADER_INPUTS}`);
  const twice = (list: string[], what: string) => { for (const k of new Set(list.filter((x, i) => list.indexOf(x) !== i))) say(`${what} "${k}" is there twice`); };
  twice(def.params.map((p) => p.key), 'The param');
  twice([...(def.inputs ?? []).map((i) => i.key), ...(def.buffers ?? []).map((b) => b.name)], 'The input or buffer');
  for (const b of def.buffers ?? []) if (b.name === 'main' || b.name === 'common') say(`A buffer can't be called "${b.name}"`);
  return out;
}

/** The compiler's log of one pass, as places in the user's code. */
export function shaderErrors(part: ShaderPart, fn: string, log: string): ShaderError[] {
  const out: ShaderError[] = [];
  const words = (s: string) => s.replace(/\bmy_(\w+)/g, '$1').replace(/\bin_(\w+)/g, '$1').replace(/\0/g, '').trim();
  for (const row of log.split('\n')) {
    const m = /^\s*ERROR:\s*\d+:(\d+):\s*(.*)$/.exec(row);
    if (!m) continue;
    const line = Number(m[1]);
    let message = words(m[2]);
    const { common, body } = part;
    if (line >= common.at && line < common.at + common.n) out.push({ part: 'common', line: line - common.at + 1, message });
    else if (line < common.at) out.push({ part: 'setup', line: 0, message });
    else {
      // Past the user's code: the call to their function, or something they left open.
      const past = line >= body.at + body.n;
      if (past && message.includes(`'${fn}'`)) message = `Write a function vec4 ${fn}(vec2 uv)`;
      out.push({ part: part.name, line: past ? body.n : line - body.at + 1, message });
    }
  }
  if (!out.length) out.push({ part: part.name, line: 0, message: words(log) || 'The shader does not compile' });
  return out;
}

/** Everything that decides the compiled programs: a new text means new programs. */
export const shaderText = (def: ShaderDef, parts = shaderParts(def)) => parts.map((p) => `${p.name}\n${p.source}`).join('\n----\n');
