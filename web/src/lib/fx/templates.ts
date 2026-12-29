// Starting points for new shaders (the Lab's "New" menu, and the examples
// the assistant gets from shader_guide). Each one does something visible with
// a couple of sliders, in as few lines as it takes to show how.

import type { ShaderDef } from '../shaders';

const effect: Omit<ShaderDef, 'id'> = {
  name: 'New effect', kind: 'effect',
  params: [
    { key: 'amount', label: 'Amount', type: 'float', min: 0, max: 1, step: 0.01, def: 0.4 },
    { key: 'waves', label: 'Waves', type: 'float', min: 1, max: 30, step: 0.5, def: 8 },
    { key: 'tint', label: 'Tint', type: 'color', def: [0.35, 0.75, 1] },
  ],
  glsl: `// src(uv) is the picture; uv 0,0 is the top left corner.
vec4 effect(vec2 uv) {
  float w = sin(uv.y * u_waves * 6.2832 + uTime * 3.0);
  vec4 c = src(uv + vec2(w * 0.03 * u_amount, 0.0));
  c.rgb = mix(c.rgb, c.rgb * u_tint * 1.4, u_amount * uIntensity);
  return c; // premultiplied: color times alpha
}`,
};

const transition: Omit<ShaderDef, 'id'> = {
  name: 'New transition', kind: 'transition',
  params: [
    { key: 'soft', label: 'Softness', type: 'float', min: 0.01, max: 1, step: 0.01, def: 0.25 },
    { key: 'angle', label: 'Angle', type: 'angle', min: -180, max: 180, step: 1, def: 20 },
  ],
  glsl: `// from(uv) goes out, to(uv) comes in, uProgress runs 0..1.
vec4 transition(vec2 uv) {
  vec2 d = vec2(cos(u_angle), sin(u_angle));
  float x = dot(uv - 0.5, d) / (abs(d.x) + abs(d.y)) + 0.5;
  float k = smoothstep(x, x + u_soft, uProgress * (1.0 + u_soft));
  return mix(from(uv), to(uv), k);
}`,
};

const generator: Omit<ShaderDef, 'id'> = {
  name: 'New scene', kind: 'generator',
  params: [
    { key: 'color_a', label: 'Color A', type: 'color', def: [0.06, 0.09, 0.25] },
    { key: 'color_b', label: 'Color B', type: 'color', def: [0.95, 0.35, 0.45] },
    { key: 'scale', label: 'Scale', type: 'float', min: 0.5, max: 8, step: 0.1, def: 2.5 },
    { key: 'speed', label: 'Speed', type: 'float', min: 0, max: 3, step: 0.01, def: 0.4 },
  ],
  glsl: `// Draws the whole clip. Return alpha below 1 to let the layers below show.
vec4 generate(vec2 uv) {
  vec2 p = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0) * u_scale;
  float n = fbm(p + uTime * u_speed + fbm(p * 1.7 - uTime * u_speed * 0.6));
  return vec4(mix(u_color_a, u_color_b, smoothstep(0.25, 0.75, n)), 1.0);
}`,
};

const glow: Omit<ShaderDef, 'id'> = {
  name: 'New glow', kind: 'effect',
  params: [
    { key: 'amount', label: 'Amount', type: 'float', min: 0, max: 3, step: 0.01, def: 1 },
    { key: 'size', label: 'Size', type: 'float', min: 0, max: 0.1, step: 0.001, def: 0.03 },
  ],
  buffers: [
    { name: 'wide', scale: 0.25, glsl: `// A small picture of the light parts, blurred sideways.
vec4 buffer(vec2 uv) {
  vec4 s = vec4(0.0);
  for (int i = -8; i <= 8; i++) { vec4 c = src(uv + vec2(float(i) / 8.0 * u_size * unitUV().x, 0.0)); s += c * smoothstep(0.5, 0.9, luma(c.rgb)); }
  return s / 17.0;
}` },
  ],
  glsl: `// tex(wide, uv) reads the buffer: blur it up and down, add it as light.
vec4 effect(vec2 uv) {
  vec4 s = vec4(0.0);
  for (int i = -8; i <= 8; i++) s += tex(wide, uv + vec2(0.0, float(i) / 8.0 * u_size * unitUV().y));
  vec4 c = src(uv);
  return vec4(c.rgb + s.rgb / 17.0 * u_amount * uIntensity, c.a);
}`,
};

export const SHADER_TEMPLATES: { id: string; label: string; hint: string; def: Omit<ShaderDef, 'id'> }[] = [
  { id: 'effect', label: 'Effect', hint: 'Changes the picture of a clip or a layer', def: effect },
  { id: 'glow', label: 'Effect with a buffer', hint: 'Draws a helper picture first (blur, glow)', def: glow },
  { id: 'transition', label: 'Transition', hint: 'Goes from one clip to the next', def: transition },
  { id: 'generator', label: 'Scene', hint: 'Draws a clip of its own, no footage needed', def: generator },
];
