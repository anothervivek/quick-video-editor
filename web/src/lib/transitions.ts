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
  /** Blur both pictures before the shader runs: sigma (fraction of the picture height) at progress p. */
  blur?: (p: number) => number;
  /** Progress the library thumbnail shows (default 0.35). */
  thumbP?: number;
}

// Helpers shared by the transitions (prepended to each).
const T = `
float easeIO(float x) { return x * x * (3.0 - 2.0 * x); }
float bell(float p) { return sin(3.14159265 * clamp(p, 0.0, 1.0)); }
float trHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float jit() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5; }
vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }
// A flat color over the area the two clips cover (premultiplied), so dips leave the rest of the frame alone.
vec4 solid(vec3 c, vec2 uv) { float a = max(from(uv).a, to(uv).a); return vec4(c * a, a); }
// A push: the pair slides by p (0..1) along dir, with motion blur while it moves fast.
vec4 pushAt(vec2 uv, vec2 dir, float p, float speed) {
  vec4 s = vec4(0.0);
  for (int i = 0; i < 12; i++) {
    float o = ((float(i) + 0.5 + jit()) / 12.0 - 0.5) * speed * 0.03;
    vec2 q = uv + dir * (p + o);
    vec2 b = q - dir;
    bool inA = q.x >= 0.0 && q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0;
    s += inA ? from(q) : to(clamp(b, 0.0, 1.0));
  }
  return s / 12.0;
}
`;
const t = (glsl: string) => T + glsl;

export const TRANSITIONS: TransitionDef[] = [
  { id: 'dissolve', name: 'Dissolve', category: 'Basic', glsl: t(`vec4 transition(vec2 uv) { return mix(from(uv), to(uv), easeIO(uProgress)); }`) },
  {
    id: 'fade-black', thumbP: 0.22, name: 'Fade through black', category: 'Basic',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; vec4 k = solid(vec3(0.0), uv);
      // Hold black for a beat in the middle.
      return p < 0.5 ? mix(from(uv), k, smoothstep(0.0, 0.42, p)) : mix(k, to(uv), smoothstep(0.58, 1.0, p)); }`),
  },
  {
    id: 'fade-white', thumbP: 0.22, name: 'Fade through white', category: 'Light',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; vec4 k = solid(vec3(1.0), uv);
      return p < 0.5 ? mix(from(uv), k, smoothstep(0.0, 0.45, p)) : mix(k, to(uv), smoothstep(0.55, 1.0, p)); }`),
  },
  {
    id: 'flash', thumbP: 0.3, name: 'Flash', category: 'Light',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; vec4 c = p < 0.5 ? from(uv) : to(uv);
      // Burn out to white, then come back down from overexposed.
      float f = pow(bell(p), 3.0);
      vec4 w = solid(vec3(1.0), uv);
      vec3 hot = w.rgb - (w.rgb - c.rgb) * (1.0 - f);
      return vec4(min(mix(c.rgb, hot, 0.92), vec3(w.a)), max(c.a, w.a * f)); }`),
  },
  {
    id: 'blur', thumbP: 0.3, name: 'Blur', category: 'Basic',
    // Both pictures blurred by the renderer (peak 3% of the height at the cut).
    blur: (p) => 0.03 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, p))), 1.5),
    glsl: t(`vec4 transition(vec2 uv) { return mix(from(uv), to(uv), smoothstep(0.3, 0.7, uProgress)); }`),
  },
  {
    id: 'push-left', name: 'Push left', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; return pushAt(uv, vec2(1.0, 0.0), easeIO(p), 6.0 * p * (1.0 - p)); }`),
  },
  {
    id: 'push-right', name: 'Push right', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; return pushAt(uv, vec2(-1.0, 0.0), easeIO(p), 6.0 * p * (1.0 - p)); }`),
  },
  {
    id: 'push-up', name: 'Push up', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; return pushAt(uv, vec2(0.0, 1.0), easeIO(p), 6.0 * p * (1.0 - p)); }`),
  },
  {
    id: 'slide-over', name: 'Slide over', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = easeIO(uProgress);
      // The new clip slides in over the old one, which dims and drifts back a little; a soft shadow on its edge.
      vec2 b = uv - vec2(1.0 - p, 0.0);
      vec4 a = from(0.5 + (uv - 0.5) / (1.0 + 0.05 * p)) * (1.0 - 0.35 * p);
      float sh = smoothstep(0.06, 0.0, -b.x) * step(b.x, 0.0) * 0.5 * (1.0 - p);
      a.rgb *= 1.0 - sh;
      return b.x >= 0.0 ? over(to(b), a) : a; }`),
  },
  {
    id: 'wipe-left', name: 'Wipe left', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float e = 0.03; float p = easeIO(uProgress); float m = smoothstep(p * (1.0 + e) - e, p * (1.0 + e), 1.0 - uv.x); return mix(to(uv), from(uv), m); }`),
  },
  {
    id: 'wipe-right', name: 'Wipe right', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float e = 0.03; float p = easeIO(uProgress); float m = smoothstep(p * (1.0 + e) - e, p * (1.0 + e), uv.x); return mix(to(uv), from(uv), m); }`),
  },
  {
    id: 'wipe-down', name: 'Wipe down', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float e = 0.03; float p = easeIO(uProgress); float m = smoothstep(p * (1.0 + e) - e, p * (1.0 + e), uv.y); return mix(to(uv), from(uv), m); }`),
  },
  {
    id: 'diagonal', name: 'Diagonal wipe', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float d = (uv.x + uv.y) / 2.0; float e = 0.05; float p = easeIO(uProgress); float m = smoothstep(p * (1.0 + e) - e, p * (1.0 + e), d); return mix(to(uv), from(uv), m); }`),
  },
  {
    id: 'circle', name: 'Circle open', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) { vec2 a = vec2(uRes.x / uRes.y, 1.0); vec2 d = (uv - 0.5) * a; float R = length(a) * 0.5 + 0.02;
      float r = easeIO(uProgress) * R; float e = 0.006 + 0.01 * uProgress;
      return mix(to(uv), from(uv), smoothstep(r - e, r + e, length(d))); }`),
  },
  {
    id: 'circle-close', thumbP: 0.2, name: 'Circle close', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) { vec2 a = vec2(uRes.x / uRes.y, 1.0); vec2 d = (uv - 0.5) * a; float p = uProgress; float R = length(a) * 0.5 + 0.02;
      float r = p < 0.5 ? (1.0 - easeIO(p * 2.0)) * R : easeIO(p * 2.0 - 1.0) * R; vec4 c = p < 0.5 ? from(uv) : to(uv); float e = 0.008;
      return mix(c, solid(vec3(0.0), uv), smoothstep(r - e, r + e, length(d))); }`),
  },
  {
    id: 'blinds', name: 'Blinds', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) {
      // Ten slats open from their middles, one after another left to right.
      float n = 10.0; float x = uv.x * n; float i = floor(x);
      float p = clamp(uProgress * 1.6 - i / n * 0.6, 0.0, 1.0);
      float d = abs(fract(x) - 0.5); float aa = n / uRes.x * 1.5; float w = easeIO(p) * (0.5 + 2.0 * aa);
      float m = 1.0 - smoothstep(w - aa, w + aa, d);
      if (p >= 1.0) m = 1.0;
      return mix(from(uv), to(uv), m); }`),
  },
  {
    id: 'pixel', thumbP: 0.3, name: 'Pixelate', category: 'Glitch',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress;
      // Square blocks up to 8% of the height at the cut, grid centred.
      float s = max(1.0, pow(bell(p), 2.0) * 0.08 * uRes.y); vec2 b = s / uRes;
      vec2 q = s > 1.5 ? (floor((uv - 0.5) / b) + 0.5) * b + 0.5 : uv;
      return mix(from(q), to(q), smoothstep(0.42, 0.58, p)); }`),
  },
  {
    id: 'glitch', thumbP: 0.4, name: 'Glitch', category: 'Glitch',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p); float fr = floor(p * 24.0);
      float rows = mix(10.0, 34.0, trHash(vec2(fr, 2.0)));
      float band = floor(uv.y * rows);
      float on = step(0.55 - 0.4 * k, trHash(vec2(band, fr)));
      vec2 o = vec2((trHash(vec2(band, fr + 7.0)) - 0.5) * 0.25 * k * on, 0.0);
      bool useB = p + (trHash(vec2(band, fr + 1.0)) - 0.5) * 0.3 * k > 0.5;
      vec2 q = vec2(fract(uv.x + o.x), uv.y); float ca = 0.015 * k;
      vec4 c = useB ? to(q) : from(q);
      vec4 r = useB ? to(q + vec2(ca, 0.0)) : from(q + vec2(ca, 0.0));
      vec4 bb = useB ? to(q - vec2(ca, 0.0)) : from(q - vec2(ca, 0.0));
      return vec4(r.r, c.g, bb.b, max(c.a, max(r.a, bb.a))); }`),
  },
  {
    id: 'zoom-in', thumbP: 0.3, name: 'Zoom in', category: 'Zoom',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float e = easeIO(p); float k = bell(p);
      // Punch into the old shot, land on the new one; zoom blur while it moves.
      float za = 1.0 + e * 1.5, zb = 1.0 + (1.0 - e) * 0.6;
      vec4 a = vec4(0.0), b = vec4(0.0);
      for (int i = 0; i < 16; i++) { float s = 1.0 + ((float(i) + 0.5 + jit()) / 16.0 - 0.5) * 0.12 * k;
        a += from(0.5 + (uv - 0.5) / (za * s)); b += to(0.5 + (uv - 0.5) / (zb * s)); }
      return mix(a, b, smoothstep(0.38, 0.62, p)) / 16.0; }`),
  },
  {
    id: 'zoom-out', thumbP: 0.3, name: 'Zoom out', category: 'Zoom',
    glsl: t(`vec2 mirrorUV(vec2 q) { return 1.0 - abs(1.0 - mod(q, 2.0)); }
      vec4 transition(vec2 uv) { float p = uProgress; float e = easeIO(p); float k = bell(p);
      // Pull back from the old shot (mirrored around its edges so nothing stretches), land on the new one settling from large.
      float za = 1.0 + e * 1.2, zb = 1.0 + (1.0 - e) * 0.8;
      vec4 a = vec4(0.0), b = vec4(0.0);
      for (int i = 0; i < 16; i++) { float s = 1.0 + ((float(i) + 0.5 + jit()) / 16.0 - 0.5) * 0.12 * k;
        a += from(mirrorUV(0.5 + (uv - 0.5) * za * s)); b += to(0.5 + (uv - 0.5) / (zb * s)); }
      return mix(a, b, smoothstep(0.38, 0.62, p)) / 16.0; }`),
  },
  {
    id: 'spin', thumbP: 0.28, name: 'Spin', category: 'Zoom',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float e = easeIO(p); float k = bell(p);
      vec2 A = vec2(uRes.x / uRes.y, 1.0);
      float ang = (e - 0.5) * 2.2 * k;
      vec4 s = vec4(0.0);
      for (int i = 0; i < 16; i++) {
        float an = ang + ((float(i) + 0.5 + jit()) / 16.0 - 0.5) * 0.28 * k;
        // Zoom in just enough that the rotated picture always covers the frame.
        float cover = abs(cos(an)) + abs(sin(an)) * max(A.x, 1.0 / A.x);
        vec2 d = (uv - 0.5) * A; d = mat2(cos(an), -sin(an), sin(an), cos(an)) * d / cover;
        vec2 q = d / A + 0.5;
        s += mix(from(q), to(q), smoothstep(0.4, 0.6, p));
      }
      return s / 16.0; }`),
  },
  {
    id: 'whip', thumbP: 0.38, name: 'Whip pan', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = pow(bell(p), 1.5); vec4 s = vec4(0.0);
      float shift = (easeIO(p) - (p < 0.5 ? 0.0 : 1.0));
      for (int i = 0; i < 24; i++) { vec2 q = uv + vec2(shift + ((float(i) + 0.5 + jit()) / 24.0 - 0.5) * 0.45 * k, 0.0);
        s += p < 0.5 ? from(fract(q)) : to(fract(q)); }
      return s / 24.0; }`),
  },
  // ---- More (round 4)
  {
    id: 'push-down', name: 'Push down', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; return pushAt(uv, vec2(0.0, -1.0), easeIO(p), 6.0 * p * (1.0 - p)); }`),
  },
  {
    id: 'whip-up', thumbP: 0.38, name: 'Whip up', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = pow(bell(p), 1.5); vec4 s = vec4(0.0);
      float shift = (easeIO(p) - (p < 0.5 ? 0.0 : 1.0));
      for (int i = 0; i < 24; i++) { vec2 q = uv + vec2(0.0, shift + ((float(i) + 0.5 + jit()) / 24.0 - 0.5) * 0.45 * k);
        s += p < 0.5 ? from(fract(q)) : to(fract(q)); }
      return s / 24.0; }`),
  },
  {
    id: 'split', name: 'Split open', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = easeIO(uProgress);
      // The old shot splits down the middle and both halves slide out to the sides.
      float o = p * 0.5; vec2 q = uv.x < 0.5 ? uv + vec2(o, 0.0) : uv - vec2(o, 0.0);
      bool gone = uv.x < 0.5 ? q.x > 0.5 : q.x < 0.5;
      vec4 b = to(0.5 + (uv - 0.5) / (1.08 - 0.08 * p));
      return gone ? b : over(from(q), b); }`),
  },
  {
    id: 'stretch', thumbP: 0.4, name: 'Stretch', category: 'Slide',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p);
      // Smear sideways: the picture stretches out of frame and the new one snaps back in.
      float sx = 1.0 + 6.0 * k * k; float c = p < 0.5 ? mix(0.5, 1.0, easeIO(p * 2.0)) : mix(0.0, 0.5, easeIO(p * 2.0 - 1.0));
      vec2 q = vec2(c + (uv.x - c) / sx, uv.y);
      return p < 0.5 ? from(q) : to(q); }`),
  },
  {
    id: 'wipe-up', name: 'Wipe up', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float e = 0.03; float p = easeIO(uProgress); float m = smoothstep(p * (1.0 + e) - e, p * (1.0 + e), 1.0 - uv.y); return mix(to(uv), from(uv), m); }`),
  },
  {
    id: 'clock', name: 'Clock wipe', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
      float a = fract(atan(d.x, -d.y) / 6.2831853 + 1.0); float p = easeIO(uProgress); float e = 0.004;
      return mix(from(uv), to(uv), 1.0 - smoothstep(p - e, p + e, a)); }`),
  },
  {
    id: 'band', name: 'Soft band', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float d = (uv.x * 0.8 + uv.y * 0.2);
      // A wide soft edge sweeps across with a little light on it.
      float m = smoothstep(p * 1.6 - 0.3, p * 1.6 - 0.05, d);
      vec4 c = mix(to(uv), from(uv), m); float g = (1.0 - abs(m - 0.5) * 2.0) * 0.25 * bell(p);
      return vec4(min(c.rgb + g * c.a, vec3(c.a)), c.a); }`),
  },
  {
    id: 'shutter', thumbP: 0.25, name: 'Shutter', category: 'Wipe',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress;
      // Bars close from top and bottom, then open on the new shot.
      float h = p < 0.5 ? easeIO(p * 2.0) : 1.0 - easeIO(p * 2.0 - 1.0); float d = abs(uv.y - 0.5) * 2.0; float e = 0.01;
      vec4 c = p < 0.5 ? from(uv) : to(uv);
      return mix(c, solid(vec3(0.0), uv), smoothstep(1.0 - h - e, 1.0 - h + e, d)); }`),
  },
  {
    id: 'diamond', name: 'Diamond', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) { vec2 d = abs(uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); float r = (d.x + d.y);
      float R = easeIO(uProgress) * (uRes.x / uRes.y * 0.5 + 0.52); float e = 0.008;
      return mix(to(uv), from(uv), smoothstep(R - e, R + e, r)); }`),
  },
  {
    id: 'squares', name: 'Squares', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) { vec2 n = vec2(floor(12.0 * uRes.x / uRes.y), 12.0); vec2 cell = floor(uv * n);
      // Tiles flip over in a random order, each one growing from its middle.
      float start = trHash(cell) * 0.6; float q = clamp((uProgress - start) / 0.4, 0.0, 1.0);
      vec2 f = abs(fract(uv * n) - 0.5) * 2.0; float s = easeIO(q) * 1.02;
      return max(f.x, f.y) < s ? to(uv) : from(uv); }`),
  },
  {
    id: 'ripple', thumbP: 0.4, name: 'Ripple', category: 'Shape',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p);
      vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0); float r = length(d);
      vec2 q = uv + normalize(d + 1e-5) * sin(r * 40.0 - p * 18.0) * 0.02 * k / vec2(uRes.x / uRes.y, 1.0);
      return mix(from(q), to(q), smoothstep(0.35, 0.65, p)); }`),
  },
  {
    id: 'luma', name: 'Luma fade', category: 'Basic',
    glsl: t(`vec4 transition(vec2 uv) { vec4 a = from(uv), b = to(uv);
      // Bright parts of the old shot go first, the shadows last.
      float l = dot(a.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(a.a, 1e-4); float p = uProgress * 1.3;
      return mix(a, b, smoothstep(1.0 - p, 1.3 - p, l)); }`),
  },
  {
    id: 'film-burn', thumbP: 0.45, name: 'Film burn', category: 'Light',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p);
      // A warm burn blooms from one side and washes over the cut.
      vec2 c = vec2(1.1 - 1.2 * p, 0.6); float d = length((uv - c) * vec2(uRes.x / uRes.y, 1.0));
      float n = 0.08 * sin(uv.y * 23.0 + p * 9.0) * sin(uv.x * 17.0 - p * 5.0) + 0.05 * sin(uv.y * 61.0 - p * 13.0);
      float burn = clamp((1.2 * k - d + n) * 2.0, 0.0, 1.0);
      vec4 base = mix(from(uv), to(uv), smoothstep(0.4, 0.6, p));
      vec3 fire = mix(vec3(0.9, 0.25, 0.05), vec3(1.0, 0.85, 0.5), burn);
      vec3 o = 1.0 - (1.0 - base.rgb) * (1.0 - fire * burn * base.a);
      return vec4(o, base.a); }`),
  },
  {
    id: 'glare', thumbP: 0.5, name: 'Glare', category: 'Light',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress;
      // A bright diagonal bar sweeps across and hides the cut.
      float x = uv.x + (uv.y - 0.5) * 0.4; float c = -0.3 + 1.6 * easeIO(p);
      float g = 0.9 * exp(-pow((x - c) * 10.0, 2.0)) + 0.5 * exp(-pow((x - c + 0.15) * 22.0, 2.0));
      vec4 base = mix(from(uv), to(uv), smoothstep(0.45, 0.55, p));
      return vec4(min(base.rgb + g * base.a, vec3(base.a)), base.a); }`),
  },
  {
    id: 'cross-zoom', thumbP: 0.45, name: 'Cross zoom', category: 'Zoom',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p); vec4 s = vec4(0.0);
      // Radial zoom blur that peaks at the cut.
      for (int i = 0; i < 20; i++) { float f = ((float(i) + jit() + 0.5) / 20.0) * 0.4 * k;
        vec2 q = 0.5 + (uv - 0.5) * (1.0 - f);
        s += mix(from(q), to(q), smoothstep(0.4, 0.6, p)); }
      return s / 20.0; }`),
  },
  {
    id: 'swirl', thumbP: 0.4, name: 'Swirl', category: 'Zoom',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p);
      vec2 A = vec2(uRes.x / uRes.y, 1.0); vec2 d = (uv - 0.5) * A; float r = length(d);
      float a = k * 4.0 * max(0.0, 1.0 - r / 0.75); float c = cos(a), sn = sin(a);
      vec2 q = mat2(c, -sn, sn, c) * d / A + 0.5;
      return mix(from(q), to(q), smoothstep(0.4, 0.6, p)); }`),
  },
  {
    id: 'rgb-split', thumbP: 0.42, name: 'RGB split', category: 'Glitch',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = bell(p); float o = 0.04 * k * k;
      float m = smoothstep(0.45, 0.55, p);
      vec4 r = mix(from(uv + vec2(o, 0.0)), to(uv + vec2(o, 0.0)), m);
      vec4 g = mix(from(uv), to(uv), m);
      vec4 b = mix(from(uv - vec2(o, 0.0)), to(uv - vec2(o, 0.0)), m);
      return vec4(r.r, g.g, b.b, max(g.a, max(r.a, b.a))); }`),
  },
  {
    id: 'static', thumbP: 0.5, name: 'TV static', category: 'Glitch',
    glsl: t(`vec4 transition(vec2 uv) { float p = uProgress; float k = pow(bell(p), 2.0);
      float n = trHash(floor(uv * uRes / 2.0) + floor(p * 60.0) * 17.0);
      vec4 base = p < 0.5 ? from(uv) : to(uv);
      vec4 st = solid(vec3(n), uv);
      return mix(base, st, smoothstep(0.2, 0.8, k)); }`),
  },
];

export const transitionById = (id: string) => TRANSITIONS.find((t) => t.id === id);
export const TRANSITION_CATEGORIES = [...new Set(TRANSITIONS.map((t) => t.category))];
export const DEFAULT_TRANSITION_DUR = 0.5;
