// WebGL2 compositor for the preview. Mirrors the ffmpeg export:
//   background -> each layer (sharpen + grade LUT if graded, flip, rotate,
//   opacity) blended bottom to top -> vignette -> grain.

import { Lut3D } from './lut';
import type { Box } from './project';
import { VIGNETTE_GLSL } from '../../../shared/vignette.js';

const LAYER_VERT = `#version 300 es
uniform mat3 uM; // unit quad (u right, v down) -> clip space
out vec2 vUv;
void main() {
  int i = gl_VertexID;
  vec2 p = vec2((i == 1 || i == 2 || i == 4) ? 1.0 : 0.0, (i == 2 || i == 4 || i == 5) ? 1.0 : 0.0);
  vUv = p;
  gl_Position = vec4((uM * vec3(p, 1.0)).xy, 0.0, 1.0);
}`;

const LAYER_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform sampler3D uLut;
uniform float uLutSize;
uniform vec2 uTexel;
uniform float uSharpen;
uniform bool uGrade;
uniform float uOpacity;
uniform vec2 uFlip;
uniform float uSplit; // grade only right of this x (device px)
const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
void main() {
  vec2 uv = vec2(uFlip.x > 0.5 ? 1.0 - vUv.x : vUv.x, uFlip.y > 0.5 ? vUv.y : 1.0 - vUv.y);
  vec4 s = texture(uTex, uv);
  vec3 c = s.rgb;
  if (uGrade && gl_FragCoord.x >= uSplit) {
    if (uSharpen > 0.0) {
      float w[5] = float[](1.0, 4.0, 6.0, 4.0, 1.0);
      float blur = 0.0;
      for (int j = -2; j <= 2; j++)
        for (int i = -2; i <= 2; i++)
          blur += w[i + 2] * w[j + 2] * dot(texture(uTex, uv + vec2(float(i), float(j)) * uTexel).rgb, LW);
      c = clamp(c + (dot(c, LW) - blur / 256.0) * uSharpen, 0.0, 1.0);
    }
    c = texture(uLut, c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize).rgb;
  }
  outColor = vec4(c, s.a * uOpacity);
}`;

const FINAL_VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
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
${VIGNETTE_GLSL}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture(uComp, vUv).rgb;
  if (gl_FragCoord.x >= uSplit) {
    if (uVig > 0.0) c *= vignetteAt(vec2(vUv.x, 1.0 - vUv.y), uVig, uVigSize);
    if (uGrain > 0.0) c += (hash(gl_FragCoord.xy + uSeed) - 0.5) * uGrain;
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export interface Finish { vignette: number; vignetteSize: number; noise: number; unsharp: number }

export interface DrawLayer {
  key: string; // texture key
  box: Box; // canvas px (project resolution)
  opacity: number; // 0..1
  graded: boolean;
  flipH: boolean;
  flipV: boolean;
}

interface Tex { tex: WebGLTexture; w: number; h: number }

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private layerProg: WebGLProgram;
  private finalProg: WebGLProgram;
  private lu: Record<string, WebGLUniformLocation | null> = {};
  private fu: Record<string, WebGLUniformLocation | null> = {};
  private lutTex: WebGLTexture;
  private lutSize = 2;
  private fbo: WebGLFramebuffer;
  private compTex: WebGLTexture;
  private textures = new Map<string, Tex>();
  private finish: Finish = { vignette: 0, vignetteSize: 0.5, noise: 0, unsharp: 0 };
  private projW = 1920;
  private projH = 1080;
  private bg: [number, number, number] = [0, 0, 0];
  split = -1; // 0..1 of the width, -1 = off
  bypass = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser');
    this.gl = gl;
    this.layerProg = this.program(LAYER_VERT, LAYER_FRAG);
    this.finalProg = this.program(FINAL_VERT, FINAL_FRAG);
    for (const n of ['uM', 'uTex', 'uLut', 'uLutSize', 'uTexel', 'uSharpen', 'uGrade', 'uOpacity', 'uFlip', 'uSplit'])
      this.lu[n] = gl.getUniformLocation(this.layerProg, n);
    for (const n of ['uComp', 'uVig', 'uVigSize', 'uGrain', 'uSeed', 'uSplit'])
      this.fu[n] = gl.getUniformLocation(this.finalProg, n);

    this.lutTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_3D, k, v);
    this.setLut({ size: 2, data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]) });

    this.compTex = this.newTexture();
    this.fbo = gl.createFramebuffer()!;
    this.resize(2, 2);
  }

  private program(vs: string, fs: string) {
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

  private resize(w: number, h: number) {
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    gl.bindTexture(gl.TEXTURE_2D, this.compTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.compTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Project size + preview size (device px). */
  setCanvas(projW: number, projH: number, maxSide: number, background: string) {
    this.projW = projW;
    this.projH = projH;
    const k = Math.min(1, maxSide / Math.max(projW, projH));
    const w = Math.max(2, Math.round(projW * k)), h = Math.max(2, Math.round(projH * k));
    if (this.canvas.width !== w || this.canvas.height !== h) this.resize(w, h);
    const hex = /^#?([0-9a-f]{6})$/i.exec(background)?.[1] ?? '000000';
    this.bg = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  }

  /** Preview px per canvas px. */
  get scale() {
    return this.canvas.width / this.projW;
  }

  setLut(lut: Lut3D) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
    this.lutSize = lut.size;
  }

  setFinish(f: Finish) {
    this.finish = f;
  }

  hasTexture(key: string) {
    return this.textures.has(key);
  }

  /** Upload a frame / image / canvas under `key`. */
  upload(key: string, src: TexImageSource, w: number, h: number) {
    const gl = this.gl;
    let t = this.textures.get(key);
    if (!t) { t = { tex: this.newTexture(), w, h }; this.textures.set(key, t); }
    t.w = w; t.h = h;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  dropTexture(key: string) {
    const t = this.textures.get(key);
    if (t) { this.gl.deleteTexture(t.tex); this.textures.delete(key); }
  }

  textureKeys() {
    return [...this.textures.keys()];
  }

  draw(layers: DrawLayer[]) {
    const gl = this.gl;
    const W = this.canvas.width, H = this.canvas.height;
    const k = this.scale;
    const splitPx = this.bypass ? 1e9 : this.split >= 0 ? this.split * W : -1;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, W, H);
    gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.layerProg);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.uniform1i(this.lu.uLut, 1);
    gl.uniform1f(this.lu.uLutSize, this.lutSize);
    gl.uniform1f(this.lu.uSharpen, this.finish.unsharp);
    gl.uniform1f(this.lu.uSplit, splitPx);
    gl.uniform1i(this.lu.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);

    for (const l of layers) {
      const t = this.textures.get(l.key);
      if (!t || l.opacity <= 0) continue;
      const { cx, cy, w, h } = l.box;
      const a = (l.box.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
      // p = c + R * ((u - .5) w, (v - .5) h) in canvas px (y down), then to clip space.
      const PW = this.projW, PH = this.projH;
      const a1 = (2 * cos * w) / PW, b1 = (-2 * sin * h) / PW, c1 = (2 * (cx - 0.5 * cos * w + 0.5 * sin * h)) / PW - 1;
      const a2 = (-2 * sin * w) / PH, b2 = (-2 * cos * h) / PH, c2 = 1 - (2 * (cy - 0.5 * sin * w - 0.5 * cos * h)) / PH;
      gl.uniformMatrix3fv(this.lu.uM, false, [a1, a2, 0, b1, b2, 0, c1, c2, 1]);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.uniform2f(this.lu.uTexel, 1 / Math.max(1, w * k), 1 / Math.max(1, h * k));
      gl.uniform1i(this.lu.uGrade, l.graded ? 1 : 0);
      gl.uniform1f(this.lu.uOpacity, l.opacity);
      gl.uniform2f(this.lu.uFlip, l.flipH ? 1 : 0, l.flipV ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.finalProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.compTex);
    gl.uniform1i(this.fu.uComp, 0);
    gl.uniform1f(this.fu.uVig, this.finish.vignette);
    gl.uniform1f(this.fu.uVigSize, this.finish.vignetteSize);
    // ffmpeg noise: uniform ±strength/2 on 8-bit limited-range luma.
    gl.uniform1f(this.fu.uGrain, this.finish.noise / 219);
    gl.uniform1f(this.fu.uSeed, Math.random() * 1000);
    gl.uniform1f(this.fu.uSplit, splitPx);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
