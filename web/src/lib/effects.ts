// Video effects. An effect is a GLSL function `vec4 effect(vec2 uv)` that reads
// the picture with `src(uv)` (premultiplied alpha, uv 0,0 = top left).
// Available uniforms:
//   uRes (px of the picture the effect sees), uTime (s since the effect/clip
//   started), uProgress (0..1 over it), uIntensity (0..1), uP[0..7] (the
//   effect's params, in declaration order, already scaled to their real units),
//   uPass (index of the pass for multi-pass effects).
// Optional extras, run by the renderer:
//   blur:   sigma of a gaussian blur of the input (fraction of the canvas
//           height); the shader reads it with `blurred(uv)`. Smooth at any size.
//   prep:   GLSL `vec4 prep(vec2 uv)`: what gets blurred (default: the input).
//   passes: run the shader this many times, each pass reading the last.
// The same shader runs in the preview and the export. Applied to a clip
// (clip.effects) it sees only that clip, in the clip's own frame (its box,
// unrotated; edges clamp); on an effect track it sees everything below it.
//
// Units are relative to the canvas height, never device pixels: uUnit is the
// picture's px per canvas height (GLSL `unitUV()` turns that into uv), so a
// small clip or a text box gets the same blur/pixel size as a full-frame one,
// and the preview (small) and the export (full size) look the same.

export interface EffectParam { key: string; label: string; min: number; max: number; def: number; step?: number; unit?: string }
export interface EffectDef {
  id: string;
  name: string;
  category: 'Basic' | 'Photo' | 'Blur' | 'Retro' | 'Glitch' | 'Light' | 'Motion' | 'Distort' | 'Color' | 'Frame';
  params: EffectParam[];
  glsl: string;
  /** Gaussian blur of the input bound as `blurred(uv)`: sigma as a fraction of the canvas height. */
  blur?: (params: number[], intensity: number) => number;
  /** GLSL `vec4 prep(vec2 uv)`: the picture that gets blurred. */
  prep?: string;
  /** Number of passes (each reads the previous one), default 1. */
  passes?: number;
  /** Time (s) the library thumbnail shows. */
  thumbT?: number;
  /** Param values for the library thumbnail (stronger than the defaults so the effect reads on a small card). */
  thumbParams?: Record<string, number>;
  /** One-tap settings: params that differ from the defaults. */
  styles?: { name: string; p: Record<string, number> }[];
  /** Approximate swatch colors for the library card (until thumbnails are rendered). */
  swatch?: [string, string];
  /** Internal pass, not shown in the library. */
  hidden?: boolean;
}

const I: EffectParam = { key: 'intensity', label: 'Intensity', min: 0, max: 100, def: 70 };
const AMOUNT = (def = 40): EffectParam => ({ key: 'amount', label: 'Amount', min: 0, max: 100, def });

export const GLSL_HELPERS = `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise2(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p) { return noise2(p) * 0.5 + noise2(p * 2.03 + 17.0) * 0.3 + noise2(p * 4.01 + 41.0) * 0.2; }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// Interleaved gradient noise: per-pixel jitter that hides sampling steps.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Straight color of a premultiplied sample, and back.
vec3 unpre(vec4 c) { return c.a > 1e-5 ? c.rgb / c.a : vec3(0.0); }
vec4 pre(vec3 rgb, float a) { return vec4(clamp(rgb, 0.0, 1.0) * a, a); }
float aspect() { return uRes.x / uRes.y; }
// uv offset of one canvas height (sizes stay the same on a small clip or text as on a full-screen one).
vec2 unitUV() { return vec2(uUnit) / uRes; }
vec3 hue2rgb(float h) { return clamp(abs(mod(h * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
vec3 rotHue(vec3 c, float a) { const vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }
vec3 screen(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * (1.0 - b); }
`;

export const EFFECTS: EffectDef[] = [
  { id: 'opacity', name: 'Opacity', category: 'Basic', hidden: true, params: [], glsl: `vec4 effect(vec2 uv) { return src(uv) * uIntensity; }` },
  // Animation blur: uP[0] = sigma in canvas px at 1080p (compose.ts, Blur in/out).
  {
    id: 'blur-px', name: 'Blur (px)', category: 'Blur', hidden: true, params: [{ key: 'px', label: 'Pixels', min: 0, max: 200, def: 10 }],
    blur: (p, k) => (p[0] / 1080) * k,
    glsl: `vec4 effect(vec2 uv) { return blurred(uv); }`,
  },

  // ---- Blur
  {
    id: 'blur', thumbParams: { amount: 55 }, name: 'Blur', category: 'Blur', swatch: ['#556', '#99a'],
    params: [AMOUNT(40)],
    // 10 = a soft touch (2 px at 1080p), 40 = clearly out of focus, 100 = a wash of color.
    blur: (p, k) => 0.075 * Math.pow(Math.max(0, p[0]) / 100, 1.6) * k,
    glsl: `vec4 effect(vec2 uv) { return blurred(uv); }`,
  },
  {
    id: 'zoom-blur', thumbParams: { amount: 70 }, name: 'Zoom blur', category: 'Blur', swatch: ['#335', '#aab'], passes: 2,
    params: [AMOUNT(40), { key: 'cx', label: 'Center X', min: 0, max: 100, def: 50, unit: '%' }, { key: 'cy', label: 'Center Y', min: 0, max: 100, def: 50, unit: '%' }],
    // Two passes of 24 taps (the second fills the gaps of the first): 576 samples, no steps.
    glsl: `vec4 effect(vec2 uv) {
      vec2 c = vec2(uP[1], uP[2]) / 100.0;
      float span = uP[0] / 100.0 * 0.35 * uIntensity;
      if (uPass > 0.5) span /= 24.0;
      float j = ign(gl_FragCoord.xy + uPass * 11.0) - 0.5;
      vec4 s = vec4(0.0);
      for (int i = 0; i < 24; i++) { float t = (float(i) + 0.5 + j) / 24.0 - 0.5; s += src(c + (uv - c) * (1.0 - span * t)); }
      return s / 24.0; }`,
  },
  {
    id: 'motion-blur', thumbParams: { amount: 70 }, name: 'Motion blur', category: 'Blur', swatch: ['#445', '#bbc'], passes: 2,
    params: [AMOUNT(40), { key: 'angle', label: 'Angle', min: 0, max: 180, def: 0, unit: '°' }],
    glsl: `vec4 effect(vec2 uv) {
      float a = radians(uP[1]);
      vec2 d = vec2(cos(a), sin(a)) * unitUV() * uP[0] / 100.0 * 0.16 * uIntensity;
      if (uPass > 0.5) d /= 24.0;
      float j = ign(gl_FragCoord.xy + uPass * 11.0) - 0.5;
      vec4 s = vec4(0.0);
      for (int i = 0; i < 24; i++) s += src(uv + d * ((float(i) + 0.5 + j) / 24.0 - 0.5));
      return s / 24.0; }`,
  },
  {
    id: 'spin-blur', thumbParams: { amount: 70 }, name: 'Spin blur', category: 'Blur', swatch: ['#334', '#99b'], passes: 2,
    params: [AMOUNT(35)],
    glsl: `vec4 effect(vec2 uv) {
      float span = uP[0] / 100.0 * 0.5 * uIntensity;
      if (uPass > 0.5) span /= 24.0;
      float j = ign(gl_FragCoord.xy + uPass * 11.0) - 0.5;
      vec2 d = (uv - 0.5) * vec2(aspect(), 1.0);
      vec4 s = vec4(0.0);
      for (int i = 0; i < 24; i++) { float an = span * ((float(i) + 0.5 + j) / 24.0 - 0.5);
        vec2 r = mat2(cos(an), sin(an), -sin(an), cos(an)) * d; s += src(r / vec2(aspect(), 1.0) + 0.5); }
      return s / 24.0; }`,
  },
  {
    id: 'tilt-shift', thumbParams: { amount: 100 }, name: 'Tilt-shift', category: 'Blur', swatch: ['#3a5', '#9cf'],
    params: [AMOUNT(50), { key: 'focus', label: 'Focus line', min: 0, max: 100, def: 55, unit: '%' }, { key: 'size', label: 'Sharp band', min: 5, max: 80, def: 25, unit: '%' }],
    blur: (p, k) => 0.03 * (p[0] / 100) * k,
    glsl: `vec4 effect(vec2 uv) {
      float d = abs(uv.y - uP[1] / 100.0); float band = uP[2] / 200.0;
      float m = smoothstep(band, band + 0.25, d);
      vec4 c = src(uv), b = blurred(uv);
      vec4 o = mix(c, b, m);
      vec3 rgb = unpre(o); rgb = mix(vec3(luma(rgb)), rgb, 1.0 + 0.25 * uIntensity * uP[0] / 100.0); // toy-like color pop
      return pre(rgb, o.a); }`,
  },

  // ---- Photo: one-slider photo tools (local contrast, glow, film looks). Each is
  // a single shader on the clip; the blurred copy gives the "local" part.
  {
    id: 'details', name: 'Details', category: 'Photo', swatch: ['#567', '#cde'], thumbParams: { structure: 80 },
    params: [{ key: 'structure', label: 'Structure', min: 0, max: 100, def: 40 }, { key: 'sharpen', label: 'Sharpen', min: 0, max: 100, def: 20 }],
    styles: [{ name: 'Subtle', p: { structure: 20, sharpen: 10 } }, { name: 'Crisp', p: { structure: 25, sharpen: 60 } }, { name: 'Texture', p: { structure: 75, sharpen: 15 } }, { name: 'Max', p: { structure: 100, sharpen: 70 } }],
    blur: () => 0.006,
    // Structure: boost luma detail against a soft copy (no color fringes). Sharpen: a fine unsharp mask on luma.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); vec3 b = unpre(blurred(uv)); float k = uIntensity;
      float l = luma(rgb), lb = luma(b);
      vec2 px = 0.7 * unitUV() / 1080.0;
      float ln = (luma(unpre(src(uv + vec2(px.x, 0.0)))) + luma(unpre(src(uv - vec2(px.x, 0.0)))) + luma(unpre(src(uv + vec2(0.0, px.y)))) + luma(unpre(src(uv - vec2(0.0, px.y))))) * 0.25;
      float d = (l - lb) * uP[0] / 100.0 * 2.2 + (l - ln) * uP[1] / 100.0 * 3.0;
      d *= 1.0 - 0.6 * abs(l * 2.0 - 1.0); // gentler in deep shadows and bright highlights
      return pre(rgb + d * k, c.a); }`,
  },
  {
    id: 'hdr', name: 'HDR', category: 'Photo', swatch: ['#246', '#fc6'], thumbParams: { strength: 85 },
    params: [{ key: 'strength', label: 'Strength', min: 0, max: 100, def: 55 }, { key: 'saturation', label: 'Saturation', min: -100, max: 100, def: 25 }],
    styles: [{ name: 'Natural', p: { strength: 35, saturation: 10 } }, { name: 'Landscape', p: { strength: 65, saturation: 40 } }, { name: 'People', p: { strength: 30, saturation: -5 } }, { name: 'Strong', p: { strength: 100, saturation: 30 } }, { name: 'Faded', p: { strength: 75, saturation: -45 } }],
    blur: () => 0.025,
    // Local tone mapping: shadows lift and highlights come down by area (blurred luma), detail is boosted.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uP[0] / 100.0 * uIntensity;
      float l = luma(rgb), lb = luma(unpre(blurred(uv)));
      float target = mix(lb, 0.5 + (lb - 0.5) * 0.45, k); // flatten the big areas
      float nl = clamp(target + (l - lb) * (1.0 + 2.2 * k), 0.0, 1.0);
      vec3 o = rgb * (nl + 1e-3) / (l + 1e-3);
      o = mix(vec3(luma(o)), o, 1.0 + uP[1] / 100.0 * uIntensity);
      return pre(mix(rgb, o, min(1.0, k * 1.6)), c.a); }`,
  },
  {
    id: 'soft-glow', name: 'Soft glow', category: 'Photo', swatch: ['#fdb', '#fff'], thumbParams: { glow: 80 },
    params: [{ key: 'glow', label: 'Glow', min: 0, max: 100, def: 45 }, { key: 'warmth', label: 'Warmth', min: -100, max: 100, def: 25 }],
    styles: [{ name: 'Gentle', p: { glow: 25, warmth: 10 } }, { name: 'Warm', p: { glow: 55, warmth: 75 } }, { name: 'Cool', p: { glow: 50, warmth: -60 } }, { name: 'Dreamy', p: { glow: 100, warmth: 30 } }],
    blur: () => 0.012,
    // Dreamy portrait glow: soft-light a blurred copy over the picture, a touch of warmth.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); vec3 b = unpre(blurred(uv)); float k = uP[0] / 100.0 * uIntensity;
      vec3 o = mix(rgb, b, 0.3 * k); // soften
      o = screen(o, b * b * 0.75 * k); // bright areas bloom
      o = mix(vec3(luma(o)), o, 1.0 - 0.15 * k);
      float w = uP[1] / 100.0 * k; o *= vec3(1.0 + 0.08 * w, 1.0 + 0.02 * w, 1.0 - 0.08 * w);
      return pre(o, c.a); }`,
  },
  {
    id: 'drama', name: 'Drama', category: 'Photo', swatch: ['#222', '#9ab'], thumbParams: { strength: 85 },
    params: [{ key: 'strength', label: 'Strength', min: 0, max: 100, def: 55 }, { key: 'saturation', label: 'Saturation', min: -100, max: 100, def: -40 }],
    styles: [{ name: 'Light', p: { strength: 30, saturation: -10 } }, { name: 'Color', p: { strength: 60, saturation: 20 } }, { name: 'Gritty', p: { strength: 90, saturation: -60 } }, { name: 'Storm', p: { strength: 100, saturation: -30 } }, { name: 'Mono', p: { strength: 75, saturation: -100 } }],
    blur: () => 0.015,
    // Gritty, moody local contrast with pulled-back color.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uP[0] / 100.0 * uIntensity;
      float l = luma(rgb), lb = luma(unpre(blurred(uv)));
      float nl = clamp(l + (l - lb) * 3.5 * k, 0.0, 1.0);
      nl = mix(nl, nl * nl * (3.0 - 2.0 * nl), 0.5 * k);
      vec3 o = rgb * (nl + 1e-3) / (l + 1e-3);
      o = mix(vec3(luma(o)), o, max(0.0, 1.0 + uP[1] / 100.0 * uIntensity));
      return pre(o, c.a); }`,
  },
  {
    id: 'grainy-film', name: 'Grainy film', category: 'Photo', swatch: ['#665', '#cb9'], thumbParams: { grain: 70 },
    params: [{ key: 'grain', label: 'Grain', min: 0, max: 100, def: 40 }, { key: 'fade', label: 'Fade', min: 0, max: 100, def: 25 }],
    styles: [{ name: 'Fine', p: { grain: 18, fade: 10 } }, { name: 'Classic', p: { grain: 45, fade: 30 } }, { name: 'High speed', p: { grain: 85, fade: 20 } }, { name: 'Washed', p: { grain: 35, fade: 90 } }],
    // Film tone (soft S-curve, lifted blacks, slightly warm) plus moving grain.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uIntensity;
      vec3 s = rgb * rgb * (3.0 - 2.0 * rgb); vec3 o = mix(rgb, s, 0.35 * k);
      float f = uP[1] / 100.0 * k; o = o * (1.0 - 0.16 * f) + vec3(0.12, 0.11, 0.09) * f;
      vec2 p = uv * uRes / uUnit * 700.0; float fr = floor(uTime * 24.0);
      float n = noise2(p + fr * vec2(37.1, 17.3)) + noise2(p * 2.3 + fr * vec2(11.7, 29.1)) * 0.6 - 0.8;
      float l = luma(o); o += n * 0.22 * uP[0] / 100.0 * k * (0.3 + 2.8 * l * (1.0 - l));
      return pre(o, c.a); }`,
  },
  {
    id: 'retro', name: 'Retro', category: 'Photo', swatch: ['#a63', '#fd8'], thumbParams: { leak: 80, scratches: 60 },
    params: [{ key: 'leak', label: 'Light leak', min: 0, max: 100, def: 50 }, { key: 'scratches', label: 'Scratches', min: 0, max: 100, def: 30 }, { key: 'age', label: 'Age', min: 0, max: 100, def: 45 }, { key: 'tint', label: 'Leak color', min: -180, max: 180, def: 0, unit: '°' }, { key: 'corner', label: 'Leak corner', min: 1, max: 4, def: 1, step: 1 }],
    styles: [{ name: 'Sunny', p: { leak: 80, scratches: 0, age: 30 } }, { name: 'Rose leak', p: { leak: 75, scratches: 10, age: 30, tint: -45, corner: 2 } }, { name: 'Blue leak', p: { leak: 70, scratches: 10, age: 25, tint: 180, corner: 3 } }, { name: 'Scratched', p: { leak: 20, scratches: 90, age: 60 } }, { name: 'Attic', p: { leak: 0, scratches: 55, age: 100 } }, { name: 'Burnt', p: { leak: 100, scratches: 40, age: 80, tint: -15, corner: 4 } }],
    // Aged print: faded warm color, a drifting light leak from a corner, dust and scratches.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uIntensity;
      float age = uP[2] / 100.0 * k;
      vec3 o = mix(rgb, vec3(luma(rgb)), 0.35 * age); o = o * (1.0 - 0.2 * age) + vec3(0.14, 0.1, 0.05) * age;
      o *= vec3(1.0 + 0.06 * age, 1.0, 1.0 - 0.1 * age);
      vec2 lc = vec2(1.05 + 0.08 * sin(uTime * 0.3), -0.1 + 0.08 * cos(uTime * 0.23));
      vec2 lu = vec2(uP[4] > 1.5 && uP[4] < 3.5 ? 1.0 - uv.x : uv.x, uP[4] > 2.5 ? 1.0 - uv.y : uv.y); // 1 top right, 2 top left, 3 bottom left, 4 bottom right
      float lk = exp(-2.0 * length((lu - lc) * vec2(aspect(), 1.0))) * uP[0] / 100.0 * k;
      o = screen(o, clamp(rotHue(vec3(1.0, 0.5, 0.18), radians(uP[3])), 0.0, 1.0) * lk * 1.9);
      float fr = floor(uTime * 12.0);
      float x = uv.x * 160.0 + hash12(vec2(fr, 3.0)) * 50.0;
      float line = step(0.985, hash12(vec2(floor(x), fr))) * smoothstep(0.5, 0.0, abs(fract(x) - 0.5)) * hash12(vec2(floor(uv.y * 6.0), fr + floor(x)));
      float dust = step(0.9993, hash12(floor(uv * uRes / uUnit * 400.0) + fr * 13.0));
      o = mix(o, vec3(0.95, 0.92, 0.85), (line * 0.5 + dust) * uP[1] / 100.0 * k);
      return pre(o, c.a); }`,
  },
  {
    id: 'grunge', name: 'Grunge', category: 'Photo', swatch: ['#543', '#987'], thumbParams: { texture: 80 },
    params: [{ key: 'texture', label: 'Texture', min: 0, max: 100, def: 50 }, { key: 'tone', label: 'Tone', min: 0, max: 100, def: 30 }, { key: 'pattern', label: 'Pattern', min: 1, max: 8, def: 1, step: 1 }],
    styles: [{ name: 'Rust', p: { texture: 65, tone: 8, pattern: 2 } }, { name: 'Moss', p: { texture: 60, tone: 50, pattern: 3 } }, { name: 'Steel', p: { texture: 70, tone: 95, pattern: 4 } }, { name: 'Paper', p: { texture: 35, tone: 18, pattern: 5 } }, { name: 'Wrecked', p: { texture: 100, tone: 25, pattern: 7 } }],
    // A worn texture (multiplied blotches and specks), toned color and harder contrast. The texture holds still.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uIntensity;
      vec2 p = uv * vec2(aspect(), 1.0) + (floor(uP[2] + 0.5) - 1.0) * vec2(5.3, 9.1);
      float t = fbm(p * 6.0 + 7.0) * 0.7 + fbm(p * 28.0) * 0.3;
      float specks = smoothstep(0.82, 0.9, noise2(p * 140.0));
      float tex = uP[0] / 100.0 * k;
      vec3 o = rgb * mix(1.0, 0.55 + 0.75 * t, tex) * (1.0 - specks * 0.35 * tex);
      vec3 tint = hue2rgb(uP[1] / 100.0 * 0.6 + 0.02);
      o = mix(o, luma(o) * (0.6 + 0.8 * tint), 0.45 * k);
      o = (o - 0.5) * (1.0 + 0.35 * k) + 0.5;
      return pre(o, c.a); }`,
  },
  {
    id: 'noir', name: 'Noir', category: 'Photo', swatch: ['#000', '#bbb'], thumbParams: { grain: 50, wash: 40 },
    params: [{ key: 'grain', label: 'Grain', min: 0, max: 100, def: 30 }, { key: 'wash', label: 'Wash', min: 0, max: 100, def: 20 }],
    styles: [{ name: 'Clean', p: { grain: 0, wash: 0 } }, { name: 'Silver', p: { grain: 20, wash: 80 } }, { name: 'Street', p: { grain: 75, wash: 10 } }, { name: 'Haze', p: { grain: 40, wash: 100 } }],
    blur: () => 0.01,
    // Black and white with deep blacks, a silvery highlight wash, grain and a dark edge.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uIntensity;
      float l = dot(rgb, vec3(0.3, 0.6, 0.1)); float lb = luma(unpre(blurred(uv)));
      l = clamp(l + (l - lb) * 1.2 * k, 0.0, 1.0);
      float s = l * l * (3.0 - 2.0 * l); l = mix(l, s * s * (3.0 - 2.0 * s), 0.6 * k);
      l = mix(l, screen(vec3(l), vec3(lb * lb)).x, uP[1] / 100.0 * k * 0.6);
      vec2 p = uv * uRes / uUnit * 760.0; float fr = floor(uTime * 24.0);
      l += (noise2(p + fr * vec2(37.1, 17.3)) - 0.5) * 0.25 * uP[0] / 100.0 * k;
      vec2 d = (uv - 0.5) * 2.0; l *= 1.0 - smoothstep(0.5, 1.5, length(d)) * 0.7 * k;
      vec3 o = mix(rgb, vec3(l), k);
      return pre(o, c.a); }`,
  },
  {
    id: 'lens-blur', name: 'Lens blur', category: 'Photo', swatch: ['#357', '#adf'], thumbParams: { amount: 100 },
    params: [AMOUNT(60), { key: 'x', label: 'Focus X', min: 0, max: 100, def: 50, unit: '%' }, { key: 'y', label: 'Focus Y', min: 0, max: 100, def: 45, unit: '%' }, { key: 'size', label: 'Focus size', min: 5, max: 90, def: 35, unit: '%' }],
    styles: [{ name: 'Portrait', p: { amount: 70, y: 38, size: 32 } }, { name: 'Close-up', p: { amount: 90, y: 50, size: 15 } }, { name: 'Soft edges', p: { amount: 35, y: 50, size: 60 } }],
    blur: (p, k) => 0.035 * (p[0] / 100) * k,
    // A round area in focus, the rest falls off into a soft blur (portrait-mode look), with slightly brighter bokeh.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv), b = blurred(uv);
      vec2 d = (uv - vec2(uP[1], uP[2]) / 100.0) * vec2(aspect(), 1.0);
      float r = uP[3] / 100.0 * 0.6;
      float m = smoothstep(r, r + 0.35, length(d));
      vec3 bb = unpre(b); bb += max(vec3(0.0), bb - 0.7) * 0.6;
      return mix(c, pre(bb, b.a), m); }`,
  },
  {
    id: 'vintage', name: 'Vintage', category: 'Photo', swatch: ['#a85', '#edb'], thumbParams: { strength: 85 },
    params: [{ key: 'strength', label: 'Strength', min: 0, max: 100, def: 60 }, { key: 'vignette', label: 'Vignette', min: 0, max: 100, def: 45 }],
    styles: [{ name: 'Light', p: { strength: 30, vignette: 15 } }, { name: 'Print', p: { strength: 70, vignette: 0 } }, { name: 'Album', p: { strength: 85, vignette: 60 } }, { name: 'Antique', p: { strength: 100, vignette: 100 } }],
    blur: () => 0.003,
    // Old print: a little soft, yellowed, faded, with a dark edge.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); vec3 b = unpre(blurred(uv)); float k = uP[0] / 100.0 * uIntensity;
      vec3 o = mix(rgb, b, 0.5 * k);
      o = mix(o, vec3(luma(o)), 0.3 * k);
      o = vec3(o.r * (1.0 + 0.1 * k) + 0.03 * k, o.g * (1.0 + 0.03 * k) + 0.02 * k, o.b * (1.0 - 0.18 * k) + 0.04 * k);
      o = o * (1.0 - 0.12 * k) + 0.07 * k;
      vec2 d = (uv - 0.5) * 2.0; float v = 1.0 - smoothstep(0.4, 1.45, length(d * vec2(1.0, 0.9))) * 0.85;
      o *= mix(1.0, v, uP[1] / 100.0 * uIntensity);
      return pre(o, c.a); }`,
  },
  {
    id: 'tonal-contrast', name: 'Tonal contrast', category: 'Photo', swatch: ['#345', '#dca'], thumbParams: { low: 80, mid: 80, high: 80 },
    params: [{ key: 'low', label: 'Dark areas', min: 0, max: 100, def: 30 }, { key: 'mid', label: 'Midtones', min: 0, max: 100, def: 45 }, { key: 'high', label: 'Bright areas', min: 0, max: 100, def: 30 }],
    styles: [{ name: 'Skies', p: { low: 5, mid: 25, high: 90 } }, { name: 'Midtone pop', p: { low: 10, mid: 85, high: 10 } }, { name: 'Shadow detail', p: { low: 90, mid: 30, high: 5 } }, { name: 'Everything', p: { low: 75, mid: 75, high: 75 } }],
    blur: () => 0.012,
    // Local contrast set separately for dark, middle and bright areas (picked by the blurred luma).
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      float l = luma(rgb), lb = luma(unpre(blurred(uv)));
      float lo = 1.0 - smoothstep(0.1, 0.5, lb), hi = smoothstep(0.5, 0.9, lb), mi = 1.0 - lo - hi;
      float k = (lo * uP[0] + mi * uP[1] + hi * uP[2]) / 100.0 * uIntensity;
      float nl = clamp(l + (l - lb) * 2.4 * k, 0.0, 1.0);
      return pre(rgb * (nl + 1e-2) / (l + 1e-2), c.a); }`,
  },
  {
    id: 'halation', name: 'Halation', category: 'Photo', swatch: ['#200', '#f64'], thumbParams: { amount: 100, threshold: 45 },
    params: [AMOUNT(50), { key: 'size', label: 'Size', min: 0, max: 100, def: 35 }, { key: 'threshold', label: 'Threshold', min: 0, max: 100, def: 65 }, { key: 'hue', label: 'Color', min: 0, max: 360, def: 12, unit: '°' }],
    styles: [{ name: 'Film', p: { amount: 40, size: 25 } }, { name: 'Night lights', p: { amount: 85, size: 55, threshold: 55 } }, { name: 'Amber', p: { amount: 65, size: 45, hue: 32 } }, { name: 'Neon blue', p: { amount: 80, size: 60, hue: 215, threshold: 55 } }],
    blur: (p) => 0.003 + 0.022 * (p[1] / 100),
    // Light bleeding through film: a colored halo around the bright parts, strongest just outside them.
    prep: `vec4 prep(vec2 uv) { vec4 c = src(uv); float t = uP[2] / 100.0; return vec4(vec3(smoothstep(t - 0.1, t + 0.2, luma(unpre(c)))) * c.a, c.a); }`,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float t = uP[2] / 100.0;
      float halo = unpre(blurred(uv)).r * (1.0 - 0.75 * smoothstep(t - 0.1, t + 0.2, luma(rgb)));
      vec3 tint = mix(hue2rgb(uP[3] / 360.0), vec3(1.0), 0.08);
      return pre(screen(rgb, clamp(tint * halo * 1.3 * uP[0] / 100.0 * uIntensity, 0.0, 1.0)), c.a); }`,
  },
  {
    id: 'smooth-skin', name: 'Smooth skin', category: 'Photo', swatch: ['#c96', '#fdc'], thumbParams: { smooth: 100, glow: 40 },
    params: [{ key: 'smooth', label: 'Smoothing', min: 0, max: 100, def: 45 }, { key: 'glow', label: 'Brighten', min: 0, max: 100, def: 15 }],
    styles: [{ name: 'Natural', p: { smooth: 30, glow: 5 } }, { name: 'Soft', p: { smooth: 65, glow: 20 } }, { name: 'Bright', p: { smooth: 50, glow: 60 } }],
    blur: () => 0.005,
    // Only skin-colored pixels, and only fine texture: strong edges (eyes, lips, hair) keep their detail.
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c), b = unpre(blurred(uv));
      float y = luma(b), cb = (b.b - y) * 0.539, cr = (b.r - y) * 0.635;
      float skin = (1.0 - smoothstep(0.045, 0.11, length((vec2(cb, cr) - vec2(-0.08, 0.09)) * vec2(1.0, 0.9)))) * smoothstep(0.08, 0.2, y);
      float flat_ = 1.0 - smoothstep(0.04, 0.14, abs(luma(rgb) - y));
      vec3 o = mix(rgb, b, skin * flat_ * uP[0] / 100.0 * 0.85 * uIntensity);
      float g = skin * uP[1] / 100.0 * uIntensity;
      o += (1.0 - o) * o * 0.45 * g;
      return pre(o, c.a); }`,
  },

  // ---- Color
  {
    id: 'bw', name: 'Black & white', category: 'Color', swatch: ['#222', '#ddd'],
    params: [I, { key: 'filter', label: 'Color filter', min: 0, max: 100, def: 0 }, { key: 'hue', label: 'Filter color', min: 0, max: 360, def: 0, unit: '°' }, { key: 'contrast', label: 'Contrast', min: -100, max: 100, def: 0 }, { key: 'light', label: 'Brightness', min: -100, max: 100, def: 0 }],
    styles: [{ name: 'Neutral', p: { intensity: 100 } }, { name: 'Contrast', p: { intensity: 100, contrast: 60 } }, { name: 'Bright', p: { intensity: 100, light: 35, contrast: 10 } }, { name: 'Dark', p: { intensity: 100, light: -40, contrast: 25 } }, { name: 'Red filter', p: { intensity: 100, filter: 80, hue: 0, contrast: 20 } }, { name: 'Orange filter', p: { intensity: 100, filter: 70, hue: 30 } }, { name: 'Yellow filter', p: { intensity: 100, filter: 60, hue: 55 } }, { name: 'Green filter', p: { intensity: 100, filter: 70, hue: 120 } }, { name: 'Blue filter', p: { intensity: 100, filter: 70, hue: 225 } }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      // Weighted mix (reds and yellows a little brighter, like a panchromatic film) and a gentle S curve.
      // A color filter lightens its own color and darkens the opposite one (red filter: dark skies, light skin).
      vec3 w = vec3(0.30, 0.59, 0.11); vec3 f = w * hue2rgb(uP[2] / 360.0) + 1e-3;
      w = mix(w, f / (f.r + f.g + f.b), uP[1] / 100.0 * 0.85);
      float l = clamp(dot(rgb, w), 0.0, 1.0); l = mix(l, l * l * (3.0 - 2.0 * l), 0.35);
      l = pow(l, exp2(-uP[4] / 100.0));
      l = clamp((l - 0.5) * (uP[3] >= 0.0 ? 1.0 + uP[3] / 100.0 : 1.0 + uP[3] / 200.0) + 0.5, 0.0, 1.0);
      return pre(mix(rgb, vec3(l), uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'sepia', name: 'Sepia', category: 'Color', swatch: ['#5a3d1e', '#e8c99b'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float l = luma(rgb);
      // Toned print: deep brown shadows, warm cream highlights.
      vec3 tone = mix(vec3(0.16, 0.09, 0.04), vec3(1.0, 0.93, 0.78), smoothstep(0.0, 1.0, l));
      tone = mix(tone, vec3(1.0, 0.97, 0.9), smoothstep(0.75, 1.0, l) * 0.6);
      return pre(mix(rgb, tone, uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'invert', name: 'Invert', category: 'Color', swatch: ['#0ff', '#f0f'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); return pre(mix(rgb, 1.0 - rgb, uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'duotone', name: 'Duotone', category: 'Color', swatch: ['#1b1464', '#ff6b6b'],
    params: [I, { key: 'hue', label: 'Hue', min: 0, max: 360, def: 280, unit: '°' }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float l = smoothstep(0.03, 0.97, luma(rgb));
      vec3 dark = hue2rgb(uP[1] / 360.0) * 0.32 + 0.02;
      vec3 light = mix(hue2rgb(fract(uP[1] / 360.0 + 0.42)), vec3(1.0), 0.45);
      vec3 duo = mix(dark, light, l);
      return pre(mix(rgb, duo, uP[0] / 100.0 * uIntensity), c.a); }`,
  },
  {
    id: 'hue-cycle', name: 'Color cycle', category: 'Color', swatch: ['#f0f', '#0f0'],
    params: [{ key: 'speed', label: 'Speed', min: 0, max: 100, def: 30 }],
    thumbT: 1.6,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      return pre(mix(rgb, rotHue(rgb, uTime * uP[0] * 0.08 + 1.0), uIntensity), c.a); }`,
  },
  {
    id: 'posterize', name: 'Posterize', category: 'Color', swatch: ['#e63', '#36c'],
    params: [{ key: 'levels', label: 'Levels', min: 2, max: 12, def: 5, step: 1 }],
    // Smoothed a touch first so flat areas become clean bands (no speckle), band edges antialiased.
    blur: () => 0.0025,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(blurred(uv)); float n = max(2.0, floor(uP[0])) - 1.0;
      vec3 x = rgb * n; vec3 w = max(fwidth(x), vec3(1e-3)) * 0.75;
      vec3 q = (floor(x) + smoothstep(0.5 - w, 0.5 + w, fract(x))) / n;
      return pre(mix(unpre(c), q, uIntensity), c.a); }`,
  },

  // ---- Retro
  {
    id: 'vhs', name: 'VHS', category: 'Retro', swatch: ['#2b2d6e', '#f25f5c'], params: [I],
    thumbT: 2.2,
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity;
      float fr = floor(uTime * 30.0);
      float line = floor(uv.y * uRes.y / uUnit * 360.0);
      // Wobbly lines and a tracking band that rolls down the picture.
      float jit = (noise2(vec2(line * 0.07, uTime * 7.0)) - 0.5) * 0.004;
      float band = fract(uTime * 0.11 + 0.3);
      float inBand = exp(-pow((uv.y - band) * 18.0, 2.0));
      jit += inBand * (hash12(vec2(line, fr)) - 0.5) * 0.025;
      vec2 q = vec2(uv.x + jit * k, uv.y);
      vec4 s0 = src(q);
      // Chroma smeared to the right (soft, offset), luma stays sharp.
      vec3 ch = vec3(0.0);
      for (int i = 0; i < 8; i++) ch += unpre(src(q + vec2((float(i) - 1.5) * 0.005 * unitUV().x * k, 0.0)));
      ch /= 8.0;
      vec3 sharp = unpre(s0);
      vec3 col = ch - luma(ch) + luma(sharp);
      col = mix(sharp, col, k);
      col = mix(col, vec3(luma(col)), 0.12 * k);
      col = col * (1.0 - 0.1 * k) + vec3(0.05, 0.02, 0.07) * k; // lifted, slightly magenta blacks
      float n = hash12(vec2(floor(uv.x * uRes.x / uUnit * 240.0), line) + fr * 13.0) - 0.5;
      col += n * (0.05 + 0.3 * inBand) * k;
      return pre(col, s0.a); }`,
  },
  {
    id: 'old-film', name: 'Old film', category: 'Retro', swatch: ['#3b2f22', '#c9b48a'], params: [I],
    thumbT: 1.3,
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity; float fr = floor(uTime * 18.0);
      // Gate weave.
      vec2 j = vec2((hash12(vec2(fr, 3.0)) - 0.5) * 0.002, (hash12(vec2(fr, 1.0)) - 0.5) * 0.004) * k;
      vec4 s0 = src(uv + j); vec3 rgb = unpre(s0); float l = luma(rgb);
      l = mix(l, smoothstep(0.05, 0.95, l), 0.5);
      vec3 film = mix(vec3(0.12, 0.08, 0.05), vec3(1.0, 0.94, 0.8), l);
      // Grain, flicker, vignette.
      vec2 gp = uv * uRes / uUnit * 500.0;
      film += (noise2(gp + fr * 31.0) - 0.5) * 0.12;
      film *= 1.0 + (hash12(vec2(fr, 7.0)) - 0.5) * 0.14;
      vec2 d = (uv - 0.5) * vec2(aspect(), 1.0) / max(aspect(), 1.0);
      film *= 1.0 - smoothstep(0.25, 0.75, length(d)) * 0.55;
      // Scratches: thin bright vertical lines that live for a few frames.
      float sc = 0.0;
      for (int i = 0; i < 2; i++) {
        float seed = floor(uTime * 6.0) + float(i) * 17.0;
        float x = hash12(vec2(seed, 2.0)); float on = step(0.45, hash12(vec2(seed, 5.0)));
        float w = 0.6 / uRes.x + 0.0004;
        sc += on * (1.0 - smoothstep(0.0, w, abs(uv.x - x - sin(uv.y * 6.0 + seed) * 0.004))) * (0.4 + 0.4 * noise2(vec2(uv.y * 30.0, seed)));
      }
      // Dust: a few dark specks per frame.
      float dust = 0.0;
      for (int i = 0; i < 4; i++) {
        vec2 c = vec2(hash12(vec2(fr, float(i) * 3.1)), hash12(vec2(float(i) * 7.7, fr)));
        float r = 0.002 + 0.004 * hash12(vec2(fr + float(i), 9.0));
        vec2 dd = (uv - c) * uRes / uUnit;
        dust += (1.0 - smoothstep(r * 0.5, r, length(dd + vec2(noise2(dd * 400.0) * r * 0.6)))) * step(0.4, hash12(vec2(fr, float(i))));
      }
      film = film + sc * 0.6 - dust * 0.6;
      return pre(mix(rgb, film, k), s0.a); }`,
  },
  {
    id: 'grain', name: 'Film grain', category: 'Retro', swatch: ['#444', '#888'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uP[0] / 100.0 * uIntensity;
      // Grain cells about 1.3 px at 1080p, new every frame (24 fps), strongest in the midtones.
      vec2 p = uv * uRes / uUnit * 820.0; float fr = floor(uTime * 24.0);
      float n = noise2(p + fr * vec2(37.1, 17.3)) + noise2(p * 2.1 + fr * vec2(11.7, 29.1)) * 0.6 - 0.8;
      float l = luma(rgb); float w = 0.35 + 2.6 * l * (1.0 - l);
      return pre(rgb + n * 0.2 * k * w, c.a); }`,
  },
  {
    id: 'pixelate', name: 'Pixelate', category: 'Retro', swatch: ['#3a6', '#6c3'],
    params: [{ key: 'size', label: 'Block size', min: 2, max: 80, def: 18, unit: 'px' }],
    glsl: `vec4 effect(vec2 uv) {
      // Square blocks (size in px at 1080p), grid centred on the picture; each block is its average color.
      float s = max(1.0, uP[0] * uIntensity * uUnit / 1080.0);
      if (s <= 1.01) return src(uv);
      vec2 b = s / uRes; vec2 cell = (floor((uv - 0.5) / b) + 0.5) * b + 0.5;
      vec4 o = vec4(0.0);
      for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) o += src(cell + (vec2(x, y) - 1.0) * b / 3.0);
      return o / 9.0; }`,
  },
  {
    id: 'scanlines', name: 'CRT', category: 'Retro', swatch: ['#123', '#4a8'], params: [I],
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity;
      vec2 d = uv - 0.5;
      vec2 cuv = 0.5 + d * (1.0 + dot(d, d) * 0.22 * k) / (1.0 + 0.06 * k);
      // Rounded tube corners.
      vec2 e = abs(cuv - 0.5) * 2.0; float edge = 1.0 - smoothstep(0.97, 1.0, pow(pow(e.x, 6.0) + pow(e.y, 6.0), 1.0 / 6.0));
      vec4 s0 = src(clamp(cuv, 0.0, 1.0)); vec3 rgb = unpre(s0);
      // Lines every 3 device px (never finer, so no moire), RGB stripes, a little bloom.
      float ln = 0.5 + 0.5 * cos(cuv.y * uRes.y * 6.2831853 / 3.0);
      vec3 mask = 0.82 + 0.18 * vec3(cos(gl_FragCoord.x * 2.0944), cos(gl_FragCoord.x * 2.0944 - 2.0944), cos(gl_FragCoord.x * 2.0944 + 2.0944));
      vec3 col = rgb * mix(vec3(1.0), (0.62 + 0.55 * ln) * mask, k);
      col += max(rgb - 0.7, 0.0) * 0.4 * k;
      col *= 1.0 - k * smoothstep(0.3, 0.8, length(d * vec2(1.0, 1.1))) * 0.6;
      col *= mix(1.0, edge, k);
      return pre(col, s0.a); }`,
  },

  // ---- Glitch
  {
    id: 'rgb-split', thumbParams: { amount: 90 }, name: 'RGB split', category: 'Glitch', swatch: ['#f00', '#00f'],
    params: [AMOUNT(40), { key: 'angle', label: 'Angle', min: 0, max: 180, def: 0, unit: '°' }],
    glsl: `vec4 effect(vec2 uv) {
      float a = radians(uP[1]);
      vec2 o = vec2(cos(a), sin(a)) * unitUV() * uP[0] * 0.0007 * uIntensity;
      vec4 c = src(uv), r = src(uv + o), b = src(uv - o);
      return vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a))); }`,
  },
  {
    id: 'chromatic', thumbParams: { amount: 100 }, name: 'Lens fringe', category: 'Glitch', swatch: ['#f36', '#3cf'],
    params: [AMOUNT(45)],
    glsl: `vec4 effect(vec2 uv) {
      // Chromatic aberration like a cheap lens: grows toward the edges, each channel blurred along its shift.
      vec2 d = uv - 0.5; float k = uP[0] / 100.0 * 0.035 * uIntensity * dot(d, d) * 4.0;
      vec4 c = src(uv); vec3 acc = vec3(0.0); float ar = 0.0, ab = 0.0;
      for (int i = 0; i < 8; i++) { float t = (float(i) + 0.5) / 8.0;
        vec4 r = src(0.5 + d * (1.0 + k * t)); vec4 b = src(0.5 + d * (1.0 - k * t));
        acc.r += r.r; acc.b += b.b; ar += r.a; ab += b.a; }
      return vec4(acc.r / 8.0, c.g, acc.b / 8.0, max(c.a, max(ar, ab) / 8.0)); }`,
  },
  {
    id: 'glitch', name: 'Glitch', category: 'Glitch', swatch: ['#0ff', '#f0a'], params: [I],
    thumbT: 0.25,
    glsl: `vec4 effect(vec2 uv) {
      float k = uP[0] / 100.0 * uIntensity; float fr = floor(uTime * 12.0);
      // Bursts: some frames glitch hard, others barely.
      float burst = smoothstep(0.35, 0.9, hash12(vec2(fr, 91.0))) * 0.8 + 0.2;
      // Horizontal bands of random height slide sideways.
      float rows = mix(8.0, 40.0, hash12(vec2(fr, 5.0)));
      float band = floor(uv.y * rows);
      float on = step(1.0 - 0.45 * k * burst, hash12(vec2(band, fr)));
      float shift = (hash12(vec2(band, fr + 3.0)) - 0.5) * 0.18 * k * on;
      // Blocks: a few rectangles copy from elsewhere.
      vec2 blk = floor(uv * vec2(10.0, 18.0)); float bon = step(0.97 - 0.06 * k * burst, hash12(blk + fr * 1.7));
      vec2 q = vec2(fract(uv.x + shift + bon * (hash12(blk + 4.0) - 0.5) * 0.3), uv.y);
      float ca = (0.006 + 0.02 * on) * k * burst;
      vec4 c = src(q), r = src(q + vec2(ca, 0.0)), b = src(q - vec2(ca, 0.0));
      vec4 o = vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a)));
      vec3 rgb = unpre(o);
      rgb = mix(rgb, 1.0 - rgb, bon * step(0.5, hash12(blk + fr)) * k);
      rgb += (hash12(vec2(floor(uv.x * 200.0), floor(uv.y * 300.0)) + fr) - 0.5) * 0.08 * k * on;
      return pre(rgb, o.a); }`,
  },
  {
    id: 'shake', thumbParams: { intensity: 100 }, name: 'Camera shake', category: 'Motion', swatch: ['#355', '#8bb'], params: [I],
    thumbT: 0.7,
    glsl: `vec4 effect(vec2 uv) { float k = uP[0] / 100.0 * uIntensity;
      // Handheld-style: smooth noise for position and a little roll; zoomed in so the edges never show.
      vec2 o = (vec2(fbm(vec2(uTime * 6.0, 0.0)), fbm(vec2(0.0, uTime * 6.0 + 5.0))) - 0.5) * 0.06 * k;
      float r = (fbm(vec2(uTime * 4.0, 9.0)) - 0.5) * 0.06 * k;
      float z = 1.0 + 0.07 * k;
      vec2 d = (uv - 0.5 + o) * vec2(aspect(), 1.0); d = mat2(cos(r), sin(r), -sin(r), cos(r)) * d;
      return src(d / vec2(aspect(), 1.0) / z + 0.5); }`,
  },
  {
    id: 'zoom-pulse', name: 'Zoom pulse', category: 'Motion', swatch: ['#225', '#88f'],
    params: [I, { key: 'bpm', label: 'Beats per minute', min: 30, max: 200, def: 120 }],
    thumbT: 0.04,
    glsl: `vec4 effect(vec2 uv) { float ph = fract(uTime * uP[1] / 60.0);
      float z = 1.0 + 0.12 * uP[0] / 100.0 * uIntensity * pow(1.0 - ph, 3.0);
      return src((uv - 0.5) / z + 0.5); }`,
  },
  {
    id: 'strobe', name: 'Strobe', category: 'Light', swatch: ['#fff', '#000'],
    params: [I, { key: 'rate', label: 'Flashes per second', min: 1, max: 20, def: 6 }],
    thumbT: 0.02,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      float ph = fract(uTime * uP[1]); float f = (1.0 - smoothstep(0.0, 0.35, ph)) * uP[0] / 100.0 * uIntensity;
      return pre(mix(rgb, vec3(1.0), f * 0.85), c.a); }`,
  },

  // ---- Light
  {
    id: 'flash', name: 'Flash', category: 'Light', swatch: ['#fff', '#ffd'], params: [I],
    thumbT: 0.35,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      float f = (1.0 - smoothstep(0.0, 0.45, uProgress)) * uP[0] / 100.0 * uIntensity;
      // Overexposed bloom rather than a flat white card.
      vec3 o = mix(rgb, screen(rgb * 1.6, vec3(0.9)), f);
      return pre(o, c.a); }`,
  },
  {
    id: 'light-leak', thumbParams: { intensity: 100 }, name: 'Light leak', category: 'Light', swatch: ['#f60', '#fc6'], params: [I],
    thumbT: 1.2,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float k = uP[0] / 100.0 * uIntensity;
      vec2 a = vec2(aspect(), 1.0);
      // Two soft warm blooms drifting in from the edges, plus a hazy band.
      vec2 p1 = vec2(-0.05 + 0.35 * noise2(vec2(uTime * 0.21, 1.0)), 0.2 + 0.6 * noise2(vec2(3.0, uTime * 0.17)));
      vec2 p2 = vec2(1.05 - 0.3 * noise2(vec2(uTime * 0.19, 7.0)), 0.1 + 0.5 * noise2(vec2(9.0, uTime * 0.23)));
      float g1 = exp(-dot((uv - p1) * a, (uv - p1) * a) * 4.5), g2 = exp(-dot((uv - p2) * a, (uv - p2) * a) * 6.0);
      float bandv = exp(-pow((uv.x + uv.y * 0.4 - 0.2 - 0.6 * noise2(vec2(uTime * 0.13, 2.0))) * 3.0, 2.0)) * 0.5;
      vec3 leak = vec3(1.0, 0.42, 0.12) * g1 + vec3(1.0, 0.72, 0.3) * g2 + vec3(1.0, 0.3, 0.4) * bandv * fbm(uv * 3.0 + uTime * 0.1);
      return pre(screen(rgb, clamp(leak * k * 0.85, 0.0, 1.0)), c.a); }`,
  },
  {
    id: 'glow', thumbParams: { intensity: 85 }, name: 'Glow', category: 'Light', swatch: ['#fe8', '#fff'],
    params: [I, { key: 'radius', label: 'Radius', min: 0, max: 100, def: 50 }, { key: 'threshold', label: 'Threshold', min: 0, max: 100, def: 60 }],
    blur: (p) => 0.004 + 0.035 * (p[1] / 100),
    // Only the bright parts glow (soft knee).
    prep: `vec4 prep(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); float t = uP[2] / 100.0;
      float l = max(rgb.r, max(rgb.g, rgb.b)); float w = smoothstep(t - 0.15, t + 0.25, l);
      return vec4(rgb * w * c.a, c.a); }`,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c); vec4 b = blurred(uv);
      // Screen the glow over the (premultiplied) picture: it may spread past the clip's own shapes (text, stickers).
      vec3 g = clamp(b.rgb * 1.5 * uP[0] / 100.0 * uIntensity, 0.0, 1.0); float ga = max(g.r, max(g.g, g.b));
      return vec4(c.rgb + g - c.rgb * g, c.a + ga - c.a * ga); }`,
  },
  {
    id: 'vignette', name: 'Vignette', category: 'Light', swatch: ['#000', '#666'], params: [I],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec3 rgb = unpre(c);
      // Elliptical to the picture, smooth falloff, darkens without crushing color.
      vec2 d = (uv - 0.5) * 2.0; float r = length(d * vec2(1.0, 0.92)) / 1.414;
      float v = 1.0 - smoothstep(0.35, 1.05, r) * 0.95;
      v = pow(v, 1.4);
      return pre(rgb * mix(1.0, v, uP[0] / 100.0 * uIntensity), c.a); }`,
  },

  // ---- Distort
  {
    id: 'fisheye', name: 'Fisheye', category: 'Distort', swatch: ['#246', '#6ad'], params: [I],
    glsl: `vec4 effect(vec2 uv) {
      // Barrel bulge: the middle swells, the corners stay put, so no edge ever shows.
      vec2 a = vec2(aspect(), 1.0); vec2 d = (uv - 0.5) * a; float rc = length(0.5 * a);
      float k = uP[0] / 100.0 * uIntensity * 0.55;
      float r = length(d) / rc;
      float f = 1.0 - k * (1.0 - r * r);
      return src(0.5 + d * f / a); }`,
  },
  {
    id: 'mirror', name: 'Mirror', category: 'Distort', swatch: ['#468', '#8ac'], params: [],
    glsl: `vec4 effect(vec2 uv) { vec2 m = vec2(uv.x < 0.5 ? uv.x : 1.0 - uv.x, uv.y); return src(mix(uv, m, step(0.5, uIntensity))); }`,
  },
  {
    id: 'kaleido', name: 'Kaleidoscope', category: 'Distort', swatch: ['#a4f', '#4fa'],
    params: [{ key: 'sides', label: 'Sides', min: 3, max: 12, def: 6, step: 1 }],
    glsl: `vec4 effect(vec2 uv) { vec2 a = vec2(aspect(), 1.0); vec2 d = (uv - 0.5) * a; float an = atan(d.y, d.x), r = length(d);
      float s = 6.2831853 / max(3.0, floor(uP[0])); an = abs(mod(an + uTime * 0.2, s) - s / 2.0);
      // Sample the middle of the picture at a comfortable scale.
      vec2 k = vec2(cos(an), sin(an)) * r * 0.8 / a + 0.5;
      return mix(src(uv), src(k), uIntensity); }`,
  },
  {
    id: 'wave', thumbParams: { intensity: 100 }, name: 'Wave', category: 'Distort', swatch: ['#06c', '#6cf'], params: [I],
    glsl: `vec4 effect(vec2 uv) { float k = uP[0] / 100.0 * uIntensity;
      vec2 o = vec2(sin(uv.y * 14.0 + uTime * 3.0), cos(uv.x * 11.0 + uTime * 2.4)) * 0.01 * k;
      // Zoom a touch so the moving edges stay inside the picture.
      return src((uv - 0.5) / (1.0 + 0.02 * k) + 0.5 + o); }`,
  },
  {
    id: 'halftone', name: 'Halftone', category: 'Distort', swatch: ['#111', '#fd3'],
    params: [{ key: 'size', label: 'Dot size', min: 4, max: 40, def: 12, unit: 'px' }],
    glsl: `vec4 effect(vec2 uv) {
      // Print dots on a 45° grid; dot area follows the darkness of each cell, edges antialiased.
      float s = max(2.0, uP[0] * uUnit / 1080.0);
      vec2 p = uv * uRes; const float c45 = 0.70710678;
      mat2 R = mat2(c45, -c45, c45, c45);
      vec2 g = R * p / s; vec2 cell = floor(g) + 0.5;
      vec2 cuv = (transpose(R) * (cell * s)) / uRes;
      vec4 cs = src(clamp(cuv, 0.0, 1.0)); vec3 col = unpre(cs);
      float dark = 1.0 - luma(col);
      float r = sqrt(dark) * 0.62; float dist = length(g - cell);
      float aa = 1.0 / s;
      float dot = 1.0 - smoothstep(r - aa, r + aa, dist);
      vec3 ink = mix(col * 0.35, vec3(0.05), 0.5);
      vec3 paper = vec3(0.97, 0.95, 0.9);
      vec4 c = src(uv);
      vec3 o = mix(paper, ink, dot);
      return pre(mix(unpre(c), o, uIntensity), c.a); }`,
  },

  // ---- Frame
  {
    id: 'photo-frame', name: 'Photo frame', category: 'Frame', swatch: ['#fff', '#ddd'],
    params: [{ key: 'width', label: 'Width', min: 0, max: 20, def: 5, step: 0.5, unit: '%' }, { key: 'bottom', label: 'Extra bottom', min: 0, max: 25, def: 0, step: 0.5, unit: '%' }, { key: 'round', label: 'Round corners', min: 0, max: 100, def: 0 }, { key: 'rough', label: 'Rough edge', min: 0, max: 100, def: 0 }, { key: 'shade', label: 'Black to white', min: 0, max: 100, def: 100 }, { key: 'warm', label: 'Paper warmth', min: 0, max: 100, def: 0 }],
    styles: [{ name: 'White', p: {} }, { name: 'Black', p: { shade: 3 } }, { name: 'Thin', p: { width: 2 } }, { name: 'Instant', p: { width: 5, bottom: 14, round: 4, warm: 20, shade: 96 } }, { name: 'Rounded', p: { width: 4, round: 45 } }, { name: 'Old print', p: { width: 5, round: 10, rough: 25, warm: 75, shade: 92 } }, { name: 'Darkroom', p: { width: 4, rough: 85, shade: 2 } }, { name: 'Torn paper', p: { width: 6, rough: 100, warm: 30, shade: 97 } }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv);
      // Sizes are parts of the canvas height, so every side is equally wide.
      vec2 size = uRes / uUnit, p = uv * size; float w = uP[0] / 100.0;
      vec2 lo = vec2(w), hi = size - vec2(w, w + uP[1] / 100.0);
      vec2 mid = (lo + hi) * 0.5, h = max((hi - lo) * 0.5, vec2(1e-3));
      float r = uP[2] / 100.0 * 0.25 * min(1.0, min(h.x, h.y) * 4.0);
      vec2 q = abs(p - mid) - h + r;
      float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      float ro = uP[3] / 100.0;
      d += ((fbm(p * 22.0) - 0.5) * 0.03 + (noise2(p * 160.0) - 0.5) * 0.007) * ro;
      float aa = 1.0 / uUnit + 0.0015 * ro;
      vec3 paper = vec3(uP[4] / 100.0) * mix(vec3(1.0), vec3(1.0, 0.94, 0.82), uP[5] / 100.0);
      paper *= 1.0 - 0.06 * ro * fbm(p * 60.0);
      float on = smoothstep(-aa, aa, d) * step(1e-4, uP[0] + uP[1] + uP[2]) * uIntensity;
      return mix(c, vec4(paper, 1.0), on); }`,
  },
  {
    id: 'film-strip', name: 'Film strip', category: 'Frame', swatch: ['#111', '#bbb'],
    params: [{ key: 'width', label: 'Strip width', min: 4, max: 20, def: 9, step: 0.5, unit: '%' }, { key: 'speed', label: 'Roll speed', min: 0, max: 100, def: 0 }, { key: 'side', label: 'Holes on the sides', min: 0, max: 1, def: 0, step: 1 }],
    styles: [{ name: 'Still', p: {} }, { name: 'Rolling', p: { speed: 40 } }, { name: 'Vertical', p: { side: 1 } }, { name: 'Vertical roll', p: { side: 1, speed: 40 } }],
    thumbT: 0.4,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv);
      vec2 size = uRes / uUnit, p = uv * size;
      if (uP[2] > 0.5) { p = p.yx; size = size.yx; }
      float w = uP[0] / 100.0, aa = 1.0 / uUnit;
      float e = min(p.y, size.y - p.y); // distance to the nearer strip edge
      float strip = 1.0 - smoothstep(w - aa, w + aa, e);
      float pitch = w * 0.95;
      float x = (fract((p.x + uTime * uP[1] / 100.0 * 0.8) / pitch) - 0.5) * pitch;
      vec2 q = abs(vec2(x, e - w * 0.5)) - vec2(w * 0.2, w * 0.27) + w * 0.07;
      float hole = 1.0 - smoothstep(-aa, aa, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - w * 0.07);
      vec3 col = mix(vec3(0.035, 0.03, 0.028), vec3(0.93, 0.91, 0.86), hole);
      return mix(c, vec4(col, 1.0), strip * uIntensity); }`,
  },
  {
    id: 'letterbox', name: 'Letterbox', category: 'Frame', swatch: ['#000', '#555'],
    params: [{ key: 'bars', label: 'Bar height', min: 0, max: 30, def: 12, unit: '%' }],
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); float b = uP[0] / 100.0 * uIntensity; float px = 1.0 / uRes.y;
      float on = 1.0 - smoothstep(b - px, b, uv.y) * smoothstep(b - px, b, 1.0 - uv.y);
      return mix(c, vec4(0.0, 0.0, 0.0, 1.0), on); }`,
  },
  {
    id: 'split-screen', name: 'Split ×4', category: 'Frame', swatch: ['#333', '#999'], params: [],
    glsl: `vec4 effect(vec2 uv) { if (uIntensity < 0.5) return src(uv);
      vec2 f = fract(uv * 2.0); vec2 px = 2.0 / uRes;
      // Thin dark gutters between the four copies.
      float g = smoothstep(0.0, px.x * 2.0, min(f.x, 1.0 - f.x)) * smoothstep(0.0, px.y * 2.0, min(f.y, 1.0 - f.y));
      vec4 c = src(f); return vec4(c.rgb * mix(0.0, 1.0, g), c.a); }`,
  },
  {
    id: 'blur-frame', thumbParams: { intensity: 100 }, name: 'Blurred edges', category: 'Frame', swatch: ['#335', '#668'], params: [I],
    blur: () => 0.025,
    glsl: `vec4 effect(vec2 uv) { vec4 c = src(uv); vec2 d = (uv - 0.5) * 2.0;
      float m = smoothstep(0.35, 1.0, length(pow(abs(d), vec2(2.5))) ) * uP[0] / 100.0 * uIntensity;
      return mix(c, blurred(uv), clamp(m * 1.4, 0.0, 1.0)); }`,
  },
];

export const effectById = (id: string) => EFFECTS.find((e) => e.id === id);

export function defaultParams(def: EffectDef): Record<string, number> {
  return Object.fromEntries(def.params.map((p) => [p.key, p.def]));
}

export const LIBRARY_EFFECTS = EFFECTS.filter((e) => !e.hidden);
export const EFFECT_CATEGORIES = [...new Set(LIBRARY_EFFECTS.map((e) => e.category))];

/** The params of a one-tap style: the defaults with the style's values on top. */
export const styleParams = (def: EffectDef, p: Record<string, number>): Record<string, number> => ({ ...defaultParams(def), ...p });
