// WebGL2 compositor. Used by the preview AND the export, so they match.
//
//   background (color / blurred clip / image)
//   for each item, bottom to top:
//     layer:      source -> [crop, chroma key, matte, sharpen, clip LUT, look LUT, mask, wipe]
//                 -> layer texture (premultiplied) -> clip effects -> blend onto the composite
//     transition: both layers -> transition shader -> blend onto the composite
//     effect:     effect shader over the composite (effect / adjustment clips)
//     filter:     LUT over the composite (filter layers)
//   -> vignette + grain -> screen (or a read-back buffer for export)

import { Lut3D } from './lut';
import type { BlendMode, Box, Chroma, Crop, Mask } from './project';
import { VIGNETTE_GLSL } from '../../../shared/vignette.js';
import { EFFECTS, GLSL_HELPERS } from './effects';
import { TRANSITIONS } from './transitions';

// ---------------------------------------------------------------- shaders

const PLACE_VERT = `#version 300 es
uniform mat3 uM; // unit quad (u right, v down) -> clip space
uniform mat3 uMC; // the same quad -> clip space of the canvas (differs from uM when drawing a clip's own local texture)
uniform float uCanvasW; // device px
out vec2 vUv;
out float vSplitX; // canvas x (device px) of this point, for the before/after split
void main() {
  int i = gl_VertexID;
  vec2 p = vec2((i == 1 || i == 2 || i == 4) ? 1.0 : 0.0, (i == 2 || i == 4 || i == 5) ? 1.0 : 0.0);
  vUv = p;
  vSplitX = ((uMC * vec3(p, 1.0)).x * 0.5 + 0.5) * uCanvasW;
  gl_Position = vec4((uM * vec3(p, 1.0)).xy, 0.0, 1.0);
}`;


const PLACE_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
in float vSplitX;
out vec4 outColor;
uniform sampler2D uTex;
uniform sampler2D uMatte;
uniform sampler3D uLut;
uniform sampler3D uClipLut;
uniform float uLutSize;
uniform float uClipLutSize;
uniform bool uUseMatte;
uniform bool uUseClipLut;
uniform vec2 uTexel;
uniform float uSharpen;
uniform bool uGrade;
uniform vec2 uFlip;
uniform vec4 uCrop; // l t r b
uniform float uSplit; // grade only right of this x (device px)
uniform bool uChroma;
uniform vec3 uKey;
uniform vec2 uKeyAmt; // threshold, softness
uniform int uMaskShape; // 0 none 1 linear 2 mirror 3 circle 4 rect 5 heart 6 star
uniform vec2 uMaskC;
uniform vec2 uMaskHalf; // px
uniform float uMaskRot;
uniform float uMaskFeather; // px
uniform float uMaskRound; // 0..1
uniform bool uMaskInvert;
uniform vec2 uBoxPx;
uniform float uWipe; // -1 = off
uniform bool uPremulIn; // the source is already premultiplied (a clip's own texture after its effects)
const vec3 LW = vec3(0.2126, 0.7152, 0.0722);

vec2 cbcr(vec3 c) { return vec2(-0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b, 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b); }
float sdRoundBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) return sqrt(dot(p - vec2(0.25, 0.75), p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  vec2 a = p - vec2(0.0, 1.0); vec2 b = p - 0.5 * max(p.x + p.y, 0.0);
  return sqrt(min(dot(a, a), dot(b, b))) * sign(p.x - p.y);
}
float sdStar(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0, 1);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
float maskAlpha(vec2 q) {
  if (uMaskShape == 0) return 1.0;
  vec2 p = (q - uMaskC) * uBoxPx;
  float a = radians(uMaskRot);
  p = mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
  float s = min(uMaskHalf.x, uMaskHalf.y);
  float d;
  if (uMaskShape == 1) d = -p.y;
  else if (uMaskShape == 2) d = abs(p.y) - uMaskHalf.y;
  else if (uMaskShape == 3) d = (length(p / uMaskHalf) - 1.0) * s;
  else if (uMaskShape == 4) d = sdRoundBox(p, uMaskHalf, uMaskRound * s);
  else if (uMaskShape == 5) d = sdHeart(vec2(p.x, -p.y) / (s * 1.1) + vec2(0.0, 0.55)) * s * 1.1;
  else d = sdStar(vec2(p.x, -p.y) / s, 1.0, 0.45) * s;
  float f = max(uMaskFeather, 0.75);
  float m = 1.0 - smoothstep(-f, f, d);
  return uMaskInvert ? 1.0 - m : m;
}
// The person mask is small (the model sees 256 px): scale it up guided by the
// full-size picture (joint bilateral), so its edge follows the person's outline.
float refinedMatte(vec2 uv, vec3 c0) {
  vec2 mt = 1.0 / vec2(textureSize(uMatte, 0));
  float sum = 0.0, wsum = 0.0;
  for (int j = -2; j <= 2; j++)
    for (int i = -2; i <= 2; i++) {
      vec2 o = vec2(float(i), float(j)) * mt;
      vec3 d = texture(uTex, uv + o).rgb - c0;
      float w = exp(-dot(d, d) * 90.0 - float(i * i + j * j) * 0.15);
      sum += texture(uMatte, uv + o).r * w;
      wsum += w;
    }
  return smoothstep(0.25, 0.85, sum / wsum);
}
void main() {
  vec2 q = vUv; // layer-local, v down
  vec2 cu = vec2(uCrop.x + q.x * (1.0 - uCrop.x - uCrop.z), uCrop.y + q.y * (1.0 - uCrop.y - uCrop.w));
  vec2 uv = vec2(uFlip.x > 0.5 ? 1.0 - cu.x : cu.x, uFlip.y > 0.5 ? cu.y : 1.0 - cu.y);
  vec4 s = texture(uTex, uv);
  vec3 c = uPremulIn ? (s.a > 1e-5 ? s.rgb / s.a : vec3(0.0)) : s.rgb;
  float alpha = s.a;
  if (uChroma) {
    float d = distance(cbcr(c), cbcr(uKey));
    float k = smoothstep(uKeyAmt.x, uKeyAmt.x + uKeyAmt.y, d);
    alpha *= k;
    float spill = 1.0 - smoothstep(uKeyAmt.x, uKeyAmt.x + uKeyAmt.y * 3.0 + 0.05, d);
    c = mix(c, vec3(dot(c, LW)), spill * 0.9);
  }
  if (uUseMatte) alpha *= refinedMatte(uv, s.rgb);
  if (uGrade && vSplitX >= uSplit) {
    if (uSharpen > 0.0) {
      float w[5] = float[](1.0, 4.0, 6.0, 4.0, 1.0);
      float blur = 0.0;
      for (int j = -2; j <= 2; j++)
        for (int i = -2; i <= 2; i++)
          blur += w[i + 2] * w[j + 2] * dot(texture(uTex, uv + vec2(float(i), float(j)) * uTexel).rgb, LW);
      c = clamp(c + (dot(c, LW) - blur / 256.0) * uSharpen, 0.0, 1.0);
    }
    if (uUseClipLut) c = texture(uClipLut, c * ((uClipLutSize - 1.0) / uClipLutSize) + 0.5 / uClipLutSize).rgb;
    c = texture(uLut, c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
  } else if (uUseClipLut && vSplitX >= uSplit) { // left of the split = the original
    c = texture(uClipLut, c * ((uClipLutSize - 1.0) / uClipLutSize) + 0.5 / uClipLutSize).rgb;
  }
  alpha *= maskAlpha(q);
  if (uWipe >= 0.0) alpha *= 1.0 - smoothstep(uWipe - 0.02, uWipe, q.x);
  outColor = vec4(c * alpha, alpha); // premultiplied
}`;

const FULL_VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Effects/transitions get top-down uv (0,0 = top left of the canvas). */
const PASS_HEAD = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform sampler2D uTex2;
uniform vec2 uRes;
uniform float uTime;
uniform float uProgress;
uniform float uIntensity;
uniform float uP[8];
uniform float uPass; // multi-pass effects: 0, 1, ...
uniform float uUnit; // px of this picture per canvas height (effect sizes are relative to the canvas, not the clip)
uniform sampler2D uBlurTex; // effects with a blur: the blurred input
vec4 src(vec2 uv) { return texture(uTex, vec2(uv.x, 1.0 - uv.y)); }
vec4 blurred(vec2 uv) { return texture(uBlurTex, vec2(uv.x, 1.0 - uv.y)); }
vec4 from(vec2 uv) { return texture(uTex, vec2(uv.x, 1.0 - uv.y)); }
vec4 to(vec2 uv) { return texture(uTex2, vec2(uv.x, 1.0 - uv.y)); }
`;

const COPY_GLSL = `vec4 effect(vec2 uv) { return src(uv); }`;
// Blur pyramid: 4x4 box downsample, separable gaussian (sigma uP[0] texels along
// (uP[1], uP[2])), smooth B-spline bicubic upsample. Each reads uTex at its own size.
const SYS_GLSL: Record<string, string> = {
  // A LUT over the picture, right of the before/after split (uP[0], px).
  filter: `uniform highp sampler3D uCube;
    vec4 effect(vec2 uv) { vec4 c = src(uv); if (uv.x * uRes.x < uP[0]) return c;
      vec3 rgb = unpre(c); float n = float(textureSize(uCube, 0).x);
      return pre(mix(rgb, texture(uCube, clamp(rgb, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n).rgb, uIntensity), c.a); }`,
  copy: COPY_GLSL,
  // A sub-rectangle (uP: x, y, w, h as fractions, top-down) of the input.
  sub: `vec4 effect(vec2 uv) { return src(vec2(uP[0], uP[1]) + uv * vec2(uP[2], uP[3])); }`,
  down: `vec4 effect(vec2 uv) { vec2 t = 1.0 / vec2(textureSize(uTex, 0));
    return 0.25 * (src(uv + vec2(-t.x, -t.y)) + src(uv + vec2(t.x, -t.y)) + src(uv + vec2(-t.x, t.y)) + src(uv + vec2(t.x, t.y))); }`,
  gauss: `vec4 effect(vec2 uv) {
    vec2 t = vec2(uP[1], uP[2]) / vec2(textureSize(uTex, 0));
    float sg = max(uP[0], 0.3); int R = int(min(ceil(sg * 3.0), 24.0));
    vec4 s = src(uv); float ws = 1.0;
    for (int i = 1; i <= 24; i++) { if (i > R) break; float w = exp(-float(i * i) / (2.0 * sg * sg));
      s += (src(uv + t * float(i)) + src(uv - t * float(i))) * w; ws += 2.0 * w; }
    return s / ws; }`,
  up: `vec4 effect(vec2 uv) {
    vec2 sz = vec2(textureSize(uTex, 0)); vec2 p = vec2(uv.x, 1.0 - uv.y) * sz - 0.5; vec2 f = fract(p); p -= f;
    vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
    vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
    vec2 g0 = w0 + w1, g1 = w2 + w3, h0 = (w1 / g0 - 1.0 + p + 0.5) / sz, h1 = (w3 / g1 + 1.0 + p + 0.5) / sz;
    return g0.y * (g0.x * texture(uTex, h0) + g1.x * texture(uTex, vec2(h1.x, h0.y)))
         + g1.y * (g0.x * texture(uTex, vec2(h0.x, h1.y)) + g1.x * texture(uTex, h1)); }`,
};

const BLEND_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uBack;
uniform sampler2D uLayer;
uniform float uOpacity;
uniform int uMode;
uniform bool uAlpha; // the composite has alpha (premultiplied): a compound clip's nested picture
vec3 overlay(vec3 b, vec3 s) { return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b)); }
vec3 softLight(vec3 b, vec3 s) {
  vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, step(b, vec3(0.25)));
  return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
}
vec3 blendFn(vec3 b, vec3 s) {
  if (uMode == 1) return b * s;
  if (uMode == 2) return 1.0 - (1.0 - b) * (1.0 - s);
  if (uMode == 3) return overlay(b, s);
  if (uMode == 4) return min(b, s);
  if (uMode == 5) return max(b, s);
  if (uMode == 6) return min(vec3(1.0), b / max(1.0 - s, 1e-4));
  if (uMode == 7) return 1.0 - min(vec3(1.0), (1.0 - b) / max(s, 1e-4));
  if (uMode == 8) return overlay(s, b);
  if (uMode == 9) return softLight(b, s);
  if (uMode == 10) return abs(b - s);
  if (uMode == 11) return b + s - 2.0 * b * s;
  if (uMode == 12) return min(vec3(1.0), b + s);
  if (uMode == 13) return max(vec3(0.0), b - s);
  if (uMode == 14) return max(vec3(0.0), b + s - 1.0);
  return s;
}
void main() {
  vec4 back = texture(uBack, vUv);
  vec4 l = texture(uLayer, vUv);
  float a = l.a * uOpacity;
  vec3 s = l.a > 1e-5 ? l.rgb / l.a : vec3(0.0);
  if (uAlpha) {
    // Source-over onto a see-through composite; a blend mode only applies where there is something below.
    float ab = back.a;
    vec3 b = ab > 1e-5 ? back.rgb / ab : vec3(0.0);
    vec3 c = uMode == 0 ? s : mix(s, blendFn(b, s), ab);
    outColor = vec4(c * a + back.rgb * (1.0 - a), a + ab * (1.0 - a));
    return;
  }
  vec3 c = uMode == 0 ? s : blendFn(back.rgb, s);
  outColor = vec4(mix(back.rgb, c, a), 1.0);
}`;

const FINAL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uComp;
uniform float uVig;
uniform float uVigSize;
uniform float uGrain;
uniform float uSeed;
uniform float uSplit;
uniform bool uFlipY;
uniform bool uAlphaOut; // keep the alpha channel: straight (unpremultiplied) color + alpha
uniform int uOverlay; // viewer only: 0 none, 1 false color, 2 zebra
uniform float uZebra; // zebra threshold (luma 0..1)
${VIGNETTE_GLSL}
// Exposure check colors by luma (Rec. 709 on the encoded values, like the waveform).
vec3 falseColor(float y) {
  vec3 g = vec3(y * 0.85 + 0.05);
  if (y < 0.02) return vec3(0.45, 0.1, 0.65);   // crushed blacks
  if (y < 0.10) return vec3(0.1, 0.35, 0.95);   // deep shadows
  if (y < 0.38) return g * 0.8;
  if (y < 0.48) return vec3(0.25, 0.8, 0.3);    // middle gray
  if (y < 0.56) return g;
  if (y < 0.70) return vec3(0.95, 0.6, 0.7);    // skin
  if (y < 0.90) return g;
  if (y < 0.97) return vec3(0.98, 0.88, 0.2);   // bright highlights
  if (y < 0.995) return vec3(1.0, 0.55, 0.1);   // near clipping
  return vec3(1.0, 0.1, 0.1);                   // clipped
}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec2 uv = uFlipY ? vec2(vUv.x, 1.0 - vUv.y) : vUv;
  vec4 comp = texture(uComp, uv);
  vec3 c = comp.rgb;
  if (gl_FragCoord.x >= uSplit) {
    if (uVig > 0.0) c *= vignetteAt(vec2(uv.x, 1.0 - uv.y), uVig, uVigSize);
    if (uGrain > 0.0) c += (hash(gl_FragCoord.xy + uSeed) - 0.5) * uGrain * (uAlphaOut ? comp.a : 1.0);
  }
  if (uAlphaOut) {
    // Unpremultiply in float, before the 8-bit read-back.
    outColor = comp.a > 1e-5 ? vec4(clamp(c / comp.a, 0.0, 1.0), comp.a) : vec4(0.0);
    return;
  }
  // Opaque output (a transparent canvas lands on black here: premultiplied = over black).
  c = clamp(c, 0.0, 1.0);
  if (uOverlay == 1) c = falseColor(dot(c, vec3(0.2126, 0.7152, 0.0722)));
  else if (uOverlay == 2 && dot(c, vec3(0.2126, 0.7152, 0.0722)) >= uZebra) {
    float s = mod(gl_FragCoord.x + gl_FragCoord.y, 12.0);
    if (s < 5.0) c = mix(c, vec3(0.0), 0.55); else c = mix(c, vec3(1.0), 0.35);
  }
  outColor = vec4(c, 1.0);
}`;

/**
 * Decoded planar YUV (from /api/frames) -> RGB, the same arithmetic as ffmpeg's
 * accurate conversion: chroma scaled up with a bicubic (Keys, a = -0.6) filter,
 * centre sited, then the clip's matrix and range. Rows are written bottom-up,
 * like the other source textures.
 */
const YUV_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
out vec4 outColor;
uniform usampler2D uY;
uniform usampler2D uCb;
uniform usampler2D uCr;
uniform bool uSub; // 4:2:0 (else 4:4:4)
uniform float uUnitV; // 1 / the largest code value
uniform vec3 uOffs;
uniform mat3 uMat;
void main() {
  ivec2 size = textureSize(uY, 0);
  ivec2 p = ivec2(int(gl_FragCoord.x), size.y - 1 - int(gl_FragCoord.y));
  vec3 v = vec3(float(texelFetch(uY, p, 0).r), 0.0, 0.0);
  if (uSub) {
    const float NEAR = 0.871875, NEXT = 0.240625, FAR = -0.084375, LAST = -0.028125; // distances .25 .75 1.25 1.75
    ivec2 odd = p & 1, c0 = (p >> 1) - 2 + odd, top = textureSize(uCb, 0) - 1;
    vec4 wx = odd.x == 1 ? vec4(FAR, NEAR, NEXT, LAST) : vec4(LAST, NEXT, NEAR, FAR);
    vec4 wy = odd.y == 1 ? vec4(FAR, NEAR, NEXT, LAST) : vec4(LAST, NEXT, NEAR, FAR);
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      ivec2 c = clamp(c0 + ivec2(i, j), ivec2(0), top);
      v.yz += wx[i] * wy[j] * vec2(float(texelFetch(uCb, c, 0).r), float(texelFetch(uCr, c, 0).r));
    }
  } else v.yz = vec2(float(texelFetch(uCb, p, 0).r), float(texelFetch(uCr, p, 0).r));
  outColor = vec4(uMat * (v * uUnitV - uOffs), 1.0);
}`;

/** Kr, Kb per matrix name of /api/frames' X-Color header. */
const LUMA: Record<string, [number, number]> = { bt709: [0.2126, 0.0722], bt601: [0.299, 0.114], bt2020: [0.2627, 0.0593], smpte240m: [0.212, 0.087] };

/** YUV (0..1 code values) -> RGB: offsets and matrix (column-major) for a matrix, range and bit depth. */
function yuvToRgb(matrix: string, full: boolean, bits: number) {
  const [kr, kb] = LUMA[matrix] ?? LUMA.bt709, kg = 1 - kr - kb;
  const max = (1 << bits) - 1, step = 1 << (bits - 8);
  const y = full ? 1 : max / (219 * step), c = full ? 1 : max / (224 * step);
  const offs = [full ? 0 : (16 * step) / max, (128 * step) / max, (128 * step) / max];
  const mat = [y, y, y, 0, (-2 * (1 - kb) * kb * c) / kg, 2 * (1 - kb) * c, 2 * (1 - kr) * c, (-2 * (1 - kr) * kr * c) / kg, 0];
  return { offs, mat };
}

/**
 * The finished picture as the encoder takes it, packed four bytes to a pixel so
 * the read-back is one tight block: NV12 (BT.709, limited range, chroma halved
 * the way ffmpeg does it: pairs across, bicubic down) or RGBA. The picture sits
 * at uAt in a uOut frame; around it is the letterbox color.
 */
const PACK_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;
uniform sampler2D uPic;
uniform ivec2 uOut;
uniform ivec2 uAt;
uniform int uCols; // width of the packed target
uniform bool uNv12;
uniform vec4 uBar;
vec4 px(int x, int y) {
  ivec2 p = ivec2(x, clamp(y, 0, uOut.y - 1)) - uAt;
  ivec2 s = textureSize(uPic, 0);
  return p.x < 0 || p.y < 0 || p.x >= s.x || p.y >= s.y ? uBar : texelFetch(uPic, p, 0);
}
float luma(int i) { return 16.0 + 219.0 * dot(px(i % uOut.x, i / uOut.x).rgb, vec3(0.2126, 0.7152, 0.0722)); }
vec2 chroma(int i) {
  int w = uOut.x / 2, x = (i % w) * 2, y = (i / w) * 2;
  const float W[4] = float[](-0.0140625, -0.0421875, 0.1203125, 0.4359375);
  vec3 c = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    int a = y - 3 + j, b = y + 4 - j;
    c += W[j] * (px(x, a).rgb + px(x + 1, a).rgb + px(x, b).rgb + px(x + 1, b).rgb);
  }
  c *= 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return 128.0 + 224.0 * vec2((c.b - l) / 1.8556, (c.r - l) / 1.5748);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (!uNv12) { outColor = px(p.x, p.y); return; }
  int i = (p.y * uCols + p.x) * 4, n = uOut.x * uOut.y;
  if (i < n) outColor = vec4(luma(i), luma(i + 1), luma(i + 2), luma(i + 3)) / 255.0;
  else { int c = (i - n) / 2; outColor = vec4(chroma(c), chroma(c + 1)) / 255.0; }
}`;

export const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'colordodge', label: 'Color dodge' },
  { value: 'colorburn', label: 'Color burn' },
  { value: 'hardlight', label: 'Hard light' },
  { value: 'softlight', label: 'Soft light' },
  { value: 'difference', label: 'Difference' },
  { value: 'exclusion', label: 'Exclusion' },
  { value: 'add', label: 'Add' },
  { value: 'subtract', label: 'Subtract' },
  { value: 'linearburn', label: 'Linear burn' },
];
const BLEND_INDEX: Record<string, number> = Object.fromEntries(BLEND_MODES.map((b, i) => [b.value, i]));

const MASK_INDEX: Record<string, number> = { none: 0, linear: 1, mirror: 2, circle: 3, rect: 4, heart: 5, star: 6 };

// ---------------------------------------------------------------- frame description

export interface Finish { vignette: number; vignetteSize: number; noise: number; unsharp: number }

export interface EffectPass { id: string; params: number[]; time: number; progress: number; intensity: number }

export interface LayerDesc {
  key: string; // source texture key
  box: Box; // canvas px (project resolution)
  opacity: number; // 0..1
  blend: BlendMode;
  graded: boolean;
  flipH: boolean;
  flipV: boolean;
  crop?: Crop | null;
  clipLut?: string | null; // key of a clip LUT set with setClipLut
  chroma?: Chroma | null;
  mask?: Mask | null;
  matte?: string | null; // texture key of a segmentation matte (red = keep)
  wipe?: number | null;
  effects?: EffectPass[];
  /** The source texture is premultiplied (a nested composite from drawToTexture). */
  premul?: boolean;
}

export type FrameItem =
  | { type: 'layer'; layer: LayerDesc }
  | { type: 'transition'; id: string; progress: number; params: number[]; from: LayerDesc | null; to: LayerDesc | null; blend?: BlendMode; opacity?: number }
  | { type: 'effect'; pass: EffectPass }
  | { type: 'filter'; lut: string; intensity: number }; // lut: key set with setClipLut

export interface FrameBackground {
  mode: 'color' | 'blur' | 'image';
  layer?: LayerDesc | null; // what to draw behind (cover-fit box already computed)
  blur: number; // canvas px at 1080p
}

export interface FrameDesc { items: FrameItem[]; bg?: FrameBackground }

// ---------------------------------------------------------------- renderer

interface Tex { tex: WebGLTexture; w: number; h: number; raw?: boolean; used?: number }
interface Target { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number; hf?: boolean }
interface Pooled { t: Target; busy: boolean; last: number }
interface Prog { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }

/** A decoded source frame from /api/frames that isn't RGBA. */
export interface YuvFrame { format: 'yuv420p' | 'yuv420p10le' | 'yuv444p'; matrix: string; full: boolean }

/** How the exporter wants finished frames: size, where the picture sits in them, and the pixel format. */
export interface ReadLayout { w: number; h: number; x: number; y: number; nv12: boolean; bar: [number, number, number, number] }

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private place!: Prog;
  private blendP!: Prog;
  private finalP!: Prog;
  /** Scratch targets of any size (clip-local textures, blur pyramids), reused across frames. */
  private pool: Pooled[] = [];
  private poolClock = 0;
  private halfFloat = false;
  private passes = new Map<string, Prog | null>();
  private lutTex!: WebGLTexture;
  private lut: Lut3D = { size: 2, data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]) };
  private lutSize = 2;
  private clipLuts = new Map<string, { tex: WebGLTexture; size: number }>();
  private textures = new Map<string, Tex>();
  private targets!: Record<'compA' | 'compB' | 'layerA' | 'layerB' | 'tmp' | 'tmp2' | 'tr' | 'out', Target>;
  private finish: Finish = { vignette: 0, vignetteSize: 0.5, noise: 0, unsharp: 0 };
  private projW = 1920;
  private projH = 1080;
  private bg: [number, number, number] = [0, 0, 0];
  private blank!: WebGLTexture;
  split = -1; // 0..1 of the width, -1 = off
  bypass = false;
  /** Transparent canvas: the composite starts empty (alpha 0) instead of the background color. */
  private transparent = false;
  /** Output straight color + alpha (alpha exports, PNG stills, the preview over a checkerboard). */
  private alphaOut = false;

  private disposed = false;
  /** The graphics context came back after a loss (everything is rebuilt): draw again. */
  onRestored: (() => void) | null = null;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This computer’s graphics can’t show the preview. Updating the graphics driver may help.');
    this.gl = gl;
    this.setup();
    // A GPU reset (driver update, sleep, too much memory) loses every texture and program.
    canvas.addEventListener('webglcontextlost', (e) => { if (!this.disposed) e.preventDefault(); });
    canvas.addEventListener('webglcontextrestored', () => {
      if (this.disposed) return;
      this.forget();
      this.setup();
      this.onRestored?.();
    });
  }

  /** The graphics context is gone (until it is restored, if ever). */
  get lost() {
    return this.gl.isContextLost();
  }

  /** Programs, the look LUT and the render targets (at start, and again after a lost context). */
  private setup() {
    const gl = this.gl;
    this.place = this.program(PLACE_VERT, PLACE_FRAG);
    this.blendP = this.program(FULL_VERT, BLEND_FRAG);
    this.finalP = this.program(FULL_VERT, FINAL_FRAG);
    // Blur pyramids in half float: no banding in big soft gradients.
    this.halfFloat = !!gl.getExtension('EXT_color_buffer_float');

    this.lutTex = this.new3D();
    this.setLut(this.lut);
    this.blank = this.newTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));

    const t = () => this.newTarget(2, 2);
    this.targets = { compA: t(), compB: t(), layerA: t(), layerB: t(), tmp: t(), tmp2: t(), tr: t(), out: t() };
    const { width, height } = this.canvas;
    this.resize(Math.max(2, width), Math.max(2, height));
  }

  /** Drop every handle that belonged to a lost context. */
  private forget() {
    this.pool = [];
    this.passes.clear();
    this.clipLuts.clear();
    this.textures.clear();
    this.nested.clear();
    this.yuv = null;
    this.reads = null;
    this.scopeRead = null;
    this.lastComp = null;
  }

  // ------------------------------------------------------------ GL plumbing

  private program(vs: string, fs: string): Prog {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link error');
    const u: Record<string, WebGLUniformLocation | null> = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!;
      const name = info.name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  /** Effect / transition programs, compiled on first use. */
  private pass(kind: 'fx' | 'tr' | 'sys' | 'prep', id: string): Prog | null {
    const key = kind + ':' + id;
    if (this.passes.has(key)) return this.passes.get(key)!;
    let body: string | undefined;
    if (kind === 'sys') body = SYS_GLSL[id];
    else if (kind === 'fx') body = EFFECTS.find((e) => e.id === id)?.glsl;
    else if (kind === 'prep') body = EFFECTS.find((e) => e.id === id)?.prep;
    else body = TRANSITIONS.find((t) => t.id === id)?.glsl;
    let prog: Prog | null = null;
    if (body) {
      const fn = kind === 'tr' ? 'transition' : kind === 'prep' ? 'prep' : 'effect';
      const main = `void main() { outColor = ${fn}(vec2(vUv.x, 1.0 - vUv.y)); }`;
      try {
        prog = this.program(FULL_VERT, PASS_HEAD + GLSL_HELPERS + body + '\n' + main);
      } catch (err) {
        console.error(`Shader ${key} failed to compile`, err);
      }
    }
    this.passes.set(key, prog);
    return prog;
  }

  /** Programs only the exporter needs, compiled on first use. */
  private program1(id: string, frag: string): Prog {
    let p = this.passes.get('one:' + id);
    if (!p) { p = this.program(FULL_VERT, frag); this.passes.set('one:' + id, p); }
    return p;
  }

  private newTexture() {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }

  private new3D() {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_3D, k, v);
    return t;
  }

  private newTarget(w: number, h: number, hf = false): Target {
    const gl = this.gl;
    const tex = this.newTexture();
    const fbo = gl.createFramebuffer()!;
    const t = { fbo, tex, w: 0, h: 0, hf };
    this.sizeTarget(t, w, h);
    return t;
  }

  private sizeTarget(t: Target, w: number, h: number) {
    if (t.w === w && t.h === h) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (t.hf) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    t.w = w; t.h = h;
  }

  private resize(w: number, h: number) {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    for (const t of Object.values(this.targets)) this.sizeTarget(t, w, h);
  }

  /** A scratch target of exactly w x h (free it with release). */
  private acquire(w: number, h: number, hf = false): Target {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    hf = hf && this.halfFloat;
    let e = this.pool.find((x) => !x.busy && !!x.t.hf === hf && x.t.w === w && x.t.h === h);
    if (!e) {
      e = { t: this.newTarget(w, h, hf), busy: false, last: 0 };
      this.pool.push(e);
    }
    e.busy = true;
    e.last = ++this.poolClock;
    return e.t;
  }

  private release(...ts: (Target | null | undefined)[]) {
    for (const t of ts) { const e = t && this.pool.find((x) => x.t === t); if (e) e.busy = false; }
  }

  /** Drop scratch targets nobody used for a while (sizes change while clips animate). */
  private trimPool() {
    const gl = this.gl;
    const keep = 24;
    this.pool.sort((a, b) => b.last - a.last);
    this.pool = this.pool.filter((e, i) => {
      if (e.busy) return true;
      if (i < keep && this.poolClock - e.last < 400) return true;
      gl.deleteTexture(e.t.tex); gl.deleteFramebuffer(e.t.fbo);
      return false;
    });
  }

  private bindTarget(t: Target | null) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
    gl.viewport(0, 0, t ? t.w : this.canvas.width, t ? t.h : this.canvas.height);
  }

  private clear(t: Target, r = 0, g = 0, b = 0, a = 0) {
    const gl = this.gl;
    this.bindTarget(t);
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // ------------------------------------------------------------ public setup

  /** Project size + render size (device px, longest side at most maxSide). */
  setCanvas(projW: number, projH: number, maxSide: number, background: string) {
    this.projW = projW;
    this.projH = projH;
    const k = Math.min(1, maxSide / Math.max(projW, projH));
    const w = Math.max(2, Math.round(projW * k)), h = Math.max(2, Math.round(projH * k));
    if (this.canvas.width !== w || this.canvas.height !== h) this.resize(w, h);
    const hex = /^#?([0-9a-f]{6})$/i.exec(background)?.[1] ?? '000000';
    this.bg = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  }

  /** Render size exactly (export). */
  setOutput(projW: number, projH: number, outW: number, outH: number, background: string) {
    this.projW = projW;
    this.projH = projH;
    if (this.canvas.width !== outW || this.canvas.height !== outH) this.resize(outW, outH);
    const hex = /^#?([0-9a-f]{6})$/i.exec(background)?.[1] ?? '000000';
    this.bg = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  }

  /**
   * Transparent canvas (project background 'transparent'). With `alphaOut` the
   * output keeps the alpha channel; without it the picture lands on black.
   */
  setTransparent(transparent: boolean, alphaOut = transparent) {
    this.transparent = transparent;
    this.alphaOut = transparent && alphaOut;
  }

  /** Device px per canvas px. */
  get scale() {
    return this.canvas.width / this.projW;
  }

  private upload3D(tex: WebGLTexture, lut: Lut3D) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
  }

  setLut(lut: Lut3D) {
    this.lut = lut;
    this.upload3D(this.lutTex, lut);
    this.lutSize = lut.size;
  }

  hasClipLut(key: string) {
    const e = this.clipLuts.get(key);
    if (e) { this.clipLuts.delete(key); this.clipLuts.set(key, e); } // most recently used last
    return !!e;
  }

  setClipLut(key: string, lut: Lut3D) {
    let e = this.clipLuts.get(key);
    if (!e) {
      // Keyframed or dragged adjustments make a new LUT per value: keep only the recent ones.
      if (this.clipLuts.size >= 48) this.dropClipLut(this.clipLuts.keys().next().value!);
      e = { tex: this.new3D(), size: lut.size };
      this.clipLuts.set(key, e);
    }
    this.upload3D(e.tex, lut);
    e.size = lut.size;
  }

  dropClipLut(key: string) {
    const e = this.clipLuts.get(key);
    if (e) { this.gl.deleteTexture(e.tex); this.clipLuts.delete(key); }
  }

  clipLutKeys() {
    return [...this.clipLuts.keys()];
  }

  setFinish(f: Finish) {
    this.finish = f;
  }

  hasTexture(key: string) {
    return this.textures.has(key);
  }

  textureSize(key: string) {
    const t = this.textures.get(key);
    return t ? { w: t.w, h: t.h } : null;
  }

  /** Upload a frame / image / canvas under `key`. */
  upload(key: string, src: TexImageSource, w: number, h: number) {
    const gl = this.gl;
    let t = this.textures.get(key);
    if (!t) { t = { tex: this.newTexture(), w, h }; this.textures.set(key, t); }
    t.w = w; t.h = h; t.raw = false; t.used = this.drawn;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  /** Upload raw RGBA pixels (top row first) under `key`. */
  uploadRaw(key: string, data: Uint8Array, w: number, h: number) {
    const gl = this.gl;
    let t = this.textures.get(key);
    if (!t) { t = { tex: this.newTexture(), w, h }; this.textures.set(key, t); }
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (t.w === w && t.h === h && t.raw) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    Object.assign(t, { w, h, raw: true, used: this.drawn });
  }

  /** Scratch plane textures for uploadYuv, and the target it draws through. */
  private yuv: { y: WebGLTexture; cb: WebGLTexture; cr: WebGLTexture; fbo: WebGLFramebuffer; size: string } | null = null;

  /** Upload a planar YUV frame (top row first) under `key`, converted to RGB on the GPU. */
  uploadYuv(key: string, data: Uint8Array, w: number, h: number, src: YuvFrame) {
    const gl = this.gl;
    const ten = src.format === 'yuv420p10le', sub = src.format !== 'yuv444p';
    const cw = sub ? w >> 1 : w, ch = sub ? h >> 1 : h;
    const plane = () => {
      const t = this.newTexture();
      for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.NEAREST); // integer textures
      return t;
    };
    const Y = (this.yuv ??= { y: plane(), cb: plane(), cr: plane(), fbo: gl.createFramebuffer()!, size: '' });
    const size = `${src.format} ${w}x${h}`, fresh = Y.size !== size;
    Y.size = size;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const px: ArrayBufferView = ten ? new Uint16Array(data.buffer, data.byteOffset, data.byteLength >> 1) : data;
    const type = ten ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE;
    ([[Y.y, w, h, 0], [Y.cb, cw, ch, w * h], [Y.cr, cw, ch, w * h + cw * ch]] as const).forEach(([tex, pw, ph, at], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (fresh) gl.texImage2D(gl.TEXTURE_2D, 0, ten ? gl.R16UI : gl.R8UI, pw, ph, 0, gl.RED_INTEGER, type, px, at);
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pw, ph, gl.RED_INTEGER, type, px, at);
    });

    let t = this.textures.get(key);
    if (!t || !t.raw || t.w !== w || t.h !== h) {
      if (t) gl.deleteTexture(t.tex);
      gl.activeTexture(gl.TEXTURE3);
      t = { tex: this.newTexture(), w, h, raw: true };
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.textures.set(key, t);
    }
    t.used = this.drawn;
    const P = this.program1('yuv', YUV_FRAG);
    const { offs, mat } = yuvToRgb(src.matrix, src.full, ten ? 10 : 8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, Y.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.useProgram(P.p);
    gl.uniform1i(P.u.uY, 0);
    gl.uniform1i(P.u.uCb, 1);
    gl.uniform1i(P.u.uCr, 2);
    gl.uniform1i(P.u.uSub, sub ? 1 : 0);
    gl.uniform1f(P.u.uUnitV, 1 / (ten ? 1023 : 255));
    gl.uniform3fv(P.u.uOffs, offs);
    gl.uniformMatrix3fv(P.u.uMat, false, mat);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Counts draw() calls: textures remember the last one that used them. */
  private drawn = 0;
  get hasDrawn() {
    return this.drawn > 0;
  }

  /** Free the textures the last frame didn't use, oldest first, until the rest of them fit in `spare` bytes. */
  trimTextures(spare: number) {
    let all = 0;
    for (const t of this.textures.values()) all += t.w * t.h * 4;
    if (all <= spare) return;
    const idle = [...this.textures].filter(([, t]) => (t.used ?? 0) < this.drawn - 1).sort((a, b) => (b[1].used ?? 0) - (a[1].used ?? 0));
    let sum = 0;
    for (const [key, t] of idle) if ((sum += t.w * t.h * 4) > spare) this.dropTexture(key);
  }

  dropTexture(key: string) {
    const nested = this.nested.get(key);
    if (nested) {
      this.gl.deleteTexture(nested.tex); this.gl.deleteFramebuffer(nested.fbo);
      this.nested.delete(key); this.textures.delete(key);
      return;
    }
    const t = this.textures.get(key);
    if (t) { this.gl.deleteTexture(t.tex); this.textures.delete(key); }
  }

  /** Render targets that hold nested composites (compound clips), by texture key. */
  private nested = new Map<string, Target>();
  /** True while drawToTexture composites: blends keep the composite's alpha. */
  private keepAlpha = false;

  /**
   * Composite `frame` into texture `key` (render size, premultiplied, transparent
   * where nothing is drawn): the picture of a compound clip. Call it while
   * building the outer frame, before draw().
   */
  drawToTexture(key: string, frame: FrameDesc) {
    const W = this.canvas.width, H = this.canvas.height;
    let t = this.nested.get(key);
    if (!t) {
      this.textures.get(key) && this.dropTexture(key);
      t = this.newTarget(W, H);
      this.nested.set(key, t);
    } else this.sizeTarget(t, W, H);
    const splitPx = this.bypass ? 1e9 : this.split >= 0 ? this.split * W : -1;
    this.keepAlpha = true;
    let comp: Target;
    try {
      comp = this.composite(frame, splitPx, [0, 0, 0, 0]);
    } finally {
      this.keepAlpha = false;
    }
    this.copy(comp, t);
    this.textures.set(key, { tex: t.tex, w: W, h: H, used: this.drawn });
  }

  /** Half float pictures that may pass white (canvas.hdr). */
  private hdr = false;
  setHdr(on: boolean) { this.hdr = on && this.halfFloat; }
  get isHdr() { return this.hdr; }

  /** Let `draw` paint a picture of its own (a 3D model) into the texture `key`: premultiplied, bottom row first like every target. */
  renderTo(key: string, w: number, h: number, draw: (gl: WebGL2RenderingContext, target: { fbo: WebGLFramebuffer; w: number; h: number; hdr: boolean }) => void): string {
    const hf = this.hdr;
    let t = this.nested.get(key);
    if (!t || !!t.hf !== hf) {
      this.dropTexture(key);
      t = this.newTarget(w, h, hf);
      this.nested.set(key, t);
    } else this.sizeTarget(t, w, h);
    draw(this.gl, { fbo: t.fbo, w, h, hdr: hf });
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.textures.set(key, { tex: t.tex, w, h, used: this.drawn });
    return key;
  }

  /** The texture under `key`, to read from. */
  textureOf(key: string): { tex: WebGLTexture; w: number; h: number } | null {
    const t = this.textures.get(key);
    if (t) t.used = this.drawn;
    return t ?? null;
  }

  textureKeys() {
    return [...this.textures.keys()];
  }

  // ------------------------------------------------------------ drawing

  /** Unit quad (u right, v down) -> canvas clip space for a layer box. */
  private boxMatrix(box: Box): number[] {
    const { cx, cy, w, h } = box;
    const a = (box.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const PW = this.projW, PH = this.projH;
    const a1 = (2 * cos * w) / PW, b1 = (-2 * sin * h) / PW, c1 = (2 * (cx - 0.5 * cos * w + 0.5 * sin * h)) / PW - 1;
    const a2 = (-2 * sin * w) / PH, b2 = (-2 * cos * h) / PH, c2 = 1 - (2 * (cy - 0.5 * sin * w - 0.5 * cos * h)) / PH;
    return [a1, a2, 0, b1, b2, 0, c1, c2, 1];
  }

  /**
   * Draw a layer onto a transparent target (premultiplied), then run its effects.
   * Returns the target holding the result.
   *
   * A clip with effects is first drawn into its own texture (the size of its box,
   * unrotated), the effects run there, and the result is placed on the canvas.
   * So effects see only the clip: a blur keeps its edges, a letterbox or a split
   * screen fits the clip, a zoom centres on it, whatever the clip's size and place.
   */
  private drawLayer(l: LayerDesc, target: Target, spare: Target, splitPx: number): Target | null {
    const gl = this.gl;
    const t = this.textures.get(l.key);
    if (!t) return null;
    t.used = this.drawn;
    const effects = (l.effects ?? []).filter((fx) => this.pass('fx', fx.id));
    const canvasM = this.boxMatrix(l.box);
    const k = target.w / this.projW;
    const { w, h } = l.box;
    if (!effects.length) {
      this.clear(target);
      this.placeLayer(l, t, target, canvasM, canvasM, k, splitPx, 'all');
      return target;
    }
    // Local texture: box size in device px, at most 4096 px (and the GL limit) on its long side.
    const maxSide = Math.min(4096, this.gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    let lw = Math.max(2, w * k), lh = Math.max(2, h * k);
    const over = Math.max(lw, lh) / maxSide;
    if (over > 1) { lw /= over; lh /= over; }
    let cur = this.acquire(lw, lh);
    this.clear(cur);
    this.placeLayer(l, t, cur, [2, 0, 0, 0, -2, 0, -1, 1, 1], canvasM, k, splitPx, 'source');
    const unit = this.canvas.height * (lw / Math.max(2, w * k));
    for (const fx of effects) {
      const next = this.acquire(cur.w, cur.h);
      if (this.runEffect(fx, cur, next, unit)) { this.release(cur); cur = next; } else this.release(next);
    }
    // Place the result on the canvas; the mask and the wipe cut it there, after the effects.
    this.clear(target);
    this.placeLayer(l, { tex: cur.tex, w: cur.w, h: cur.h }, target, canvasM, canvasM, k, splitPx, 'shape');
    this.release(cur);
    void spare;
    return target;
  }

  /**
   * The place pass into `out` (cleared by the caller). Stages: 'all' = source ->
   * crop, key, matte, grade, LUTs, mask, wipe; 'source' = all but the mask and the
   * wipe (a clip's local texture, before its effects); 'shape' = only the mask and
   * the wipe, from a premultiplied local texture.
   */
  private placeLayer(l: LayerDesc, t: Tex, out: Target, quadM: number[], canvasM: number[], k: number, splitPx: number, stage: 'all' | 'source' | 'shape') {
    const gl = this.gl;
    this.bindTarget(out);
    gl.disable(gl.BLEND);
    const P = this.place, u = P.u;
    gl.useProgram(P.p);
    const { w, h } = l.box;
    const src = stage !== 'shape', shape = stage !== 'source';
    gl.uniform1i(u.uPremulIn, src && !l.premul ? 0 : 1);
    gl.uniformMatrix3fv(u.uM, false, quadM);
    gl.uniformMatrix3fv(u.uMC, false, canvasM);
    gl.uniform1f(u.uCanvasW, this.canvas.width);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.uniform1i(u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.uniform1i(u.uLut, 1);
    gl.uniform1f(u.uLutSize, this.lutSize);
    const clip = src && l.clipLut ? this.clipLuts.get(l.clipLut) : undefined;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, clip ? clip.tex : this.lutTex);
    gl.uniform1i(u.uClipLut, 2);
    gl.uniform1f(u.uClipLutSize, clip ? clip.size : this.lutSize);
    gl.uniform1i(u.uUseClipLut, clip ? 1 : 0);
    const matte = src && l.matte ? this.textures.get(l.matte) : undefined;
    if (matte) matte.used = this.drawn;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, matte ? matte.tex : this.blank);
    gl.uniform1i(u.uMatte, 3);
    gl.uniform1i(u.uUseMatte, matte ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform1f(u.uSharpen, this.finish.unsharp);
    gl.uniform1f(u.uSplit, splitPx);
    gl.uniform2f(u.uTexel, 1 / Math.max(1, w * k), 1 / Math.max(1, h * k));
    gl.uniform1i(u.uGrade, src && l.graded ? 1 : 0);
    gl.uniform2f(u.uFlip, src && l.flipH ? 1 : 0, src && l.flipV ? 1 : 0);
    const cr = (src && l.crop) || { l: 0, t: 0, r: 0, b: 0 };
    gl.uniform4f(u.uCrop, cr.l, cr.t, cr.r, cr.b);
    const ch = src ? l.chroma : null;
    gl.uniform1i(u.uChroma, ch?.on ? 1 : 0);
    if (ch?.on) {
      const hex = /^#?([0-9a-f]{6})$/i.exec(ch.color)?.[1] ?? '00ff00';
      gl.uniform3f(u.uKey, parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
      gl.uniform2f(u.uKeyAmt, 0.02 + (ch.strength / 100) * 0.3, 0.01 + (ch.shadow / 100) * 0.15);
    }
    const m = shape ? l.mask : null;
    gl.uniform1i(u.uMaskShape, m ? MASK_INDEX[m.shape] ?? 0 : 0);
    gl.uniform2f(u.uBoxPx, w, h);
    if (m && m.shape !== 'none') {
      gl.uniform2f(u.uMaskC, m.cx, m.cy);
      gl.uniform2f(u.uMaskHalf, Math.max(1, (m.w * w) / 2), Math.max(1, (m.h * h) / 2));
      gl.uniform1f(u.uMaskRot, m.rot);
      gl.uniform1f(u.uMaskFeather, (m.feather / 100) * Math.min(w, h) * 0.25);
      gl.uniform1f(u.uMaskRound, m.round / 100);
      gl.uniform1i(u.uMaskInvert, m.invert ? 1 : 0);
    }
    gl.uniform1f(u.uWipe, !shape || l.wipe == null ? -1 : l.wipe * 1.02);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /**
   * Run one effect from `a` into `out` (same size). Handles the effect's blur
   * (the blurred input is bound as uBlurTex) and multi-pass effects.
   */
  private runEffect(fx: EffectPass, a: Target, out: Target, unit: number): boolean {
    const def = EFFECTS.find((e) => e.id === fx.id);
    if (!def || !this.pass('fx', fx.id)) return false;
    let blurT: Target | null = null;
    if (def.blur) {
      const sigma = def.blur(fx.params, fx.intensity) * unit;
      let srcT = a, prepT: Target | null = null;
      if (def.prep && this.pass('prep', fx.id)) {
        prepT = this.acquire(a.w, a.h);
        this.runPass('prep', fx.id, a, null, prepT, fx, null, 0, unit);
        srcT = prepT;
      }
      blurT = this.blur(srcT, sigma);
      this.release(prepT);
    }
    const n = Math.max(1, def.passes ?? 1);
    let from = a;
    const tmp = n > 1 ? this.acquire(a.w, a.h) : null;
    for (let i = 0; i < n; i++) {
      // The last pass lands in `out`.
      const to = (n - 1 - i) % 2 === 0 ? out : tmp!;
      this.runPass('fx', fx.id, from, null, to, fx, blurT, i, unit);
      from = to;
    }
    this.release(tmp, blurT);
    return true;
  }

  /**
   * Gaussian blur of `src` (sigma in its px) into a new scratch target of the same
   * size (caller releases). Big blurs run on a downsampled pyramid in half float,
   * then come back up with a smooth bicubic filter: no rings, steps or banding,
   * and edges clamp (the picture's border pixels extend, nothing dark creeps in).
   */
  private blur(src: Target, sigma: number): Target {
    const out = this.acquire(src.w, src.h);
    if (!(sigma > 0.3)) { this.runPass('sys', 'copy', src, null, out, {}); return out; }
    const levels = Math.max(0, Math.min(8, Math.ceil(Math.log2(sigma / 3))));
    let cur = src;
    const temps: Target[] = [];
    for (let i = 0; i < levels; i++) {
      if (cur.w <= 2 && cur.h <= 2) break;
      const next = this.acquire(Math.ceil(cur.w / 2), Math.ceil(cur.h / 2), true);
      this.runPass('sys', 'down', cur, null, next, {});
      temps.push(next);
      cur = next;
    }
    const f = src.w / cur.w;
    // The downsample boxes already blurred a little (about 0.42 texel^2 at the last level).
    const s = Math.sqrt(Math.max(0.09, (sigma / f) ** 2 - (temps.length ? 0.42 : 0)));
    const h1 = this.acquire(cur.w, cur.h, true), h2 = this.acquire(cur.w, cur.h, true);
    this.runPass('sys', 'gauss', cur, null, h1, { params: [s, 1, 0] });
    this.runPass('sys', 'gauss', h1, null, h2, { params: [s, 0, 1] });
    this.runPass('sys', temps.length ? 'up' : 'copy', h2, null, out, {});
    this.release(h1, h2, ...temps);
    return out;
  }

  /** Run an effect/transition program from `a` (and `b`) into `out`. */
  private runPass(kind: 'fx' | 'tr' | 'sys' | 'prep', id: string, a: Target, b: Target | null, out: Target, fx: Partial<EffectPass>, blurT: Target | null = null, passIndex = 0, unit = 0): boolean {
    const P = this.pass(kind, id);
    if (!P) return false;
    const gl = this.gl;
    this.bindTarget(out);
    gl.disable(gl.BLEND);
    gl.useProgram(P.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, a.tex);
    gl.uniform1i(P.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, b ? b.tex : a.tex);
    gl.uniform1i(P.u.uTex2, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, blurT ? blurT.tex : a.tex);
    gl.uniform1i(P.u.uBlurTex, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(P.u.uPass, passIndex);
    gl.uniform1f(P.u.uUnit, unit > 0 ? unit : this.canvas.height);
    gl.uniform2f(P.u.uRes, out.w, out.h);
    gl.uniform1f(P.u.uTime, fx.time ?? 0);
    gl.uniform1f(P.u.uProgress, fx.progress ?? 0);
    gl.uniform1f(P.u.uIntensity, fx.intensity ?? 1);
    const params = new Float32Array(8);
    (fx.params ?? []).slice(0, 8).forEach((v, i) => { params[i] = v; });
    gl.uniform1fv(P.u.uP, params);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  /** Axis-aligned bounds of a box in device px (top-down). */
  private bounds(b: Box) {
    const k = this.canvas.width / this.projW;
    const a = (b.rot * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
    const hw = (b.w * c + b.h * s) / 2, hh = (b.w * s + b.h * c) / 2;
    return { x0: (b.cx - hw) * k, y0: (b.cy - hh) * k, x1: (b.cx + hw) * k, y1: (b.cy + hh) * k };
  }

  /**
   * Run a transition between two placed layers (canvas-size, premultiplied) into T.tr.
   * It runs in the frame of the two clips (the union of their bounds), so on a
   * clip that doesn't fill the canvas (a 16:9 shot in a 9:16 edit) a push, spin or
   * zoom moves the picture inside its own frame and a dip to black darkens only it.
   */
  private transition(item: Extract<FrameItem, { type: 'transition' }>, a: Target, b: Target, splitPx: number): Target {
    const T = this.targets, W = this.canvas.width, H = this.canvas.height;
    const def = TRANSITIONS.find((x) => x.id === item.id);
    const boxes = [item.from?.box, item.to?.box].filter((x): x is Box => !!x).map((x) => this.bounds(x));
    let x0 = 0, y0 = 0, x1 = W, y1 = H;
    if (boxes.length) {
      x0 = Math.max(0, Math.floor(Math.min(...boxes.map((r) => r.x0)) + 0.01));
      y0 = Math.max(0, Math.floor(Math.min(...boxes.map((r) => r.y0)) + 0.01));
      x1 = Math.min(W, Math.ceil(Math.max(...boxes.map((r) => r.x1)) - 0.01));
      y1 = Math.min(H, Math.ceil(Math.max(...boxes.map((r) => r.y1)) - 0.01));
    }
    const full = x1 - x0 >= W - 1 && y1 - y0 >= H - 1;
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 2 || bh < 2) { this.clear(T.tr); return T.tr; }
    let la = a, lb = b;
    if (!full) {
      la = this.acquire(bw, bh); lb = this.acquire(bw, bh);
      const sub = [x0 / W, y0 / H, bw / W, bh / H];
      this.runPass('sys', 'sub', a, null, la, { params: sub });
      this.runPass('sys', 'sub', b, null, lb, { params: sub });
    }
    // Transitions with a blur see both pictures blurred by the amount for this moment.
    const sigma = def?.blur ? def.blur(item.progress) * H : 0;
    const ba = sigma > 0.3 ? this.blur(la, sigma) : null, bb = sigma > 0.3 ? this.blur(lb, sigma) : null;
    const out = full ? T.tr : this.acquire(bw, bh);
    if (!this.runPass('tr', item.id, ba ?? la, bb ?? lb, out, { progress: item.progress, params: item.params }, null, 0, H)) {
      this.runPass('tr', 'dissolve', la, lb, out, { progress: item.progress });
    }
    this.release(ba, bb);
    if (full) return T.tr;
    // Back onto the canvas, pixel for pixel.
    const k = W / this.projW;
    const box: Box = { cx: (x0 + bw / 2) / k, cy: (y0 + bh / 2) / k, w: bw / k, h: bh / k, rot: 0 };
    const l: LayerDesc = { key: '', box, opacity: 1, blend: 'normal', graded: false, flipH: false, flipV: false };
    const m = this.boxMatrix(box);
    this.clear(T.tr);
    this.placeLayer(l, { tex: out.tex, w: bw, h: bh }, T.tr, m, m, k, splitPx, 'shape');
    this.release(la, lb, out);
    return T.tr;
  }

  /** Blend a premultiplied layer target onto the composite. Returns the new composite. */
  private blendOnto(comp: Target, layer: Target, out: Target, mode: BlendMode, opacity: number): Target {
    const gl = this.gl;
    this.bindTarget(out);
    gl.disable(gl.BLEND);
    gl.useProgram(this.blendP.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, comp.tex);
    gl.uniform1i(this.blendP.u.uBack, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, layer.tex);
    gl.uniform1i(this.blendP.u.uLayer, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(this.blendP.u.uOpacity, opacity);
    gl.uniform1i(this.blendP.u.uMode, BLEND_INDEX[mode] ?? 0);
    gl.uniform1i(this.blendP.u.uAlpha, this.keepAlpha || this.transparent ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return out;
  }

  /** Blurred / image background. */
  private drawBackground(bg: FrameBackground, comp: Target, splitPx: number) {
    if (!bg.layer || bg.mode === 'color') return;
    const T = this.targets;
    if (bg.mode === 'image' || bg.blur <= 0) {
      const res = this.drawLayer({ ...bg.layer, effects: [] }, T.tmp, T.tmp2, splitPx);
      if (res) {
        this.blendOnto(comp, res, T.compB, 'normal', 1);
        this.copy(T.compB, comp);
      }
      return;
    }
    // Gaussian blur pyramid (bg.blur 100 = sigma 15% of the height).
    const res = this.drawLayer({ ...bg.layer, effects: [] }, T.tmp, T.tmp2, splitPx);
    if (!res) return;
    const b = this.blur(res, (bg.blur / 100) * 0.15 * res.h);
    this.blendOnto(comp, b, T.compB, 'normal', 1);
    this.release(b);
    this.copy(T.compB, comp);
  }

  private copy(from: Target, to: Target) {
    this.runPass('sys', 'copy', from, null, to, {});
  }

  /**
   * Composite a frame. `toScreen` draws to the canvas (preview); otherwise the
   * result stays in the read-back buffer for readPixels().
   */
  draw(frame: FrameDesc, toScreen = true) {
    const gl = this.gl;
    if (this.lost) return;
    const W = this.canvas.width;
    const splitPx = this.bypass ? 1e9 : this.split >= 0 ? this.split * W : -1;
    const T = this.targets;

    const comp = this.composite(frame, splitPx, this.transparent ? [0, 0, 0, 0] : [this.bg[0], this.bg[1], this.bg[2], 1]);
    this.trimPool();

    // Finish: vignette + grain, to the screen or the read-back buffer.
    this.bindTarget(toScreen ? null : T.out);
    gl.disable(gl.BLEND);
    const F = this.finalP;
    gl.useProgram(F.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, comp.tex);
    gl.uniform1i(F.u.uComp, 0);
    gl.uniform1f(F.u.uVig, this.finish.vignette);
    gl.uniform1f(F.u.uVigSize, this.finish.vignetteSize);
    // ffmpeg noise: uniform ±strength/2 on 8-bit limited-range luma.
    gl.uniform1f(F.u.uGrain, this.finish.noise / 219);
    gl.uniform1f(F.u.uSeed, Math.random() * 1000);
    gl.uniform1f(F.u.uSplit, splitPx);
    gl.uniform1i(F.u.uFlipY, toScreen ? 0 : 1);
    gl.uniform1i(F.u.uAlphaOut, this.alphaOut ? 1 : 0);
    gl.uniform1i(F.u.uOverlay, toScreen ? Renderer.overlay.mode : 0);
    gl.uniform1f(F.u.uZebra, Renderer.overlay.zebra);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.drawn++;
    this.lastComp = comp;
    this.lastSplit = splitPx;
    if (toScreen) Renderer.afterScreenDraw?.(this);
  }

  // ------------------------------------------------------------ scopes (viewer only)

  /** Exposure overlay drawn on the player only (never in exports): 0 none, 1 false color, 2 zebra. */
  static overlay = { mode: 0, zebra: 0.95 };
  /** Called after each preview frame reaches the screen (the scopes module hooks in here). */
  static afterScreenDraw: ((r: Renderer) => void) | null = null;
  private lastComp: Target | null = null;
  private lastSplit = -1;
  private scopeRead: { pbo: WebGLBuffer; sync: WebGLSync | null; w: number; h: number } | null = null;

  /**
   * Start an asynchronous read-back of the last composed frame at w x h (the
   * finished picture without the exposure overlay), so scopes never stall
   * playback. Returns false while one is still in flight.
   */
  requestScope(w: number, h: number): boolean {
    const gl = this.gl;
    if (!this.lastComp) return false;
    if (this.scopeRead?.sync) return false;
    w = Math.max(2, Math.round(w)); h = Math.max(2, Math.round(h));
    const t = this.acquire(w, h);
    this.bindTarget(t);
    gl.disable(gl.BLEND);
    const F = this.finalP;
    gl.useProgram(F.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lastComp.tex);
    gl.uniform1i(F.u.uComp, 0);
    gl.uniform1f(F.u.uVig, this.finish.vignette);
    gl.uniform1f(F.u.uVigSize, this.finish.vignetteSize);
    gl.uniform1f(F.u.uGrain, 0);
    gl.uniform1f(F.u.uSeed, 0);
    gl.uniform1f(F.u.uSplit, this.lastSplit < 0 ? -1 : this.lastSplit * (w / this.canvas.width));
    gl.uniform1i(F.u.uFlipY, 1);
    gl.uniform1i(F.u.uOverlay, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!this.scopeRead) this.scopeRead = { pbo: gl.createBuffer()!, sync: null, w, h };
    const sr = this.scopeRead;
    sr.w = w; sr.h = h;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sr.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    sr.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this.release(t);
    return true;
  }

  /** The read-back started by requestScope once the GPU has it (RGBA, top row first), else null. */
  pollScope(): { data: Uint8Array; w: number; h: number } | null {
    const gl = this.gl;
    const sr = this.scopeRead;
    if (!sr?.sync) return null;
    const st = gl.clientWaitSync(sr.sync, 0, 0);
    if (st !== gl.ALREADY_SIGNALED && st !== gl.CONDITION_SATISFIED) return null;
    gl.deleteSync(sr.sync);
    sr.sync = null;
    const data = new Uint8Array(sr.w * sr.h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sr.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return { data, w: sr.w, h: sr.h };
  }

  /** Background + every item of a frame onto compA/compB; returns the one holding the result. */
  private composite(frame: FrameDesc, splitPx: number, clearColor: [number, number, number, number]): Target {
    const T = this.targets;
    let comp = T.compA, next = T.compB;
    this.clear(comp, ...clearColor);
    if (frame.bg) this.drawBackground(frame.bg, comp, splitPx);

    for (const item of frame.items) {
      if (item.type === 'layer') {
        const l = item.layer;
        if (l.opacity <= 0) continue;
        const res = this.drawLayer(l, T.layerA, T.tmp, splitPx);
        if (!res) continue;
        this.blendOnto(comp, res, next, l.blend, l.opacity);
        [comp, next] = [next, comp];
      } else if (item.type === 'transition') {
        let a = item.from ? this.drawLayer(item.from, T.layerA, T.tmp, splitPx) : null;
        if (!a) { this.clear(T.layerA); a = T.layerA; }
        let b = item.to ? this.drawLayer(item.to, T.layerB, T.tmp2, splitPx) : null;
        if (!b) { this.clear(T.layerB); b = T.layerB; }
        const out = this.transition(item, a, b, splitPx);
        // Opacity of the pair follows the incoming clip's opacity near the end and the outgoing's at the start.
        this.blendOnto(comp, out, next, item.blend ?? 'normal', item.opacity ?? 1);
        [comp, next] = [next, comp];
      } else if (item.type === 'filter') {
        const lut = this.clipLuts.get(item.lut), P = this.pass('sys', 'filter');
        if (!lut || !P) continue;
        const gl = this.gl;
        gl.useProgram(P.p);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_3D, lut.tex);
        gl.uniform1i(P.u.uCube, 3);
        this.runPass('sys', 'filter', comp, null, next, { params: [splitPx], intensity: item.intensity });
        [comp, next] = [next, comp];
      } else {
        if (this.runEffect(item.pass, comp, next, comp.h)) [comp, next] = [next, comp];
      }
    }
    return comp;
  }

  /** Pixels of the last draw(frame, false), RGBA, top row first. */
  readPixels(out?: Uint8Array): Uint8Array {
    const gl = this.gl;
    const { w, h } = this.targets.out;
    const buf = out && out.length === w * h * 4 ? out : new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets.out.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return buf;
  }

  // ------------------------------------------------------------ asynchronous read-back (export)

  /** Read-backs on their way from the GPU, oldest first, and buffers to reuse. */
  private reads: { busy: { pbo: WebGLBuffer; sync: WebGLSync }[]; free: WebGLBuffer[] } | null = null;

  /** Start reading the last draw(frame, false) back in the encoder's layout; takeRead hands it over later. */
  startRead(o: ReadLayout) {
    const gl = this.gl;
    const cols = o.nv12 ? o.w / 2 : o.w, rows = o.nv12 ? Math.ceil(o.h * 0.75) : o.h;
    let from = this.targets.out, pack: Target | null = null;
    if (o.nv12 || o.w !== from.w || o.h !== from.h) {
      pack = this.acquire(cols, rows);
      const P = this.program1('pack', PACK_FRAG);
      this.bindTarget(pack);
      gl.disable(gl.BLEND);
      gl.useProgram(P.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform1i(P.u.uPic, 0);
      gl.uniform2i(P.u.uOut, o.w, o.h);
      gl.uniform2i(P.u.uAt, o.x, o.y);
      gl.uniform1i(P.u.uCols, cols);
      gl.uniform1i(P.u.uNv12, o.nv12 ? 1 : 0);
      gl.uniform4fv(P.u.uBar, o.bar);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      from = pack;
    }
    const bytes = cols * rows * 4;
    const R = (this.reads ??= { busy: [], free: [] });
    const pbo = R.free.pop() ?? gl.createBuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, from.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.release(pack);
    R.busy.push({ pbo, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)! });
    gl.flush();
  }

  /** Read-backs that haven't been taken yet. */
  get readsPending() {
    return this.reads?.busy.length ?? 0;
  }

  /** Copy the oldest read-back into `out` if the GPU has finished it (returns false if not yet). */
  takeRead(out: Uint8Array): boolean {
    const gl = this.gl, R = this.reads;
    if (!R?.busy.length) return false;
    const { pbo, sync } = R.busy[0];
    const st = gl.clientWaitSync(sync, 0, 0);
    if (st !== gl.ALREADY_SIGNALED && st !== gl.CONDITION_SATISFIED) return false;
    R.busy.shift();
    gl.deleteSync(sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    R.free.push(pbo);
    return true;
  }

  dispose() {
    this.disposed = true;
    const ext = this.gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  }
}
