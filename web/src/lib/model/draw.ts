// Draws a loaded model with plain WebGL2 in the Renderer's own context: depth,
// 4x antialiasing, materials, flying pieces. model3d.ts decides what and when.

import { MODEL_MORE, type ModelLook, type Place3 } from '../project';
import type { Renderer } from '../renderer';
import type { ModelCut } from './chunks';
import type { ModelMesh } from './glb';

/** What the worker hands over: the mesh with its pictures decoded. */
export type Model = Omit<ModelMesh, 'images'> & { bitmaps: (ImageBitmap | null)[]; wraps: [number, number][] };

/** Everything one drawing depends on. */
export interface Shot {
  poses: ModelLook[]; // averaged: more than one is motion blur
  w: number; h: number; // px
  env: string | null; // texture key of what chrome reflects
}

const VERT = `#version 300 es
precision highp float;
precision highp int;
#ifdef WIRE
layout(location = 0) in vec3 aA;
layout(location = 1) in vec3 aB;
layout(location = 2) in vec3 aNor;
uniform vec2 uLine; // half width of a line in clip units
out float vAcross;
#else
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aNor;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec4 aColor;
layout(location = 5) in float aEdge;
out vec2 vUv;
out vec4 vColor;
out float vEdge;
flat out float vWhen; // how far the cracks are when this piece gets its
#endif
layout(location = 4) in uint aPiece;
uniform highp sampler2D uPieces; // three texels a piece: center + bends, random + has a way, way
uniform mat3 uRot;
uniform vec2 uLens;
uniform vec2 uShift;
uniform float uDist;
uniform float uFly;
uniform float uSpin;
uniform float uUnit;
uniform mat3 uBend;
uniform vec3 uHinge;
out vec3 vN;
out vec3 vW;
mat3 turned(vec3 a, float t) {
  a = normalize(a + 1e-4);
  float s = sin(t), k = cos(t), q = 1.0 - k;
  return mat3(q * a.x * a.x + k, q * a.x * a.y + a.z * s, q * a.x * a.z - a.y * s,
              q * a.x * a.y - a.z * s, q * a.y * a.y + k, q * a.y * a.z + a.x * s,
              q * a.x * a.z + a.y * s, q * a.y * a.z - a.x * s, q * a.z * a.z + k);
}
// A piece turns around its own middle and flies away from the model's.
vec3 fly(vec3 p, inout vec3 n) {
  vec4 q = texelFetch(uPieces, ivec2(0, int(aPiece)), 0);
  vec3 c = q.xyz;
  if (q.w > 0.5) { p = uBend * (p - uHinge) + uHinge; c = uBend * (c - uHinge) + uHinge; n = uBend * n; }
  if (uFly == 0.0) return p; // whole: corners stay exactly where they meet
  vec4 r = texelFetch(uPieces, ivec2(1, int(aPiece)), 0);
  vec3 h = r.xyz;
  mat3 B = turned(h - 0.5, uFly * (1.5 + 4.0 * h.x) * uSpin);
  n = B * n;
  vec3 d = r.w > 0.5 ? texelFetch(uPieces, ivec2(2, int(aPiece)), 0).xyz : normalize(c + (h - 0.5) * 0.7 * uUnit + 1e-5);
  return B * (p - c) * (1.0 - 0.12 * min(uFly, 1.0)) + c + d * uFly * uUnit * (0.9 + 2.3 * h.y);
}
const float NEAR = 0.05, FAR = 60.0;
vec4 project(vec3 w) {
  float z = uDist - w.z; // away from the camera
  return vec4(w.xy * uLens + uShift * z, (z * (FAR + NEAR) - 2.0 * FAR * NEAR) / (FAR - NEAR), z);
}
void main() {
#ifdef WIRE
  int i = gl_VertexID;
  float side = (i == 1 || i == 2 || i == 4) ? 1.0 : -1.0;
  bool far = i == 2 || i == 4 || i == 5;
  vec3 n = aNor, n2 = aNor;
  vec3 a = uRot * fly(aA, n), b = uRot * fly(aB, n2);
  vN = uRot * n;
  vW = far ? b : a;
  vec4 pa = project(a), pb = project(b);
  if (min(pa.w, pb.w) < 2.0 * NEAR) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 d = (pb.xy / pb.w - pa.xy / pa.w) / uLine;
  d = length(d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0);
  vec4 p = far ? pb : pa;
  p.xy += vec2(-d.y, d.x) * side * uLine * p.w;
  vAcross = side;
  gl_Position = p;
#else
  vec3 n = aNor.xyz;
  vW = uRot * fly(aPos, n);
  vN = uRot * n;
  vUv = aUv;
  vColor = aColor;
  vEdge = aEdge;
  vWhen = texelFetch(uPieces, ivec2(1, int(aPiece)), 0).z;
  gl_Position = project(vW);
#endif
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec3 vN;
in vec3 vW;
out vec4 outColor;
uniform float uDist;
uniform float uFly;
uniform float uLight;
uniform bool uHdr;
#ifdef WIRE
in float vAcross;
void main() {
  if (uDist - vW.z < uDist * 0.16) discard;
  float f = dot(normalize(vN + 1e-6), normalize(vec3(0.0, 0.0, uDist) - vW));
  // Lines on the far side stay visible but faint, so the shape reads.
  float a = mix(0.10, 0.85, smoothstep(-0.15, 0.35, f));
  vec3 c = mix(vec3(0.30, 0.62, 1.0), vec3(0.86, 0.96, 1.0), smoothstep(0.0, 1.0, f)) * uLight;
  c *= uHdr ? 1.5 : 1.0;
  outColor = vec4((uHdr ? c : min(c, 1.0)) * a, a);
}
#else
in vec2 vUv;
in vec4 vColor;
in float vEdge;
flat in float vWhen;
uniform bool uDark; // the dark studio
uniform float uTurn;
uniform vec4 uClay; // its color, a = given
uniform vec3 uKey;
uniform vec3 uKeyAt;
uniform float uCracks;
uniform float uCrackWidth;
uniform vec3 uCrackColor;
uniform vec3 uInner; // color times amount
uniform vec3 uInnerTint;
uniform vec3 uInnerAt;
uniform int uMaterial; // 0 original, 1 chrome, 2 xray, 3 clay
uniform sampler2D uTex;
uniform bool uHasTex;
uniform int uAlpha; // 0 solid, 1 cut out, 2 see-through
uniform float uCutoff;
uniform sampler2D uEnv;
uniform bool uHasEnv;
uniform vec2 uEnvTexel;

float glow(vec3 d, vec3 c, float a, float b) { return smoothstep(a, b, dot(d, normalize(c))); }
// A dark studio: warm softbox right, blue one left, white light above, a bright line around, warm glow behind.
vec3 studio(vec3 d) {
  float s = 0.75 + uTurn;
  vec3 c = uDark ? vec3(0.015, 0.018, 0.025) + 0.06 * max(d.y, 0.0) : vec3(0.03, 0.034, 0.045) + vec3(0.17, 0.19, 0.23) * smoothstep(-0.35, 1.0, d.y);
  c += vec3(1.0, 0.45, 0.14) * 1.9 * glow(d, vec3(cos(s) * 1.2, 0.35, sin(s) * 0.8 + 0.2), 0.62, 0.97);
  c += vec3(0.25, 0.6, 1.0) * (uDark ? 1.0 : 1.1) * glow(d, vec3(-1.2, 0.5, 0.5), 0.66, 0.98);
  c += vec3(1.7) * glow(d, vec3(0.1, 1.3, 0.55), 0.80, 0.97);
  c += vec3(1.0, 0.8, 0.6) * 2.0 * smoothstep(0.06, 0.0, abs(d.y - 0.05 - 0.25 * sin(d.x * 3.0 + s))) * smoothstep(-0.2, 0.6, d.z);
  c += vec3(1.0, 0.4, 0.1) * 0.9 * pow(max(-d.z, 0.0), 2.0);
  return c;
}
// The picture wrapped around the model like a mirror ball sees it, a little soft.
vec3 pictured(vec3 r) {
  if (uTurn != 0.0) { float s = sin(uTurn), k = cos(uTurn); r.xz = vec2(k * r.x - s * r.z, s * r.x + k * r.z); }
  vec2 q = r.xy / (2.0 * sqrt(max(r.x * r.x + r.y * r.y + (r.z + 1.0) * (r.z + 1.0), 1e-4)));
  vec2 uv = q + 0.5;
  vec3 c = texture(uEnv, uv).rgb * 2.0;
  for (int i = 0; i < 8; i++) { float a = float(i) * 0.7854; c += texture(uEnv, uv + vec2(cos(a), sin(a)) * uEnvTexel * 3.0).rgb; }
  c *= 0.1;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c * (0.75 + 1.1 * smoothstep(0.55, 1.0, l));
}
float spark(vec3 n, vec3 v, vec3 l, float p) { return pow(max(dot(n, normalize(normalize(l) + v)), 0.0), p); }
vec3 keyed(vec3 n) { return uKey * 2.2 * pow(max(dot(n, uKeyAt), 0.0), 1.2); }
vec3 linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 encoded(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// Light inside the model: seen on what lies behind its middle, on the inside of the shell, and on the pieces as they part.
vec3 shone(vec3 c, vec3 n, bool back) {
  if (uInner == vec3(0.0)) return c;
  float in_ = smoothstep(0.332, 0.0395, vW.z - uInnerAt.z) * (1.0 - smoothstep(0.0, 0.25, uFly)) + (back ? 0.55 * exp(-uFly * 1.6) : 0.0);
  return c + uInner * in_ * 2.9;
}
vec3 cracked(vec3 c, vec3 n) {
  if (uCracks > 0.0) {
    float e = abs(vEdge), w = (0.00316 + 0.01738 * uCracks) * uCrackWidth;
    float g = smoothstep(w, 0.0, e) * step(0.001, uCracks) * smoothstep(vWhen, vWhen + 0.15, uCracks * 1.2);
    c = mix(c, uCrackColor * 3.6, g * exp(-uFly * 1.2));
    c += pow(uCrackColor, vec3(2.5)) * exp(-e * 43.0 / max(uCrackWidth, 0.01)) * uCracks * 0.32 * exp(-uFly);
  }
  if (uFly > 0.0) c += uInner * uInnerTint * pow(max(dot(n, normalize(uInnerAt - vW + vec3(0.0, 0.0, 0.474))), 0.0), 3.0) * smoothstep(0.0, 0.3, uFly) * 0.75;
  return c;
}
/** Without hdr, light above 1 bends into the top of the range instead of being cut. */
vec3 finish(vec3 c) {
  if (uHdr) return min(c, 20.0);
  vec3 over = max(c - 0.75, 0.0);
  return min(c, 0.75) + 0.25 * (1.0 - exp(-over * 2.2));
}

void main() {
  if (uDist - vW.z < uDist * (uDark ? 0.173 : 0.16)) discard; // right in front of the lens
  vec4 paint = vColor * vec4(1.0);
  paint.rgb = linear(paint.rgb);
  if (uHasTex) paint *= texture(uTex, vUv);
  if (uAlpha == 1 && paint.a < uCutoff) discard;
  float alpha = uAlpha == 2 && uMaterial == 0 ? paint.a : 1.0;

  vec3 v = uDark ? vec3(0.0, 0.0, 1.0) : normalize(vec3(0.0, 0.0, uDist) - vW);
  vec3 n = dot(vN, vN) > 1e-8 ? normalize(vN) : normalize(cross(dFdx(vW), dFdy(vW)));
  float nv = dot(n, v);
  float back = smoothstep(0.02, -0.25, nv); // the inside of a shell
  bool inside = nv < 0.0;
  if (inside) { n = -n; nv = -nv; }
  float edge = pow(1.0 - nv, 4.0);
  float deep = mix(smoothstep(-1.0, 0.45, vW.z), 1.0, min(uFly * 2.0, 1.0)); // the far side falls into shadow
  float open = min(uFly * 2.0, 1.0);
  vec3 c;
  if (uMaterial == 1) {
    vec3 r = reflect(-v, n);
    if (uHasEnv) c = mix(pictured(r), studio(r), 0.12) * mix(vec3(0.86, 0.88, 0.92), vec3(1.15), edge);
    else {
      c = studio(r) * mix(vec3(0.82, 0.85, 0.9), vec3(1.0), edge);
      c *= mix(vec3(1.0), 0.6 + 0.6 * cos(6.283 * (nv * 2.2 + 0.23 + uTurn * 0.3 + vec3(0.0, 0.33, 0.67))), 0.16);
    }
    if (uDark) c *= mix(smoothstep(-0.711, 0.395, vW.z), 1.0, open);
    else {
      c *= mix(0.25, 1.0, deep);
      // Points of light: well above white, hdr keeps them for glows.
      c += vec3(1.0, 0.97, 0.92) * 3.2 * spark(n, v, vec3(0.15, 1.0, 0.75), 420.0) + vec3(1.0, 0.72, 0.42) * 2.2 * spark(n, v, vec3(1.0, 0.35, 0.6), 260.0);
      c *= 1.0 - 0.55 * back;
    }
    c *= uLight;
  } else if (uMaterial == 2) {
    float f = pow(1.0 - nv, 1.8);
    c = uDark ? vec3(pow(1.0 - nv, 1.6) * 0.22 + 0.012) * uLight : mix(vec3(0.10, 0.36, 0.85), vec3(0.72, 0.92, 1.0), f) * (f * 0.50 + 0.012) * uLight;
    if (!uHdr) c = min(c, 1.0);
    outColor = vec4(c, clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0));
    return;
  } else if (uDark) {
    // One lamp, no light from around.
    vec3 base = uMaterial == 3 ? (uClay.a > 0.0 ? uClay.rgb : vec3(0.80, 0.74, 0.64)) : encoded(paint.rgb);
    c = base * (max(dot(n, normalize(vec3(-0.5, 0.7, 0.6))), 0.0) * 1.05 + 0.03) + keyed(n);
    c *= (mix(smoothstep(-0.632, 0.356, vW.z), 1.0, open) * 0.9 + 0.1) * uLight;
  } else {
    vec3 base = uMaterial == 3 ? (uClay.a > 0.0 ? linear(uClay.rgb) : vec3(0.56, 0.47, 0.40)) : paint.rgb;
    float key = max(dot(n, normalize(vec3(-0.5, 0.7, 0.65))), 0.0), fill = max(dot(n, normalize(vec3(0.9, 0.05, 0.5))), 0.0);
    vec3 light = vec3(1.0, 0.97, 0.92) * key * 1.15 + vec3(0.62, 0.74, 1.0) * fill * 0.22 + mix(vec3(0.05, 0.045, 0.045), vec3(0.16, 0.18, 0.22), n.y * 0.5 + 0.5);
    c = base * light * mix(0.45, 1.0, deep) * (1.0 - 0.45 * back);
    c += vec3(0.75, 0.85, 1.0) * pow(1.0 - nv, 3.0) * max(dot(n, normalize(vec3(0.6, 0.5, -0.6))), 0.0) * 0.55;
    if (uMaterial == 0) c += vec3(1.0, 0.97, 0.92) * (0.04 + 0.3 * edge) * (spark(n, v, vec3(-0.5, 0.7, 0.65), 48.0) * 2.2);
    c = encoded(c * uLight) + keyed(n) * uLight * mix(0.45, 1.0, deep);
  }
  c = finish(cracked(shone(c, n, inside), n));
  outColor = vec4(c * alpha, alpha);
}
#endif`;

const QUAD_VERT = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;
const ADD_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uShare;
out vec4 outColor;
void main() { outColor = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0) * uShare; }`;

interface Prog { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }
/** A model on the graphics card, whole or cut with one seed. */
interface Shape { model: Model; cut: ModelCut | null; vao: WebGLVertexArrayObject; wire: WebGLVertexArrayObject | null; buffers: WebGLBuffer[]; pieces: WebGLTexture; used: number }
interface Skin { textures: (WebGLTexture | null)[]; used: number }
interface Surface { fbo: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer; w: number; h: number; hf: boolean }

const MATERIAL: Record<string, number> = { original: 0, chrome: 1, xray: 2, clay: 3 };
const IDLE = 400; // draws a shape stays on the card unused

/** One Renderer's models on the graphics card. */
export class ModelPainter {
  private solid: Prog | null = null;
  private wire: Prog | null = null;
  private add: Prog | null = null;
  private shapes: Shape[] = [];
  private skins = new Map<Model, Skin>();
  private surface: Surface | null = null;
  private parts: { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number }[] | null = null;
  private float: boolean;
  private clock = 0;
  /** What each texture key holds, to skip drawing the same picture again. */
  readonly drawn = new Map<string, string>();

  constructor(private r: Renderer) {
    this.float = !!r.gl.getExtension('EXT_color_buffer_float');
  }

  private program(define: string, vert = VERT, frag = FRAG): Prog {
    const gl = this.r.gl, p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src.replace('#version 300 es', `#version 300 es\n${define}`));
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) || 'link error');
    const u: Prog['u'] = {}, n = (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number) || 0;
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i)!.name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }

  /** The buffers for a model and cut. A cut shape also draws the whole model, so one is enough. */
  private shapeOf(model: Model, cut: ModelCut | null): Shape {
    const gl = this.r.gl;
    let s = this.shapes.find((x) => x.model === model && x.cut === cut);
    if (!s) {
      if (cut) this.drop((x) => x.model === model && !x.cut);
      const buffers: WebGLBuffer[] = [];
      const own = model.positions.length / 3, extra = cut?.extra ?? new Uint32Array(0);
      const attribute = <T extends Float32Array | Int16Array | Uint8Array | Uint16Array>(at: number, data: T, n: number, type: number, normalized: boolean, copies: boolean) => {
        const b = gl.createBuffer()!, size = data.BYTES_PER_ELEMENT;
        buffers.push(b);
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        if (copies && extra.length) {
          const more = new (data.constructor as new (n: number) => T)(extra.length * n);
          for (let i = 0; i < extra.length; i++) for (let k = 0; k < n; k++) more[i * n + k] = data[extra[i] * n + k];
          gl.bufferData(gl.ARRAY_BUFFER, data.byteLength + more.byteLength, gl.STATIC_DRAW);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
          gl.bufferSubData(gl.ARRAY_BUFFER, own * n * size, more);
        } else gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(at);
        if (type === gl.UNSIGNED_SHORT) gl.vertexAttribIPointer(at, n, type, 0, 0);
        else gl.vertexAttribPointer(at, n, type, normalized, 0, 0);
      };
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      attribute(0, model.positions, 3, gl.FLOAT, false, true);
      attribute(1, model.normals, 4, gl.SHORT, true, true);
      attribute(2, model.uvs, 2, gl.FLOAT, false, true);
      attribute(3, model.colors, 4, gl.UNSIGNED_BYTE, true, true);
      attribute(4, cut?.piece ?? new Uint16Array(own), 1, gl.UNSIGNED_SHORT, false, false);
      if (cut) attribute(5, cut.edge, 1, gl.FLOAT, false, false);
      const ib = gl.createBuffer()!;
      buffers.push(ib);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cut?.indices ?? model.indices, gl.STATIC_DRAW);
      let wire: WebGLVertexArrayObject | null = null;
      if (cut) {
        wire = gl.createVertexArray()!;
        gl.bindVertexArray(wire);
        const b = gl.createBuffer()!;
        buffers.push(b);
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, cut.wire.lines, gl.STATIC_DRAW);
        for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12); gl.vertexAttribDivisor(i, 1); }
        attribute(4, cut.wire.piece, 1, gl.UNSIGNED_SHORT, false, false);
        gl.vertexAttribDivisor(4, 1);
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      const pieces = this.texture(gl.NEAREST);
      this.unpack();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 3, cut?.pieces ?? 1, 0, gl.RGBA, gl.FLOAT, cut?.data ?? new Float32Array(12));
      s = { model, cut, vao, wire, buffers, pieces, used: 0 };
      this.shapes.push(s);
    }
    s.used = this.clock;
    return s;
  }

  private drop(which: (s: Shape) => boolean) {
    const gl = this.r.gl;
    this.shapes = this.shapes.filter((s) => {
      if (!which(s)) return true;
      gl.deleteVertexArray(s.vao);
      if (s.wire) gl.deleteVertexArray(s.wire);
      for (const b of s.buffers) gl.deleteBuffer(b);
      gl.deleteTexture(s.pieces);
      return false;
    });
  }

  private texture(filter: number): WebGLTexture {
    const gl = this.r.gl, t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  }

  private unpack() {
    const gl = this.r.gl;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  /** The model's own pictures. */
  private skinOf(model: Model): Skin {
    const gl = this.r.gl;
    let s = this.skins.get(model);
    if (!s) {
      this.unpack();
      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      s = {
        used: 0,
        textures: model.bitmaps.map((b, i) => {
          if (!b || Math.max(b.width, b.height) > max) return null;
          const t = this.texture(gl.LINEAR);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, b);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          const wrap = (v: number) => (v === gl.CLAMP_TO_EDGE || v === gl.MIRRORED_REPEAT ? v : gl.REPEAT);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(model.wraps[i][0]));
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(model.wraps[i][1]));
          return t;
        }),
      };
      this.skins.set(model, s);
    }
    s.used = this.clock;
    return s;
  }

  /** The antialiased color and depth the model is drawn on. */
  private surfaceOf(w: number, h: number, hf: boolean): Surface {
    const gl = this.r.gl;
    let s = this.surface;
    if (s && s.w === w && s.h === h && s.hf === hf) return s;
    if (s) { gl.deleteRenderbuffer(s.color); gl.deleteRenderbuffer(s.depth); }
    const fbo = s?.fbo ?? gl.createFramebuffer()!, format = hf ? gl.RGBA16F : gl.RGBA8;
    const most = (gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as Int32Array | null)?.[0] ?? 0, samples = Math.min(4, most);
    const buffer = (f: number, at: number) => {
      const b = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, f, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, b);
      return b;
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    s = { fbo, color: buffer(format, gl.COLOR_ATTACHMENT0), depth: buffer(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT), w, h, hf };
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.surface = s;
    return s;
  }

  /** Half float textures for a blurred frame: one moment, and the sum of them. */
  private partsOf(w: number, h: number) {
    const gl = this.r.gl;
    let p = this.parts;
    if (p && p[0].w === w && p[0].h === h) return p;
    for (const o of p ?? []) { gl.deleteTexture(o.tex); gl.deleteFramebuffer(o.fbo); }
    p = this.parts = [0, 1].map(() => {
      const tex = this.texture(gl.NEAREST), fbo = gl.createFramebuffer()!;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fbo, tex, w, h };
    });
    return p;
  }

  /** Draw a model into the Renderer's texture `key` (premultiplied, clear around it). */
  draw(key: string, model: Model, cut: ModelCut | null, shot: Shot) {
    const { r } = this, { w, h, poses } = shot, gl = r.gl;
    this.clock++;
    const shape = this.shapeOf(model, cut);
    if (poses.length > 1 && this.float) {
      const [part, sum] = this.partsOf(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, sum.fbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const pose of poses) {
        this.pose(shape, pose, shot, part.fbo, true, r.isHdr);
        this.copy(part.tex, sum.fbo, w, h, 1 / poses.length, true);
      }
      r.renderTo(key, w, h, (_, t) => this.copy(sum.tex, t.fbo, w, h, 1, false));
    } else r.renderTo(key, w, h, (_, t) => this.pose(shape, poses[0], shot, t.fbo, t.hdr, t.hdr));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Models nobody drew for a while leave the card.
    this.drop((s) => this.clock - s.used > IDLE);
    for (const [m, s] of this.skins) if (this.clock - s.used > IDLE) { for (const t of s.textures) if (t) gl.deleteTexture(t); this.skins.delete(m); }
  }

  /** One pose, antialiased, into a framebuffer of the same format. */
  private pose(shape: Shape, look: ModelLook, shot: Shot, to: WebGLFramebuffer, hf: boolean, hdr: boolean) {
    const gl = this.r.gl, { w, h } = shot, surface = this.surfaceOf(w, h, hf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, surface.fbo);
    gl.viewport(0, 0, w, h);
    this.paint(shape, look, shot, hdr);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, surface.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
  }

  private copy(tex: WebGLTexture, to: WebGLFramebuffer, w: number, h: number, share: number, onto: boolean) {
    const gl = this.r.gl, P = (this.add ??= this.program('', QUAD_VERT, ADD_FRAG));
    gl.bindFramebuffer(gl.FRAMEBUFFER, to);
    gl.viewport(0, 0, w, h);
    gl.useProgram(P.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(P.u.uTex, 0);
    gl.uniform1f(P.u.uShare, share);
    if (onto) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }

  /** The optional light: studio, key, cracks and the light inside. */
  private lights(u: Prog['u'], look: ModelLook, shape: Shape) {
    const gl = this.r.gl, l = { ...MODEL_MORE, ...look }, key = { ...MODEL_MORE.keyAt, ...look.keyAt }, at = { ...MODEL_MORE.innerAt, ...look.innerAt };
    const color = (to: WebGLUniformLocation | null, hex: string, by = 1) => gl.uniform3fv(to, rgb(hex).map((v) => v * by));
    gl.uniform1i(u.uDark, l.studio === 'dark' ? 1 : 0);
    gl.uniform1f(u.uTurn, (l.envTurn * Math.PI) / 180);
    gl.uniform4fv(u.uClay, l.clayColor ? [...rgb(l.clayColor), 1] : [0, 0, 0, 0]);
    color(u.uKey, l.keyColor, Math.max(0, l.key));
    const kl = Math.hypot(key.x, key.y, key.z) || 1;
    gl.uniform3f(u.uKeyAt, key.x / kl, key.y / kl, key.z / kl);
    gl.uniform1f(u.uCracks, shape.cut ? Math.max(0, l.cracks) : 0);
    gl.uniform1f(u.uCrackWidth, Math.max(0, l.crackWidth));
    color(u.uCrackColor, l.crackColor);
    color(u.uInner, l.innerColor, Math.max(0, l.inner));
    gl.uniform3fv(u.uInnerTint, rgb(l.innerColor).map((v) => v ** 0.8));
    const Q = rotation(look); // the light turns with the model
    gl.uniform3f(u.uInnerAt, Q[0] * at.x + Q[3] * at.y + Q[6] * at.z, Q[1] * at.x + Q[4] * at.y + Q[7] * at.z, Q[2] * at.x + Q[5] * at.y + Q[8] * at.z);
  }

  /** One pose onto the bound surface. */
  private paint(shape: Shape, look: ModelLook, shot: Shot, hdr: boolean) {
    const gl = this.r.gl, { w, h } = shot, { model } = shape;
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const wire = look.material === 'wire';
    if (wire && !shape.wire) return; // its lines are still being made
    const P = wire ? (this.wire ??= this.program('#define WIRE')) : (this.solid ??= this.program('')), u = P.u;
    gl.useProgram(P.p);
    const f = 1 / Math.tan((Math.min(170, Math.max(1, look.fov)) * Math.PI) / 360), s = Math.min(w, h);
    gl.uniform2f(u.uLens, (f * s) / w, (f * s) / h);
    gl.uniform2f(u.uShift, (look.shiftX ?? 0) * 2, (look.shiftY ?? 0) * -2);
    gl.uniformMatrix3fv(u.uRot, false, rotation(look));
    gl.uniform1f(u.uDist, Math.max(0.1, look.dist));
    gl.uniform1f(u.uFly, shape.cut ? Math.max(0, look.break) : 0);
    gl.uniform1f(u.uSpin, look.spin);
    gl.uniform1f(u.uUnit, shape.cut?.unit ?? 1);
    gl.uniformMatrix3fv(u.uBend, false, around({ ...MODEL_MORE.bendAxis, ...look.bendAxis }, look.bend ?? 0));
    const hinge = { ...MODEL_MORE.bendAt, ...look.bendAt };
    gl.uniform3f(u.uHinge, hinge.x, hinge.y, hinge.z);
    gl.uniform1f(u.uLight, Math.max(0, look.light) / 100);
    gl.uniform1i(u.uHdr, hdr ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, shape.pieces);
    gl.uniform1i(u.uPieces, 2);
    if (wire) {
      gl.uniform2f(u.uLine, (0.0011 * s * 2) / w, (0.0011 * s * 2) / h);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(shape.wire);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, shape.cut!.wire.piece.length);
    } else {
      const m = MATERIAL[look.material] ?? 0, xray = m === 2, env = m === 1 && shot.env ? this.r.textureOf(shot.env) : null;
      gl.uniform1i(u.uMaterial, m);
      this.lights(u, look, shape);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, env?.tex ?? null);
      gl.uniform1i(u.uEnv, 1);
      gl.uniform1i(u.uHasEnv, env ? 1 : 0);
      if (env) gl.uniform2f(u.uEnvTexel, 1 / Math.max(64, Math.min(640, env.w)), 1 / Math.max(64, Math.min(640, env.h)));
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.uTex, 0);
      const skin = this.skinOf(model);
      gl.bindVertexArray(shape.vao);
      if (xray) {
        // Every layer adds light; alpha fills up towards 1.
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else gl.enable(gl.DEPTH_TEST);
      for (const g of model.groups) {
        const tex = g.image >= 0 ? skin.textures[g.image] : null;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(u.uHasTex, tex ? 1 : 0);
        gl.uniform1i(u.uAlpha, g.alpha === 'mask' ? 1 : g.alpha === 'blend' ? 2 : 0);
        gl.uniform1f(u.uCutoff, g.cutoff);
        if (g.alpha === 'blend' && m === 0) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
        gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, g.start * 4);
      }
    }
    // Leave the context as the Renderer expects it.
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
  }
}

const rgb = (hex: string): number[] => { const n = parseInt(hex.slice(1, 7), 16) || 0; return [n >> 16, (n >> 8) & 255, n & 255].map((v) => v / 255); };

/** Turning by `deg` around an axis, column by column. */
export function around(a: Place3, deg: number): Float32Array {
  const l = Math.hypot(a.x, a.y, a.z), t = (deg * Math.PI) / 180;
  if (!l || !t) return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const [x, y, z] = [a.x / l, a.y / l, a.z / l], s = Math.sin(t), k = Math.cos(t), q = 1 - k;
  return new Float32Array([q * x * x + k, q * x * y + z * s, q * x * z - y * s, q * x * y - z * s, q * y * y + k, q * y * z + x * s, q * x * z + y * s, q * y * z - x * s, q * z * z + k]);
}

/** Yaw first, then pitch, then roll (clockwise), column by column. y up, the camera looks from +z. */
export function rotation(l: Pick<ModelLook, 'yaw' | 'pitch' | 'roll'>): Float32Array {
  const [y, p, r] = [l.yaw, l.pitch, -l.roll].map((d) => (d * Math.PI) / 180);
  const cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p), cr = Math.cos(r), sr = Math.sin(r);
  // Rows of pitch * yaw, then roll mixes the first two.
  const a = [cy, 0, sy], b = [sp * sy, cp, -sp * cy], c = [-cp * sy, sp, cp * cy];
  const x = a.map((v, i) => cr * v - sr * b[i]), z = a.map((v, i) => sr * v + cr * b[i]);
  return new Float32Array([x[0], z[0], c[0], x[1], z[1], c[1], x[2], z[2], c[2]]);
}
