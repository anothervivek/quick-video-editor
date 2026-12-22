// Transitions between two adjacent clips on the same track. A transition is a
// GLSL function `vec4 transition(vec2 uv)` that mixes `from(uv)` (the outgoing
// clip, already placed on the canvas) and `to(uv)` (the incoming one) as
// uProgress goes 0 -> 1. Also available: uRes (px), uP[0..7] (params).
// The clip.transition window is centred on the cut: half before, half after.

import type { EffectParam } from './effects';

export interface TransitionDef {
  id: string;
  name: string;
  category: 'Basic' | 'Slide' | 'Wipe' | 'Zoom' | 'Light' | 'Glitch' | 'Shape';
  params?: EffectParam[];
  glsl: string;
}

export const TRANSITIONS: TransitionDef[] = [
  { id: 'dissolve', name: 'Dissolve', category: 'Basic', glsl: `vec4 transition(vec2 uv) { return mix(from(uv), to(uv), uProgress); }` },
  {
    id: 'fade-black', name: 'Fade through black', category: 'Basic',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; vec4 k = vec4(0.0, 0.0, 0.0, 1.0);
      return p < 0.5 ? mix(from(uv), k, p * 2.0) : mix(k, to(uv), p * 2.0 - 1.0); }`,
  },
  {
    id: 'fade-white', name: 'Fade through white', category: 'Light',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; vec4 k = vec4(1.0);
      return p < 0.5 ? mix(from(uv), k, p * 2.0) : mix(k, to(uv), p * 2.0 - 1.0); }`,
  },
  {
    id: 'flash', name: 'Flash', category: 'Light',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; vec4 c = p < 0.5 ? from(uv) : to(uv);
      float f = 1.0 - abs(p - 0.5) * 2.0; return mix(c, vec4(1.0), pow(f, 2.0)); }`,
  },
  {
    id: 'blur', name: 'Blur', category: 'Basic',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float r = (1.0 - abs(p - 0.5) * 2.0) * 40.0;
      vec4 a = vec4(0.0), b = vec4(0.0);
      for (int i = 0; i < 20; i++) { float an = float(i) * 2.39996; vec2 o = vec2(cos(an), sin(an)) * sqrt(float(i) / 20.0) * r / uRes;
        a += from(uv + o); b += to(uv + o); }
      return mix(a, b, smoothstep(0.3, 0.7, p)) / 20.0; }`,
  },
  {
    id: 'push-left', name: 'Push left', category: 'Slide',
    glsl: `vec4 transition(vec2 uv) { float p = smoothstep(0.0, 1.0, uProgress); vec2 a = uv + vec2(p, 0.0), b = uv - vec2(1.0 - p, 0.0);
      return a.x < 1.0 ? from(a) : to(b); }`,
  },
  {
    id: 'push-right', name: 'Push right', category: 'Slide',
    glsl: `vec4 transition(vec2 uv) { float p = smoothstep(0.0, 1.0, uProgress); vec2 a = uv - vec2(p, 0.0), b = uv + vec2(1.0 - p, 0.0);
      return a.x > 0.0 ? from(a) : to(b); }`,
  },
  {
    id: 'push-up', name: 'Push up', category: 'Slide',
    glsl: `vec4 transition(vec2 uv) { float p = smoothstep(0.0, 1.0, uProgress); vec2 a = uv + vec2(0.0, p), b = uv - vec2(0.0, 1.0 - p);
      return a.y < 1.0 ? from(a) : to(b); }`,
  },
  {
    id: 'slide-over', name: 'Slide over', category: 'Slide',
    glsl: `vec4 transition(vec2 uv) { float p = smoothstep(0.0, 1.0, uProgress); vec2 b = uv - vec2(1.0 - p, 0.0);
      return b.x >= 0.0 ? mix(from(uv), to(b), to(b).a) : from(uv) * (1.0 - 0.4 * p); }`,
  },
  {
    id: 'wipe-left', name: 'Wipe left', category: 'Wipe',
    glsl: `vec4 transition(vec2 uv) { float e = 0.04; float m = smoothstep(uProgress * (1.0 + e) - e, uProgress * (1.0 + e), 1.0 - uv.x); return mix(from(uv), to(uv), m); }`,
  },
  {
    id: 'wipe-right', name: 'Wipe right', category: 'Wipe',
    glsl: `vec4 transition(vec2 uv) { float e = 0.04; float m = smoothstep(uProgress * (1.0 + e) - e, uProgress * (1.0 + e), uv.x); return mix(from(uv), to(uv), m); }`,
  },
  {
    id: 'wipe-down', name: 'Wipe down', category: 'Wipe',
    glsl: `vec4 transition(vec2 uv) { float e = 0.04; float m = smoothstep(uProgress * (1.0 + e) - e, uProgress * (1.0 + e), uv.y); return mix(from(uv), to(uv), m); }`,
  },
  {
    id: 'diagonal', name: 'Diagonal wipe', category: 'Wipe',
    glsl: `vec4 transition(vec2 uv) { float d = (uv.x + uv.y) / 2.0; float e = 0.05; float m = smoothstep(uProgress * (1.0 + e) - e, uProgress * (1.0 + e), d); return mix(from(uv), to(uv), m); }`,
  },
  {
    id: 'circle', name: 'Circle open', category: 'Shape',
    glsl: `vec4 transition(vec2 uv) { vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); float r = uProgress * length(vec2(uRes.x / uRes.y, 1.0)) * 0.55;
      return mix(to(uv), from(uv), smoothstep(r - 0.01, r + 0.01, length(d))); }`,
  },
  {
    id: 'circle-close', name: 'Circle close', category: 'Shape',
    glsl: `vec4 transition(vec2 uv) { vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); float p = uProgress; float R = length(vec2(uRes.x / uRes.y, 1.0)) * 0.55;
      float r = p < 0.5 ? (1.0 - p * 2.0) * R : (p * 2.0 - 1.0) * R; vec4 c = p < 0.5 ? from(uv) : to(uv);
      return mix(c, vec4(0.0, 0.0, 0.0, 1.0), smoothstep(r - 0.01, r + 0.01, length(d))); }`,
  },
  {
    id: 'blinds', name: 'Blinds', category: 'Shape',
    glsl: `vec4 transition(vec2 uv) { float m = step(fract(uv.x * 10.0), uProgress); return mix(from(uv), to(uv), m); }`,
  },
  {
    id: 'pixel', name: 'Pixelate', category: 'Glitch',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float s = max(1.0, (1.0 - abs(p - 0.5) * 2.0) * 60.0); vec2 b = s / uRes; vec2 q = (floor(uv / b) + 0.5) * b;
      return mix(from(q), to(q), smoothstep(0.4, 0.6, p)); }`,
  },
  {
    id: 'glitch', name: 'Glitch', category: 'Glitch',
    glsl: `float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      vec4 transition(vec2 uv) { float p = uProgress; float k = 1.0 - abs(p - 0.5) * 2.0; float band = floor(uv.y * 20.0);
      vec2 o = vec2((h(vec2(band, floor(p * 20.0))) - 0.5) * 0.2 * k, 0.0);
      vec4 a = p < 0.5 ? from(uv + o) : to(uv + o);
      a.r = (p < 0.5 ? from(uv + o + vec2(0.02 * k, 0.0)) : to(uv + o + vec2(0.02 * k, 0.0))).r; return a; }`,
  },
  {
    id: 'zoom-in', name: 'Zoom in', category: 'Zoom',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float e = smoothstep(0.0, 1.0, p);
      vec4 a = from(0.5 + (uv - 0.5) / (1.0 + e * 1.5)); vec4 b = to(0.5 + (uv - 0.5) * (1.0 + (1.0 - e) * 0.6)); return mix(a, b, smoothstep(0.35, 0.65, p)); }`,
  },
  {
    id: 'zoom-out', name: 'Zoom out', category: 'Zoom',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float e = smoothstep(0.0, 1.0, p);
      vec4 a = from(0.5 + (uv - 0.5) * (1.0 + e)); vec4 b = to(0.5 + (uv - 0.5) / (1.0 + (1.0 - e) * 0.8)); return mix(a, b, smoothstep(0.35, 0.65, p)); }`,
  },
  {
    id: 'spin', name: 'Spin', category: 'Zoom',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float a = (p - 0.5) * 3.14159 * 1.2 * (1.0 - abs(p - 0.5) * 2.0);
      vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d; vec2 q = d / vec2(uRes.x / uRes.y, 1.0) + 0.5;
      float z = 1.0 + (1.0 - abs(p - 0.5) * 2.0) * 0.5; q = 0.5 + (q - 0.5) / z;
      return mix(from(q), to(q), smoothstep(0.4, 0.6, p)); }`,
  },
  {
    id: 'whip', name: 'Whip pan', category: 'Slide',
    glsl: `vec4 transition(vec2 uv) { float p = uProgress; float k = 1.0 - abs(p - 0.5) * 2.0; vec4 s = vec4(0.0);
      for (int i = 0; i < 16; i++) { vec2 q = uv + vec2((float(i) / 15.0 - 0.5) * 0.25 * k + (p - 0.5) * 0.6 * k, 0.0);
        s += p < 0.5 ? from(fract(q)) : to(fract(q)); }
      return s / 16.0; }`,
  },
];

export const transitionById = (id: string) => TRANSITIONS.find((t) => t.id === id);
export const TRANSITION_CATEGORIES = [...new Set(TRANSITIONS.map((t) => t.category))];
export const DEFAULT_TRANSITION_DUR = 0.5;
