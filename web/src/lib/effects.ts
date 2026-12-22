// Video effects. An effect is a GLSL function `vec4 effect(vec2 uv)` that reads
// the picture with `src(uv)`. Available uniforms:
//   uRes (px), uTime (s since the effect/clip started), uProgress (0..1 over it),
//   uIntensity (0..1), uP[0..7] (the effect's params, in declaration order,
//   already scaled to their real units).
// The same shader runs in the preview and the export. Applied to a single clip
// (clip.effects) it sees that layer on transparent; on an effect track it sees
// everything below it.

export interface EffectParam { key: string; label: string; min: number; max: number; def: number; step?: number; unit?: string }
export interface EffectDef {
  id: string;
  name: string;
  category: 'Basic' | 'Blur' | 'Retro' | 'Glitch' | 'Light' | 'Motion' | 'Distort' | 'Color' | 'Frame';
  params: EffectParam[];
  glsl: string;
  /** Approximate swatch colors for the library card (until thumbnails are rendered). */
  swatch?: [string, string];
  /** Internal pass, not shown in the library. */
  hidden?: boolean;
}

const I: EffectParam = { key: 'intensity', label: 'Intensity', min: 0, max: 100, def: 70 };

export const GLSL_HELPERS = `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise2(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec4 blur9(vec2 uv, vec2 dir) {
  vec4 s = src(uv) * 0.2270270270;
  s += (src(uv + dir * 1.3846153846) + src(uv - dir * 1.3846153846)) * 0.3162162162;
  s += (src(uv + dir * 3.2307692308) + src(uv - dir * 3.2307692308)) * 0.0702702703;
  return s;
}
vec4 blurDisc(vec2 uv, float r) {
  vec4 s = vec4(0.0); float n = 0.0;
  for (int i = 0; i < 24; i++) {
    float a = float(i) * 2.39996; float d = sqrt(float(i) / 24.0) * r;
    s += src(uv + vec2(cos(a), sin(a)) * d / uRes); n += 1.0;
  }
  return s / n;
}
`;

export const EFFECTS: EffectDef[] = [
  { id: 'opacity', name: 'Opacity', category: 'Basic', hidden: true, params: [], glsl: `vec4 effect(vec2 uv) { return src(uv) * uIntensity; }` },
  // ---- Blur
  {
    id: 'blur', name: 'Blur', category: 'Blur', swatch: ['#556', '#99a'],
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 40 }],
    glsl: `vec4 effect(vec2 uv) { return blurDisc(uv, uP[0] * 0.25 * uRes.y / 1080.0 * uIntensity + 0.001); }`,
  },
  {
    id: 'zoom-blur', name: 'Zoom blur', category: 'Blur', swatch: ['#335', '#aab'],
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 40 }],
    glsl: `vec4 effect(vec2 uv) {
      vec4 s = vec4(0.0); float k = uP[0] * 0.003 * uIntensity;
      for (int i = 0; i < 16; i++) s += src(mix(uv, vec2(0.5), float(i) * k));
      return s / 16.0; }`,
  },
  {
    id: 'motion-blur', name: 'Motion blur', category: 'Blur', swatch: ['#445', '#bbc'],
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 40 }, { key: 'angle', label: 'Angle', min: 0, max: 180, def: 0, unit: '°' }],
    glsl: `vec4 effect(vec2 uv) {
      float a = radians(uP[1]); vec2 d = vec2(cos(a), sin(a)) * uP[0] * 0.0006 * uIntensity;
      vec4 s = vec4(0.0); for (int i = -8; i <= 8; i++) s += src(uv + d * float(i)); return s / 17.0; }`,
  },
  // ---- Color
  {
    id: 'bw', name: 'Black & white', category: 'Color', swatch: ['#222', '#ddd'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float l = luma(c.rgb); return vec4(mix(c.rgb, vec3(smoothstep(0.02, 0.98, l)), uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'sepia', name: 'Sepia', category: 'Color', swatch: ['#5a3d1e', '#e8c99b'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 s = vec3(dot(c.rgb, vec3(.393,.769,.189)), dot(c.rgb, vec3(.349,.686,.168)), dot(c.rgb, vec3(.272,.534,.131)));
      return vec4(mix(c.rgb, min(s, 1.0), uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'invert', name: 'Invert', category: 'Color', swatch: ['#0ff', '#f0f'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(mix(c.rgb, 1.0 - c.rgb, uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'duotone', name: 'Duotone', category: 'Color', swatch: ['#1b1464', '#ff6b6b'],
    params: [I, { key: 'hue', label: 'Hue', min: 0, max: 360, def: 280, unit: '°' }],
    glsl: `vec3 hue2rgb(float h) { return clamp(abs(mod(h * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
      vec4 effect(vec2 uv) { vec4 c = src(uv); float l = luma(c.rgb);
      vec3 dark = hue2rgb(uP[1] / 360.0) * 0.25, light = mix(hue2rgb(fract(uP[1] / 360.0 + 0.45)), vec3(1.0), 0.35);
      return vec4(mix(c.rgb, mix(dark, light, l), uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'hue-cycle', name: 'Color cycle', category: 'Color', swatch: ['#f0f', '#0f0'],
    params: [{ key: 'speed', label: 'Speed', min: 0, max: 100, def: 30 }],
    glsl: `vec3 rotHue(vec3 c, float a) { const vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }
      vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(mix(c.rgb, rotHue(c.rgb, uTime * uP[0] * 0.08), uIntensity), c.a); }`,
  },
  // ---- Retro
  {
    id: 'vhs', name: 'VHS', category: 'Retro', swatch: ['#2b2d6e', '#f25f5c'], params: [I],
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity;
      float line = noise2(vec2(uv.y * 80.0, uTime * 6.0));
      vec2 j = vec2((line - 0.5) * 0.006 * k + (hash12(vec2(floor(uTime * 24.0), floor(uv.y * 240.0))) - 0.5) * 0.002 * k, 0.0);
      vec4 c = src(uv + j);
      c.r = src(uv + j + vec2(0.004 * k, 0.0)).r; c.b = src(uv + j - vec2(0.004 * k, 0.0)).b;
      c.rgb *= 1.0 - 0.12 * k * step(0.5, fract(uv.y * uRes.y / 3.0));
      c.rgb += (hash12(uv * uRes + uTime) - 0.5) * 0.10 * k;
      c.rgb = mix(c.rgb, c.rgb * vec3(1.05, 0.95, 1.1), k);
      return c; }`,
  },
  {
    id: 'old-film', name: 'Old film', category: 'Retro', swatch: ['#3b2f22', '#c9b48a'], params: [I],
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity; float fr = floor(uTime * 18.0);
      vec2 j = vec2(0.0, (hash12(vec2(fr, 1.0)) - 0.5) * 0.004 * k);
      vec4 c = src(uv + j); float l = luma(c.rgb);
      vec3 film = vec3(l) * vec3(1.08, 0.98, 0.82);
      float scratch = step(0.997, hash12(vec2(floor(uv.x * 400.0), fr))) * 0.5;
      float dust = step(0.9993, hash12(floor(uv * uRes / 3.0) + fr));
      float flick = 1.0 + (hash12(vec2(fr, 7.0)) - 0.5) * 0.12;
      vec2 d = uv - 0.5; float vig = 1.0 - dot(d, d) * 1.6;
      vec3 o = (film + scratch - dust) * flick * vig;
      return vec4(mix(c.rgb, o, k), c.a); }`,
  },
  {
    id: 'grain', name: 'Film grain', category: 'Retro', swatch: ['#444', '#888'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float n = hash12(uv * uRes + fract(uTime * 24.0) * 100.0) - 0.5;
      return vec4(c.rgb + n * 0.22 * uP[0] / 100.0 * uIntensity, c.a); }`,
  },
  {
    id: 'pixelate', name: 'Pixelate', category: 'Retro', swatch: ['#3a6', '#6c3'],
    params: [{ key: 'size', label: 'Block size', min: 2, max: 80, def: 18, unit: 'px' }],
    glsl: `vec4 effect(vec2 uv) { float s = max(1.0, uP[0] * uIntensity * uRes.y / 1080.0); vec2 b = s / uRes; return src((floor(uv / b) + 0.5) * b); }`,
  },
  {
    id: 'scanlines', name: 'CRT', category: 'Retro', swatch: ['#123', '#4a8'], params: [I],
    glsl: `vec4 effect(vec2 uv) { float k = uP[0] / 100.0 * uIntensity; vec2 d = uv - 0.5; vec2 cuv = uv + d * dot(d, d) * 0.18 * k;
      vec4 c = src(cuv); c.rgb *= 1.0 - 0.35 * k * (0.5 + 0.5 * sin(cuv.y * uRes.y * 1.6));
      c.rgb *= 1.0 - k * smoothstep(0.35, 0.75, length(d)); return c; }`,
  },
  // ---- Glitch
  {
    id: 'rgb-split', name: 'RGB split', category: 'Glitch', swatch: ['#f00', '#00f'],
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 40 }],
    glsl: `vec4 effect(vec2 uv) { vec2 o = vec2(uP[0] * 0.0003 * uIntensity, 0.0); vec4 c = src(uv);
      return vec4(src(uv + o).r, c.g, src(uv - o).b, max(c.a, max(src(uv + o).a, src(uv - o).a))); }`,
  },
  {
    id: 'glitch', name: 'Glitch', category: 'Glitch', swatch: ['#0ff', '#f0a'], params: [I],
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity; float fr = floor(uTime * 12.0);
      float band = floor(uv.y * 24.0); float on = step(1.0 - 0.35 * k, hash12(vec2(band, fr)));
      vec2 o = vec2((hash12(vec2(band, fr + 3.0)) - 0.5) * 0.12 * k * on, 0.0);
      vec4 c = src(uv + o);
      c.r = src(uv + o + vec2(0.01 * k * on, 0.0)).r; c.b = src(uv + o - vec2(0.01 * k * on, 0.0)).b;
      return c; }`,
  },
  {
    id: 'shake', name: 'Camera shake', category: 'Motion', swatch: ['#355', '#8bb'], params: [I],
    glsl: `vec4 effect(vec2 uv) { float k = uP[0] / 100.0 * uIntensity;
      vec2 o = (vec2(noise2(vec2(uTime * 9.0, 0.0)), noise2(vec2(0.0, uTime * 9.0))) - 0.5) * 0.04 * k;
      float z = 1.0 + 0.04 * k; return src((uv - 0.5) / z + 0.5 + o); }`,
  },
  {
    id: 'zoom-pulse', name: 'Zoom pulse', category: 'Motion', swatch: ['#225', '#88f'],
    params: [I, { key: 'bpm', label: 'Beats per minute', min: 30, max: 200, def: 120 }],
    glsl: `vec4 effect(vec2 uv) { float ph = fract(uTime * uP[1] / 60.0); float z = 1.0 + 0.12 * uP[0] / 100.0 * uIntensity * pow(1.0 - ph, 3.0);
      return src((uv - 0.5) / z + 0.5); }`,
  },
  {
    id: 'strobe', name: 'Strobe', category: 'Light', swatch: ['#fff', '#000'],
    params: [I, { key: 'rate', label: 'Flashes per second', min: 1, max: 20, def: 6 }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float f = step(0.5, fract(uTime * uP[1])) * uP[0] / 100.0 * uIntensity; return vec4(mix(c.rgb, vec3(1.0), f * 0.8), c.a); }`,
  },
  // ---- Light
  {
    id: 'flash', name: 'Flash', category: 'Light', swatch: ['#fff', '#ffd'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float f = (1.0 - smoothstep(0.0, 0.5, uProgress)) * uP[0] / 100.0 * uIntensity; return vec4(mix(c.rgb, vec3(1.0), f), c.a); }`,
  },
  {
    id: 'light-leak', name: 'Light leak', category: 'Light', swatch: ['#f60', '#fc6'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float k = uP[0] / 100.0 * uIntensity;
      vec2 p = vec2(0.15 + 0.7 * noise2(vec2(uTime * 0.25, 1.0)), 0.25 + 0.5 * noise2(vec2(2.0, uTime * 0.2)));
      float g = exp(-dot(uv - p, uv - p) * 3.5);
      vec3 leak = mix(vec3(1.0, 0.35, 0.05), vec3(1.0, 0.8, 0.4), noise2(uv * 2.0 + uTime * 0.1)) * g;
      return vec4(1.0 - (1.0 - c.rgb) * (1.0 - leak * k), c.a); }`,
  },
  {
    id: 'glow', name: 'Glow', category: 'Light', swatch: ['#fe8', '#fff'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec4 b = blurDisc(uv, 30.0 * uRes.y / 1080.0);
      vec3 bright = max(b.rgb - 0.55, 0.0) * 2.2; return vec4(1.0 - (1.0 - c.rgb) * (1.0 - bright * uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'vignette', name: 'Vignette', category: 'Light', swatch: ['#000', '#666'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
      float v = smoothstep(0.85, 0.25, length(d)); return vec4(c.rgb * mix(1.0, v, uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  // ---- Distort
  {
    id: 'fisheye', name: 'Fisheye', category: 'Distort', swatch: ['#246', '#6ad'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec2 d = uv - 0.5; float r = length(d); float k = uP[0] / 100.0 * uIntensity * 0.6;
      return src(0.5 + d * (1.0 - k + k * r * r * 2.2) ); }`,
  },
  {
    id: 'mirror', name: 'Mirror', category: 'Distort', swatch: ['#468', '#8ac'], params: [],
    glsl: `vec4 effect(vec2 uv) { vec2 m = vec2(uv.x < 0.5 ? uv.x : 1.0 - uv.x, uv.y); return src(mix(uv, m, step(0.5, uIntensity))); }`,
  },
  {
    id: 'kaleido', name: 'Kaleidoscope', category: 'Distort', swatch: ['#a4f', '#4fa'],
    params: [{ key: 'sides', label: 'Sides', min: 3, max: 12, def: 6, step: 1 }],
    glsl: `vec4 effect(vec2 uv) { vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); float a = atan(d.y, d.x), r = length(d);
      float s = 6.2831853 / max(3.0, floor(uP[0])); a = abs(mod(a + uTime * 0.2, s) - s / 2.0);
      vec2 k = vec2(cos(a), sin(a)) * r / vec2(uRes.x / uRes.y, 1.0) + 0.5; return mix(src(uv), src(k), uIntensity); }`,
  },
  {
    id: 'wave', name: 'Wave', category: 'Distort', swatch: ['#06c', '#6cf'], params: [I],
    glsl: `vec4 effect(vec2 uv) { float k = uP[0] / 100.0 * uIntensity; return src(uv + vec2(sin(uv.y * 18.0 + uTime * 3.0), cos(uv.x * 14.0 + uTime * 2.4)) * 0.008 * k); }`,
  },
  // ---- Frame
  {
    id: 'letterbox', name: 'Letterbox', category: 'Frame', swatch: ['#000', '#555'],
    params: [{ key: 'bars', label: 'Bar height', min: 0, max: 30, def: 12, unit: '%' }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float b = uP[0] / 100.0 * uIntensity; float on = step(uv.y, b) + step(1.0 - b, uv.y);
      return mix(c, vec4(0.0, 0.0, 0.0, 1.0), clamp(on, 0.0, 1.0)); }`,
  },
  {
    id: 'split-screen', name: 'Split ×4', category: 'Frame', swatch: ['#333', '#999'], params: [],
    glsl: `vec4 effect(vec2 uv) { return src(mix(uv, fract(uv * 2.0), step(0.5, uIntensity))); }`,
  },
  {
    id: 'blur-frame', name: 'Blurred edges', category: 'Frame', swatch: ['#335', '#668'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec2 d = uv - 0.5; float m = smoothstep(0.2, 0.5, max(abs(d.x), abs(d.y)) ) * uP[0] / 100.0 * uIntensity;
      return mix(c, blurDisc(uv, 28.0 * uRes.y / 1080.0), m); }`,
  },
];

export const effectById = (id: string) => EFFECTS.find((e) => e.id === id);

export function defaultParams(def: EffectDef): Record<string, number> {
  return Object.fromEntries(def.params.map((p) => [p.key, p.def]));
}

export const LIBRARY_EFFECTS = EFFECTS.filter((e) => !e.hidden);
export const EFFECT_CATEGORIES = [...new Set(LIBRARY_EFFECTS.map((e) => e.category))];
