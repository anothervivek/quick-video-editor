// Does a custom shader compile? Asked by the shader editor and the assistant
// tools before (or after) it goes into the project. Uses a small graphics
// context of its own, so nothing on screen is touched.

import type { ShaderDef } from './shaders';
import { SHADER_FN, ShaderError, shaderErrors, shaderParts, shaderSetupErrors, shaderText } from './shader-source';

export type { ShaderError } from './shader-source';
export interface ShaderCheck { ok: boolean; errors: ShaderError[] }

export const FULL_VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

let gl: WebGL2RenderingContext | null = null;
const seen = new Map<string, ShaderCheck>();

export function compileShader(def: ShaderDef): ShaderCheck {
  const setup = shaderSetupErrors(def);
  if (setup.length) return { ok: false, errors: setup };
  const parts = shaderParts(def), key = shaderText(def, parts);
  const hit = seen.get(key);
  if (hit) return hit;
  if (!gl || gl.isContextLost()) gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  if (!gl) return { ok: false, errors: [{ part: 'setup', line: 0, message: 'No graphics to compile with' }] };
  const g = gl, errors: ShaderError[] = [];
  const vs = g.createShader(g.VERTEX_SHADER)!;
  g.shaderSource(vs, FULL_VERT);
  g.compileShader(vs);
  for (const part of parts) {
    const fs = g.createShader(g.FRAGMENT_SHADER)!, p = g.createProgram()!;
    g.shaderSource(fs, part.source);
    g.compileShader(fs);
    let log = g.getShaderParameter(fs, g.COMPILE_STATUS) ? null : g.getShaderInfoLog(fs) ?? '';
    if (log === null) {
      g.attachShader(p, vs);
      g.attachShader(p, fs);
      g.linkProgram(p);
      if (!g.getProgramParameter(p, g.LINK_STATUS)) log = g.getProgramInfoLog(p) ?? '';
    }
    if (log !== null) {
      // The shared functions are in every pass: say it once.
      for (const e of shaderErrors(part, part.name === 'main' ? SHADER_FN[def.kind] : 'buffer', log)) {
        if (!errors.some((x) => x.part === e.part && x.line === e.line && x.message === e.message)) errors.push(e);
      }
    }
    g.deleteProgram(p);
    g.deleteShader(fs);
  }
  g.deleteShader(vs);
  const out = { ok: !errors.length, errors };
  if (g.isContextLost()) return out;
  if (seen.size > 100) seen.delete(seen.keys().next().value!);
  seen.set(key, out);
  return out;
}
