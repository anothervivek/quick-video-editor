// The film looks of the library: custom shaders like the ones people make (docs/FX.md), ready for every project. Using one
// copies it into the project, where the Shader Lab can change it. Loaded when an effects panel opens.

import type { ShaderDef } from '../shaders';

const H: Record<string, string> = {
  rnd: `float rnd(float n) { return fract(sin(n * 127.1) * 43758.5453); }`,
  rnd2: `float rnd2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }`,
  sm: `// smoothstep that may run downwards (a > b)
float sm(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }`,
  sq: `float sq(float x) { return x * x; }`,
  soft: `float soft(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rnd2(i), rnd2(i + vec2(1, 0)), f.x), mix(rnd2(i + vec2(0, 1)), rnd2(i + vec2(1, 1)), f.x), f.y); }`,
  clouds: `float clouds(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * soft(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; } return s; }`,
  lum: `float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }`,
  mirrorUV: `vec2 mirrorUV(vec2 u) { return 1.0 - abs(mod(u, 2.0) - 1.0); }`,
  shape: `vec2 shape() { return vec2(1.0, uRes.y / uRes.x); }`,
  centred: `vec2 centred(vec2 uv) { return (uv - 0.5) * shape(); }`,
  pix: `// pixel centre: per-pixel jitter that hides sampling steps
vec2 pix(vec2 uv) { return floor(uv * uRes) + 0.5; }`,
  heatRamp: `vec3 heatRamp(float v) { v = clamp(v, 0.0, 1.0); vec3 c = mix(vec3(0.01, 0, 0.1), vec3(0.2, 0, 0.55), smoothstep(0.0, 0.2, v));
  c = mix(c, vec3(0.85, 0.05, 0.45), smoothstep(0.2, 0.42, v)); c = mix(c, vec3(1, 0.4, 0.05), smoothstep(0.42, 0.62, v));
  c = mix(c, vec3(1, 0.85, 0.1), smoothstep(0.62, 0.82, v)); return mix(c, vec3(1, 1, 0.9), smoothstep(0.82, 1.0, v)); }`,
  xrayRamp: `vec3 xrayRamp(float v) { v = clamp(v, 0.0, 1.0); vec3 c = mix(vec3(0, 0.012, 0.04), vec3(0.03, 0.22, 0.45), smoothstep(0.0, 0.3, v));
  c = mix(c, vec3(0.45, 0.85, 1), smoothstep(0.3, 0.7, v)); return mix(c, vec3(1), smoothstep(0.7, 1.0, v)); }`,
  turn: `mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }`,
  grain3: `float grain3(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }`,
  smooth3: `float smooth3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(grain3(i), grain3(i + vec3(1, 0, 0)), f.x), mix(grain3(i + vec3(0, 1, 0)), grain3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(grain3(i + vec3(0, 0, 1)), grain3(i + vec3(1, 0, 1)), f.x), mix(grain3(i + vec3(0, 1, 1)), grain3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }`,
  gas: `float gas(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * smooth3(p); p *= 2.07; a *= 0.5; } return s; }`,
  toUV: `vec2 toUV(vec2 p) { return p / shape() + 0.5; }`,
};
const use = (...names: string[]) => names.map((n) => H[n]).join('\n');

export const LOOKS: ShaderDef[] = [
  {
    id: 'sh:look-liquid-fire', name: "Liquid fire", kind: 'effect', category: 'Film looks',
    params: [
      {"key": "to_look", "label": "Turns into", "type": "choice", "options": ["Normal", "Heat", "X-ray", "Light stream"], "def": 1},
      {"key": "seconds", "label": "Takes", "type": "float", "min": 0.2, "max": 10, "step": 0.05, "unit": "s", "def": 1.4},
      {"key": "delay", "label": "Starts after", "type": "float", "min": 0, "max": 20, "step": 0.05, "unit": "s", "def": 0.2},
      {"key": "origin", "label": "Starts at", "type": "point", "def": [0.5, 0.365]},
      {"key": "color", "label": "Lip color", "type": "color", "def": [1, 0.28, 0.06]},
      {"key": "stream", "label": "Stream length", "type": "float", "min": 0, "max": 1, "step": 0.01, "def": 1},
      {"key": "stream_to", "label": "Stream toward", "type": "point", "def": [0.5, 0.1]},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
    ],
    inputs: [{"key": "matte", "label": "Cutout", "from": "matte"}],
    buffers: [{ name: 'swirl', scale: 0.5, glsl: `vec4 buffer(vec2 uv) { return vec4(curlAt(uv * 2.0 - 0.5), 0.0, 1.0); }` }],
    common: use('rnd', 'rnd2', 'sm', 'sq', 'soft', 'clouds', 'shape', 'centred', 'pix', 'lum', 'mirrorUV', 'heatRamp', 'xrayRamp') + `
#define T (uTime + u_phase)
#define P clamp((uTime - u_delay) / max(u_seconds, 0.01), 0.0, 1.0)
#define u_from_look 0.0
#define u_wind 0.0
// where the subject is: this clip's own cutout, if it has one
float body(vec2 u) { return has_matte > 0.5 ? tex(matte, u).r : 0.0; }
vec4 S(vec2 u) { return src(mirrorUV(u)); } // mirrored past the edges
vec3 lookNormal(vec2 u) { return S(u).rgb; }
vec3 lookHeat(vec2 u) { return heatRamp(lum(S(u).rgb) * 1.35 + 0.10); }
vec3 lookXray(vec2 u) {
  vec2 d = vec2(1.8 / 1080.0, 0); float gx = lum(S(u + d).rgb) - lum(S(u - d).rgb), gy = lum(S(u + d.yx).rgb) - lum(S(u - d.yx).rgb);
  return xrayRamp(length(vec2(gx, gy)) * 5.0 + 0.05 + (1.0 - lum(S(u).rgb)) * 0.10);
}
vec2 curlAt(vec2 u) {
  vec2 q = (u - 0.5) * shape() * 2.6, w = q + vec2(0, T * 0.22); const float e = 0.02;
  float a = clouds(w + vec2(0, e)) - clouds(w - vec2(0, e)), b = clouds(w + vec2(e, 0)) - clouds(w - vec2(e, 0)); return vec2(a, -b) / (2.0 * e);
}
vec2 flow(vec2 u) {
  vec2 curl = tex(swirl, u * 0.5 + 0.25).rg; // drawn once: it covers -0.5 to 1.5
  return u_wind > 0.5 ? curl * vec2(0.25, 0.42) + vec2(-1.7, 0.10) : curl * 0.55 + normalize((u_stream_to - u) * shape() + 1e-4) * 1.15;
}
// everything but the person flows away as light
vec3 lookStream(vec2 uv, vec2 u) {
  vec2 v = u; vec3 c = vec3(0), hot = vec3(0); float w = 1e-3, len = u_stream * (u_wind > 0.5 ? 1.0 : sm(0.02, 0.30, length((u - u_stream_to) * shape())));
  v -= flow(v) * 0.0048 * len * rnd2(pix(uv) + T) / shape();
  for (int i = 0; i < 60; i++) {
    float f = float(i) / 60.0; vec2 x = mirrorUV(v); vec3 s = src(x).rgb; float g = exp(-f * 2.2) * (1.0 - body(x) * 0.97);
    c += s * g; w += g; hot += s * g * sm(0.22, 0.8, lum(s)); v -= flow(v) * 0.0048 * len / shape();
  }
  c = c / w + hot / w * 1.5; c = mix(c, c * mix(vec3(0.8), u_color * 1.25, 0.6), 0.35) * 1.12;
  return mix(c, src(u).rgb * 1.05, body(u));
}
vec3 look(vec2 uv, vec2 u, float k) { return k < 0.5 ? lookNormal(u) : k < 1.5 ? lookHeat(u) : k < 2.5 ? lookXray(u) : lookStream(uv, u); }`,
    glsl: `// The new look leaves the starting point like burning liquid and bends the picture at its lip.
vec4 effect(vec2 uv) {
  vec2 p = centred(uv), q = p - (u_origin - 0.5) * shape();
  vec2 w1 = vec2(clouds(p * 2.3 + T * 0.12), clouds(p * 2.3 + 7.0 - T * 0.10)) - 0.5, w2 = vec2(clouds(p * 4.6 + w1 * 3.5 + 3.0), clouds(p * 4.6 + w1 * 3.5 + 11.0)) - 0.5;
  float d = length(q * vec2(1.15, 0.8) + w1 + w2 * 0.55) + (clouds(p * 9.0 + w2 * 4.0) - 0.5) * 0.16;
  float e = P * 1.75 - 0.12 - d, on = step(0.001, P) * step(P, 0.999);
  vec2 u = uv + (w2 * 0.16 + w1 * 0.06) * exp(-abs(e) * 9.0) * on; float k = sm(-0.008, 0.03, e); if (P >= 1.0) k = 1.0;
  vec3 c = k <= 0.0 ? look(uv, u, u_from_look) : k >= 1.0 ? look(uv, u, u_to_look) : mix(look(uv, u, u_from_look), look(uv, u, u_to_look), k);
  float hot = exp(-sq((e - 0.012) / 0.016)) * on;
  c += exp(-sq(e / 0.055)) * on * u_color * 0.75 + hot * mix(u_color, vec3(1.0, 0.95, 0.9), 0.72) * 1.5 + exp(-max(-e, 0.0) * 11.0) * step(e, 0.0) * u_color * 0.32 * on;
  return vec4(c, 1.0);
}`,
    note: "The new look leaves the starting point like burning liquid. Light stream needs a cutout: everything but the subject flows away.",
  },
  {
    id: 'sh:look-fire-reveal', name: "Burns through", kind: 'transition', category: 'Film looks',
    params: [
      {"key": "center", "label": "Starts at", "type": "point", "def": [0.5, 0.5]},
      {"key": "color", "label": "Fire", "type": "color", "def": [1.0, 0.36, 0.08]},
      {"key": "hot", "label": "Hottest", "type": "color", "def": [1.0, 0.9, 0.7]},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
      {"key": "smear", "label": "Motion blur", "type": "float", "min": 0, "max": 0.3, "step": 0.001, "def": 0.04},
    ],
    common: use('rnd', 'rnd2', 'sm', 'sq', 'soft', 'clouds', 'shape', 'centred', 'pix', 'mirrorUV') + `
#define T (uTime + u_phase)
vec3 A(vec2 u) { return from(mirrorUV(u)).rgb; }
vec3 B(vec2 u) { return to(mirrorUV(u)).rgb; }
vec3 move(vec2 u, float p) {
  vec2 q = (u - u_center) * shape(), w1 = vec2(clouds(q * 2.6 + T * 0.2), clouds(q * 2.6 + 7.0 - T * 0.2)) - 0.5, w2 = vec2(clouds(q * 5.0 + w1 * 4.0 + 3.0), clouds(q * 5.0 + w1 * 4.0 + 11.0)) - 0.5;
  float d = length(q + w1 * 0.9 + w2 * 0.5) * 0.75 + (clouds(q * 3.4 + w2 * 3.0) - 0.5) * 0.55, e = p * 1.55 - 0.18 - d, s = sm(0.0, 0.06, p) * sm(1.0, 0.9, p);
  vec2 off = (normalize(q + 1e-4) * 0.10 + w2 * 0.12) * exp(-abs(e) * 7.0) * s;
  vec3 c = mix(A(0.5 + (u - 0.5) / (1.0 + p * 0.9) - off) * (1.0 + p * 0.8), B(u + off), sm(-0.008, 0.03, e));
  return c + exp(-sq(e / 0.06)) * s * u_color * 0.9 + exp(-sq((e - 0.012) / 0.018)) * s * u_hot * 1.6;
}`,
    glsl: `vec4 transition(vec2 uv) {
  vec3 s = vec3(0); float jit = rnd2(pix(uv));
  for (int i = 0; i < 2; i++) s += move(uv, clamp(uProgress + u_smear * (float(i) + jit) / 2.0, 0.0, 1.0));
  return vec4(s / 2.0, 1.0);
}`,
    note: "Blue with a cyan color: electricity.",
  },
  {
    id: 'sh:look-black-hole', name: "Black hole", kind: 'generator', category: 'Film looks',
    params: [
      {"key": "distance", "label": "Distance", "type": "float", "min": 6, "max": 40, "step": 0.1, "def": 12},
      {"key": "tilt", "label": "Tilt", "type": "angle", "min": -90, "max": 90, "step": 0.1, "unit": "°", "def": 80},
      {"key": "roll", "label": "Roll", "type": "angle", "min": -180, "max": 180, "step": 0.1, "unit": "°", "def": 0},
      {"key": "center", "label": "Center", "type": "point", "def": [0.5, 0.5]},
      {"key": "brightness", "label": "Brightness", "type": "float", "min": 0, "max": 3, "step": 0.01, "def": 1},
      {"key": "speed", "label": "Disk speed", "type": "float", "min": 0, "max": 5, "step": 0.01, "unit": "x", "def": 1},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
    ],
    buffers: [{ name: 'view', scale: 0.6, glsl: `// Light rays bent by the hole, marched through the glowing disk. Two samples per pixel.
vec4 buffer(vec2 uv) {
  vec3 sum = vec3(0); float time = uTime * u_speed + u_phase;
  for (int s = 0; s < 2; s++) {
    vec2 u = centred(uv) + (vec2(s, 1 - s) * 0.5 - 0.25) / (uRes.x) - (u_center - 0.5) * shape(); u = turn(u_roll) * u; u.y = -u.y;
    vec3 p = vec3(0, u_distance * sin(u_tilt), -u_distance * cos(u_tilt)), f = normalize(-p), r = normalize(cross(vec3(0, 1, 0), f)), v = normalize(f * 1.25 + u.x * r + u.y * cross(f, r));
    float L = dot(cross(p, v), cross(p, v)), through = 1.0; vec3 c = vec3(0); bool caught = false;
    for (int i = 0; i < 300; i++) {
      float q = length(p); if (q < 1.0) { caught = true; break; }
      if (q > 30.0 && dot(p, v) > 0.0) break;
      float dt = max(0.025, 0.065 * q * (abs(p.y) < 0.6 ? 0.5 : 1.0)); v += -1.5 * L * p / pow(q, 5.0) * dt; vec3 np = p + v * dt;
      if (p.y * np.y < 0.0) {
        vec3 x = mix(p, np, p.y / (p.y - np.y)); float a = length(x.xz);
        if (a > 2.6 && a < 11.0) {
          float w = atan(x.z, x.x) + time * 9.0 / pow(a, 1.5), d = gas(vec3(a * 2.6, cos(w) * 2.5, sin(w) * 2.5)) * 1.4;
          d *= 0.45 + 0.55 * gas(vec3(a * 9.0, cos(w) * 3.0, sin(w) * 3.0)); d *= sm(2.6, 3.1, a) * sm(11.0, 5.0, a);
          float side = 1.0 + 0.55 * dot(normalize(vec3(-x.z, 0, x.x)), -normalize(v)) / sqrt(a * 0.35); side = pow(max(side, 0.1), 3.0); // the side coming at us is brighter
          c += through * mix(vec3(1.0, 0.28, 0.06), vec3(1.0, 0.86, 0.62), sm(7.0, 2.8, a)) * d * side * 3.2 * pow(3.0 / a, 1.3); through *= 1.0 - clamp(d * 1.1, 0.0, 0.9);
        }
      }
      p = np;
    }
    if (!caught) { vec3 g = normalize(v) * 90.0; c += through * (pow(smooth3(g * 2.2), 36.0) * 16.0 * vec3(0.9, 0.95, 1.0) + vec3(0.10, 0.05, 0.2) * pow(gas(g * 0.035), 2.2) * 1.3 + vec3(0.25, 0.08, 0.02) * pow(gas(g * 0.05 + 4.0), 4.0) * 2.0); }
    sum += c;
  }
  sum /= 2.0; return vec4(sum / (1.0 + sum * 0.42) * u_brightness, 1.0);
}` }],
    common: use('sm', 'turn', 'shape', 'centred', 'grain3', 'smooth3', 'gas') + `
`,
    glsl: `vec4 generate(vec2 uv) { return tex(view, uv); }`,
    note: "Heavy to draw: set Render scale to 50%, or use Render preview.",
  },
  {
    id: 'sh:look-star-trails', name: "Star trails", kind: 'effect', category: 'Film looks',
    params: [
      {"key": "center", "label": "Center", "type": "point", "def": [0.5, 0.455]},
      {"key": "length", "label": "Trail length", "type": "float", "min": 0, "max": 6, "step": 0.01, "def": 1.2},
      {"key": "spin", "label": "Turns", "type": "float", "min": -3, "max": 3, "step": 0.01, "unit": "rad/s", "def": 0.25},
      {"key": "amount", "label": "Trails", "type": "float", "min": 0, "max": 2, "step": 0.01, "def": 0.8},
      {"key": "leak", "label": "Light leak", "type": "float", "min": 0, "max": 2, "step": 0.01, "def": 0.25},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
    ],
    inputs: [{"key": "matte", "label": "Cutout", "from": "matte"}],
    common: use('rnd', 'rnd2', 'sm', 'sq', 'soft', 'clouds', 'shape', 'centred', 'pix') + `
#define T (uTime + u_phase)
// where the subject is: this clip's own cutout, if it has one
float body(vec2 u) { return has_matte > 0.5 ? tex(matte, u).r : 0.0; }`,
    glsl: `vec4 effect(vec2 uv) {
  vec2 p = centred(uv) - (u_center - 0.5) * shape(); float r = length(p), a = atan(p.y, p.x), who = body(uv);
  vec3 s = src(uv).rgb, t = vec3(0);
  // two sets of rings; every ring carries up to three arcs, the far set stays behind the person
  for (int j = 0; j < 2; j++) {
    float f = float(j), n = mix(120.0, 46.0, f), i = floor(r * n), q = fract(r * n) - 0.5;
    for (int k = 0; k < 3; k++) {
      float g = float(k), h = rnd(i * 1.7 + f * 91.0 + g * 13.0);
      if (h > mix(0.62, 0.34, f)) continue;
      float d = mod(rnd(i + f * 37.0 + g * 7.0) * 6.2832 + (u_spin * uTime) * (1.0 + 0.25 * f) - a, 6.2832);
      float len = u_length * (0.45 + 1.1 * rnd(i * 3.1 + g + f));
      float e = sm(len, 0.0, d) * sm(0.0, 0.012, d), w = mix(0.20, 0.10, f) * (0.6 + h);
      float b = exp(-q * q / (w * w)) * e * (0.35 + 1.1 * rnd(i * 5.3 + g));
      vec3 co = mix(vec3(0.55, 0.75, 1.0), mix(vec3(1.0), vec3(1.0, 0.72, 0.42), rnd(i + 9.0)), rnd(i * 2.3 + g));
      t += co * b * mix(1.0 - who * 0.97, 1.0 - who * 0.80, f);
    }
  }
  s += t * u_amount * sm(0.03, 0.16, r);
  // film light leak from both sides
  float n = clouds(vec2(uv.y * 1.4 + T * 0.25, T * 0.18));
  float right = exp(-sq((1.06 - uv.x + (n - 0.5) * 0.35) / 0.24)) * (0.55 + 0.7 * n);
  float left = exp(-sq((uv.x + 0.10 + (n - 0.5) * 0.2) / 0.16)) * sm(0.2, 0.9, uv.y);
  vec3 l = (vec3(1.0, 0.42, 0.12) * right + vec3(0.75, 0.15, 0.55) * left * 0.6) * u_leak;
  return vec4(1.0 - (1.0 - min(s, 1.0)) * (1.0 - min(l, 0.9)) + max(s - 1.0, 0.0), 1.0);
}`,
    note: "With a cutout on the clip (Cutout tab, Effects only is enough) it leaves the subject alone.",
  },
  {
    id: 'sh:look-lightning', name: "Lightning", kind: 'effect', category: 'Film looks',
    params: [
      {"key": "amount", "label": "Amount", "type": "float", "min": 0, "max": 2, "step": 0.01, "def": 1},
      {"key": "color", "label": "Color", "type": "color", "def": [1.0, 0.7, 0.16]},
      {"key": "right", "label": "From the right", "type": "bool", "def": 0},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
    ],
    inputs: [{"key": "matte", "label": "Cutout", "from": "matte"}],
    common: use('rnd', 'rnd2', 'sm', 'sq', 'soft', 'clouds', 'shape', 'centred', 'pix') + `
#define T (uTime + u_phase)
// where the subject is: this clip's own cutout, if it has one
float body(vec2 u) { return has_matte > 0.5 ? tex(matte, u).r : 0.0; }`,
    glsl: `float bolt(vec2 p, float y0, float seed, float w) {
  float t = floor(T * 18.0 + seed * 3.0), x = p.x * 5.0;
  float y = y0 + (soft(vec2(x + t * 7.3, seed)) - 0.5) * 0.20 + (soft(vec2(x * 3.7 + t * 3.1, seed + 5.0)) - 0.5) * 0.085 + (soft(vec2(x * 11.0, seed + t)) - 0.5) * 0.030;
  float d = abs(p.y - y); return (exp(-d * w) * 1.5 + exp(-d * w * 0.16) * 0.30) * step(0.30, rnd(t + seed * 9.0));
}
vec4 effect(vec2 uv) {
  vec2 side = vec2(u_right > 0.5 ? -1.0 : 1.0, 1.0), p = centred(uv) * side, u = uv; float who = body(uv), g = 0.0;
  const vec3 hot = vec3(1.0, 0.95, 0.75);
  // rings of bent air left behind
  for (int i = 0; i < 5; i++) {
    float a = fract(T * 1.5 + float(i) / 5.0); vec2 e = vec2(0.30 - a * 0.95, 0.02), q = (p - e) * vec2(1.5, 0.62);
    float w = (length(q) - (0.10 + a * 0.42)) / 0.020, f = exp(-w * w) * (1.0 - a) * sm(0.45, -0.1, p.x - e.x);
    u += side * normalize(q + 1e-4) * f * 0.035 * (1.0 - who); g += f * (1.0 - who) * (0.35 + 0.65 * soft(vec2(atan(q.y, q.x) * 9.0, T * 9.0 + float(i))));
  }
  vec3 c = src(u).rgb + g * mix(u_color, vec3(0.6, 0.8, 1.0), 0.25) * 0.75 * u_amount;
  // bolts, every second one behind him
  float back = sm(0.22, -0.02, p.x), front = sm(-0.75, -0.2, p.x) * 0.5 + 0.5, b = 0.0;
  for (int i = 0; i < 7; i++) { float f = float(i); b += bolt(p, -0.42 + 0.145 * f, f * 2.3 + 1.0, 150.0) * back * front * (mod(f, 2.0) < 0.5 ? 1.0 : 1.0 - who); }
  b *= 0.55 + 0.45 * soft(vec2(p.x * 4.0 + T * 14.0, 3.0)); c += (u_color * b * 1.1 + hot * sq(min(b, 1.6)) * 0.8) * u_amount;
  // sparks crawling over him and a lit outline
  float n = clouds(p * 7.0 + vec2(floor(T * 15.0) * 3.1, 0.0)), vein = pow(1.0 - abs(2.0 * n - 1.0), 26.0), ed = 0.0;
  for (int i = 0; i < 8; i++) { float a = float(i) * 0.785; ed += body(uv + vec2(cos(a), sin(a)) * vec2(0.016, 0.009)); }
  ed = abs(ed / 8.0 - who); c += (vein * who * 1.2 * step(0.35, rnd(floor(T * 15.0))) + ed * vein * 5.0 + ed * 0.55) * mix(u_color, hot, 0.4) * u_amount;
  // speed lines
  float s = 0.0;
  for (int j = 0; j < 3; j++) {
    float z = float(j); vec2 q = p * vec2(3.2, 26.0) * (1.0 + z * 0.7); q.x += T * (16.0 + z * 9.0); q.y += z * 7.0 + sin(p.x * 3.0 + T * 5.0) * 0.6;
    vec2 i = floor(q), f = fract(q) - 0.5; float h = rnd2(i + z * 31.0);
    if (h > 0.80) s += sm(0.5, 0.0, abs(f.x)) * sm(0.28, 0.0, abs(f.y + (h - 0.9) * 2.0)) * (1.6 - z * 0.35) * (h - 0.8) * 5.0;
  }
  c += s * mix(u_color, hot, 0.5) * u_amount * mix(1.0, 0.25, who) * sm(0.60, 0.1, p.x) * 0.9;
  return vec4(c, 1.0);
}`,
    note: "With a cutout on the clip (Cutout tab, Effects only is enough) sparks run over the subject and half of the bolts go behind it.",
  },
  {
    id: 'sh:look-god-rays', name: "God rays", kind: 'effect', category: 'Film looks',
    params: [
      {"key": "amount", "label": "Rays", "type": "float", "min": 0, "max": 3, "step": 0.01, "def": 1.2},
      {"key": "light", "label": "Light at", "type": "point", "def": [0.5, 0.2]},
      {"key": "threshold", "label": "Starts at brightness", "type": "float", "min": 0, "max": 4, "step": 0.01, "def": 0.55},
      {"key": "color", "label": "Color", "type": "color", "def": [1.0, 0.84, 0.6]},
      {"key": "phase", "label": "Pattern start", "type": "float", "min": 0, "max": 100, "step": 0.01, "unit": "s", "def": 0},
    ],
    common: use('rnd', 'rnd2', 'sm', 'sq', 'soft', 'clouds', 'shape', 'centred', 'pix', 'toUV') + `
#define T (uTime + u_phase)`,
    glsl: `vec4 effect(vec2 uv) {
  vec2 p = centred(uv), l = (u_light - 0.5) * shape(), d = (l - p) / 46.0; float jit = rnd2(pix(uv) + T); vec3 g = vec3(0); float w = 1.0;
  for (int i = 0; i < 46; i++) { vec3 q = src(toUV(p + d * (float(i) + jit))).rgb; g += min(max(q - u_threshold, 0.0), vec3(2.2, 1.7, 1.1)) * w; w *= 0.985; }
  vec2 v = p - l; float a = atan(v.y, v.x), r = length(v);
  float beams = 0.35 + 1.5 * sq(soft(vec2(a * 7.0 + T * 1.6, T * 0.7)) * 0.6 + soft(vec2(a * 23.0 - T * 2.2, 4.0)) * 0.5);
  vec3 c = src(uv).rgb * (1.0 - 0.2 * min(u_amount, 1.0));
  c += g / 46.0 * u_amount * 3.1 * beams * u_color * (0.55 + 0.45 * sm(0.0, 0.4, r));
  return vec4(clamp(c, 0.0, 20.0), src(uv).a);
}`,
    note: "Light streams away from the bright parts. Put \"Light at\" on the lamp, window or sun.",
  },
  {
    id: 'sh:look-tv-on-off', name: "TV on and off", kind: 'effect', category: 'Film looks',
    params: [
      {"key": "when", "label": "Switches", "type": "choice", "options": ["On at the start", "Off at the end", "Both"], "def": 2},
      {"key": "seconds", "label": "Takes", "type": "float", "min": 0.1, "max": 3, "step": 0.05, "unit": "s", "def": 0.5},
      {"key": "glow", "label": "Bright line", "type": "float", "min": 0, "max": 2, "step": 0.01, "def": 1},
    ],
    common: use('sm', 'shape', 'centred') + `
`,
    glsl: `// How far the picture is open: 0 = dark, a line first, then the whole height.
float opened() {
  float total = uProgress > 0.001 ? uTime / uProgress : 1e3, on = u_when == 1.0 ? 1.0 : clamp(uTime / max(u_seconds, 0.01), 0.0, 1.0), off = u_when == 0.0 ? 1.0 : clamp((total - uTime) / max(u_seconds, 0.01), 0.0, 1.0);
  return min(on, off);
}
vec4 effect(vec2 uv) {
  vec4 full = src(uv); float k = opened(); if (k >= 1.0) return full;
  float width = sm(0.0, 0.4, k), open = mix(0.004, 1.0, pow(sm(0.35, 1.0, k), 2.0)), line = (1.0 - sm(0.4, 0.85, k)) * step(0.001, k) * u_glow;
  vec2 p = centred(uv); float y = p.y / open;
  vec3 c = abs(y) < 0.5 * shape().y ? src(vec2(0.5 + p.x / max(width, 0.02), 0.5 + y / shape().y)).rgb * step(abs(p.x), 0.5 * width) : vec3(0);
  c *= 1.0 + line * 1.5;
  c += exp(-abs(p.y) * 260.0) * sm(width * 0.52, width * 0.3, abs(p.x)) * line * vec3(0.85, 0.95, 1.0) * 2.2;
  return vec4(c, 1.0);
}`,
  },
];
