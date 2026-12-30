// Custom shaders in the picture: generators, effects and transitions of the
// project's own, what they read (other clips, files, mattes, what is below,
// their last picture), keyframes, float light, motion blur; and the preview, a
// still and the export show the same.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { settled } from './app.mjs';
import { start } from './features-app.mjs';

const W = 320, H = 180;
let a;
before(async () => {
  a = await start({
    make: {
      // Gray level = time: frame n of 60 is n * 4.
      'ramp.mp4': ['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=2', '-vf', "geq=lum='16+N*3.4':cb=128:cr=128", '-c:v', 'libx264', '-qp', '4', '-g', '15', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv'],
      // Every other frame white.
      'blink.mp4': ['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=2', '-vf', "geq=lum='if(mod(N,2),235,16)':cb=128:cr=128", '-c:v', 'libx264', '-qp', '4', '-g', '15', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_range', 'tv'],
      // White left half.
      'half.png': ['-f', 'lavfi', '-i', 'color=black:s=320x180:d=1', '-vf', "geq=lum='if(lt(X,160),255,0)':cb=128:cr=128,format=rgb24", '-frames:v', '1'],
    },
  });
  await a.page.evaluate(({ W, H }) => {
    const q = window.__qveDebug, P = q.project;
    const pics = new Map();
    window.F = {
      /** A project of `clips` ([kind, start, dur, extra, track]) with these shaders; tracks: 0 = top. */
      set(clips, shaders = [], canvas = {}, more = {}) {
        const tracks = ['effect', 'media', 'media', 'media'].map((type, i) => ({ ...P.newTrack(type, P.EMPTY_PROJECT), id: 'T' + i }));
        const made = clips.map(([kind, start, dur, x = {}, track = kind === 'effect' ? 0 : 3], i) => P.newClip(kind, 'T' + track, start, dur, { id: 'c' + i, graded: false, ...x }));
        const p = P.normalizeProject({ ...P.EMPTY_PROJECT, canvas: { ...P.DEFAULT_CANVAS, auto: false, w: W, h: H, fps: 30, ...canvas }, tracks, clips: made, shaders: Object.fromEntries(shaders.map((s) => ['sh:' + s.id, { name: s.id, params: [], ...s, id: 'sh:' + s.id }])), ...more });
        q.engine.pause();
        q.editor.set({ project: p, past: [], future: [], selection: [], time: 0 });
        return p;
      },
      p: () => q.editor.get().project,
      r: null,
      async pictures() { for (const n of ['half.png']) if (!pics.has(n)) { const i = new Image(); i.src = '/media/' + n; await i.decode(); pics.set(n, i); } },
      /** Pixels at t with the export's compositor. `from`: draw every frame from there on first. */
      async draw(t, { from = null, keep = false } = {}) {
        await F.pictures();
        if (!F.r || !keep) { F.r?.dispose(); F.r = new q.renderer.Renderer(document.createElement('canvas')); }
        const r = F.r, p = F.p(), st = { project: p, media: q.editor.get().media, getLut: () => null };
        r.setOutput(p.canvas.w, p.canvas.h, W, H, p.canvas.background);
        r.setTransparent(p.canvas.bgMode === 'transparent');
        const src = { video: () => null, image: (n, rr) => { const k = 'i:' + n, i = pics.get(n); if (!i) return null; if (!rr.hasTexture(k)) rr.upload(k, i, i.naturalWidth, i.naturalHeight); return k; } };
        const times = from !== null ? Array.from({ length: Math.round((t - from) * 30) }, (_, i) => from + i / 30) : q.compose.runupTimes(p, t);
        for (const at of [...times, t]) r.draw(q.compose.composeFrame(at, st, r, src), false);
        const e = r.gl.getError(); if (e) throw new Error('graphics error ' + e);
        return r.readPixels();
      },
      at: (px, x, y) => [...px.slice((Math.floor(y * H) * W + Math.floor(x * W)) * 4, (Math.floor(y * H) * W + Math.floor(x * W)) * 4 + 3)],
      async spot(t, x = 0.5, y = 0.5, o) { return F.at(await F.draw(t, o), x, y); },
      async spots(t, list, o) { const px = await F.draw(t, o); return list.map(([x, y]) => F.at(px, x, y)); },
      async decode(blob) { const b = await createImageBitmap(blob), c = new OffscreenCanvas(b.width, b.height), g = c.getContext('2d'); g.drawImage(b, 0, 0); return g.getImageData(0, 0, b.width, b.height).data; },
      kf: (...k) => k.map(([t, v]) => ({ t, v, ease: 'linear' })),
    };
    window.SH = {
      solid: { id: 'solid', kind: 'generator', params: [{ key: 'c', label: 'Color', type: 'color', def: [1, 0, 0] }], glsl: 'vec4 generate(vec2 uv) { return vec4(u_c, 1.0); }' },
      gain: { id: 'gain', kind: 'effect', params: [{ key: 'k', label: 'Gain', type: 'float', min: 0, max: 8, def: 0.5 }], glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(c.rgb * u_k, c.a); }' },
    };
  }, { W, H });
});
after(() => a?.close());

const run = (fn, arg) => a.page.evaluate(fn, arg);
const near = (got, want, tol = 2, what = '') => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tol), `${what} got ${got}, expected ${want}`);
const solid = (c, x = {}) => ({ effect: { id: 'sh:solid', params: { c_r: c[0], c_g: c[1], c_b: c[2] } }, ...x });

test('a broken shader says where; the frame goes on without it', async () => {
  const r = await run(async () => {
    const { compileShader } = window.__qveDebug.shaderCompile;
    const base = { id: 'sh:x', name: 'x', kind: 'effect', params: [{ key: 'k', label: 'K', type: 'float', def: 1 }], inputs: [{ key: 'pic', label: 'P', from: 'clip' }] };
    const ok = compileShader({ ...base, common: 'float twice(float v) { return v * 2.0; }', buffers: [{ name: 'soft', scale: 0.5, glsl: 'vec4 buffer(vec2 uv) { return src(uv); }' }], glsl: 'vec4 effect(vec2 uv) {\n  return tex(soft, uv) * twice(u_k) + tex(pic, uv) * has_pic;\n}' });
    const main = compileShader({ ...base, common: '\n\n', glsl: 'vec4 effect(vec2 uv) {\n  float a = 1.0;\n  return vec4(nope);\n}' });
    const common = compileShader({ ...base, common: 'float a() { return 1.0; }\nfloat b() { return vec2(1.0); }', glsl: 'vec4 effect(vec2 uv) { return src(uv); }' });
    const buffer = compileShader({ ...base, buffers: [{ name: 'soft', glsl: '\nvec4 buffer(vec2 uv) { retur src(uv); }' }], glsl: 'vec4 effect(vec2 uv) { return src(uv); }' });
    const missing = compileShader({ ...base, glsl: 'vec4 efect(vec2 uv) { return src(uv); }' });
    const own = compileShader({ ...base, glsl: 'float luma(vec3 c) { return c.g; }\nfloat hash12(vec3 p) { return p.x; }\nvec4 effect(vec2 uv) { return vec4(luma(src(uv).rgb) + hash12(uv) + hash12(vec3(uv, 1.0))); }' });
    F.set([['shader', 0, 4, { effect: { id: 'sh:solid', params: { c_r: 0, c_g: 1, c_b: 0 } }, effects: [{ id: 'sh:bad', params: {} }] }]], [SH.solid, { id: 'bad', kind: 'effect', glsl: 'vec4 effect(vec2 uv) { return oops; }' }]);
    const effect = await F.spot(1);
    F.set([['shader', 0, 4, { effect: { id: 'sh:bad', params: {} } }]], [{ id: 'bad', kind: 'generator', glsl: 'nonsense' }], { background: '#0000ff' });
    const gen = await F.spot(1);
    F.set([['shader', 0, 2, { effect: { id: 'sh:solid', params: { c_r: 1, c_g: 0, c_b: 0 } } }], ['shader', 2, 2, { effect: { id: 'sh:solid', params: { c_r: 0, c_g: 0, c_b: 1 } }, transition: { id: 'sh:bad', dur: 1 } }]], [SH.solid, { id: 'bad', kind: 'transition', glsl: 'nonsense' }]);
    return { ok, main, common, buffer, missing, own, effect, gen, tr: await F.spot(2) };
  });
  assert.deepEqual(r.ok, { ok: true, errors: [] });
  assert.deepEqual([r.main.ok, r.main.errors[0].part, r.main.errors[0].line], [false, 'main', 3]);
  assert.match(r.main.errors[0].message, /nope/);
  assert.deepEqual(r.common.errors.map((e) => [e.part, e.line]), [['common', 2]]);
  assert.deepEqual([r.buffer.errors[0].part, r.buffer.errors[0].line], ['soft', 2]);
  assert.match(r.missing.errors[0].message, /vec4 effect\(vec2 uv\)/);
  assert.equal(r.own.ok, true, JSON.stringify(r.own));
  near(r.effect, [0, 255, 0], 2, 'broken effect');
  near(r.gen, [0, 0, 255], 2, 'broken generator');
  near(r.tr, [128, 0, 128], 4, 'broken transition');
});

test('generators: params of every type, keyframes, transform, time and tempo', async () => {
  const r = await run(async () => {
    const all = { id: 'all', kind: 'generator', params: [
      { key: 'f', label: 'F', type: 'float', def: 0.5 }, { key: 'n', label: 'N', type: 'int', def: 3 }, { key: 'on', label: 'On', type: 'bool', def: 1 },
      { key: 'pick', label: 'Pick', type: 'choice', options: ['a', 'b', 'c'], def: 2 }, { key: 'at', label: 'At', type: 'point', def: [0.25, 0.75] }, { key: 'turn', label: 'Turn', type: 'angle', def: 90 },
    ], glsl: `vec4 generate(vec2 uv) {
      if (uv.y > 0.5) return vec4(u_at, u_turn / 3.14159265, 1.0);
      return vec4(u_f, u_n / 10.0, u_on * u_pick / 4.0, 1.0); }` };
    F.set([['shader', 0, 4, { effect: { id: 'sh:all', params: {} } }]], [all]);
    const types = await F.spots(1, [[0.5, 0.25], [0.5, 0.75]]);
    F.set([['shader', 0, 4, { scale: 50, effect: { id: 'sh:solid', params: { c_r: 0, c_g: 0, c_b: 0 } }, kf: { 'effect.params.c_g': F.kf([0, 0], [2, 1]) } }]], [SH.solid], { background: '#ff0000' });
    const moved = [await F.spots(0, [[0.5, 0.5], [0.1, 0.5]]), await F.spot(1), await F.spot(2)];
    const time = { id: 'time', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return uv.x < 0.5 ? vec4(uTime / 4.0, uProgress, uFrame / 255.0, 1.0) : vec4(uClipTime / 4.0, uBeat / 10.0, uFps / 255.0, 1.0); }' };
    F.set([['shader', 1, 2, { effect: { id: 'sh:time', params: {} } }]], [time], { beat: { bpm: 120, offset: 0.5 } });
    const clock = await F.spots(2, [[0.25, 0.5], [0.75, 0.5]]);
    const corner = { id: 'corner', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(uv, 0.0, 1.0); }' };
    F.set([['shader', 0, 2, { effect: { id: 'sh:corner', params: {} } }]], [corner]);
    return { types, moved, clock, corner: await F.spots(1, [[0.01, 0.01], [0.99, 0.01], [0.01, 0.99]]) };
  });
  near(r.types[0], [128, 77, 128]); near(r.types[1], [64, 191, 128]);
  near(r.moved[0][0], [0, 0, 0]); near(r.moved[0][1], [255, 0, 0]); near(r.moved[1], [0, 128, 0]); near(r.moved[2], [0, 255, 0]);
  near(r.clock[0], [64, 128, 60]); near(r.clock[1], [128, 77, 30]);
  near(r.corner[0], [3, 3, 0], 3); near(r.corner[1], [253, 3, 0], 3); near(r.corner[2], [3, 253, 0], 3); // top left = 0,0
});

test('effects on clips and layers, with keyframes by place in the list; built-in ones too', async () => {
  const r = await run(async () => {
    const white = { id: 'sh:solid', params: { c_r: 1, c_g: 1, c_b: 1 } };
    F.set([['shader', 0, 4, { effect: white, effects: [{ id: 'sh:gain', params: { k: 1 } }, { id: 'sh:gain', params: { k: 0.5 } }], kf: { 'effects.1.params.k': F.kf([0, 0], [2, 1]) } }]], [SH.solid, SH.gain]);
    const clip = [await F.spot(0), await F.spot(1), await F.spot(2)];
    const list = Array.isArray(F.p().clips[0].effects);
    F.set([['shader', 0, 4, { effect: white }], ['effect', 0, 4, { effect: { id: 'sh:gain', params: { k: 1 } }, opacity: 50, kf: { 'effect.params.k': F.kf([0, 1], [2, 0]) } }]], [SH.solid, SH.gain]);
    const layer = [await F.spot(0), await F.spot(2)];
    F.set([['image', 0, 4, { media: 'half.png', fit: 'cover' }], ['effect', 0, 4, { effect: { id: 'blur', params: { amount: 0 } }, kf: { 'effect.params.amount': F.kf([0, 0], [2, 100]) } }]]);
    const built = [await F.spot(0, 0.45), await F.spot(2, 0.45)];
    // Keyframes go along when an effect is taken away or moved.
    const { withEffects, dropKeyframes, setPath, applyKeyframes } = window.__qveDebug.anim;
    const c = { effects: [{ id: 'a', params: {} }, { id: 'b', params: {} }, { id: 'c', params: {} }], kf: { x: 1, 'effects.0.params.k': 'a', 'effects.2.params.k': 'c' } };
    return { clip, list, layer, built, gone: withEffects(c, [1, 2]), swapped: withEffects(c, [2, 0, { id: 'new', params: {} }]), dropped: dropKeyframes({ 'transition.params.k': 1, transitions: 2 }, 'transition'), path: setPath({ effects: [{ params: { k: 1 } }] }, 'effects.0.params.k', 5), none: setPath({ effects: [] }, 'effects.0.params.k', 5), ghost: applyKeyframes({ transition: null, kf: { 'transition.params.k': [{ t: 0, v: 1 }] } }, 0).transition };
  });
  near(r.clip[0], [0, 0, 0]); near(r.clip[1], [128, 128, 128]); near(r.clip[2], [255, 255, 255]);
  assert.equal(r.list, true);
  near(r.layer[0], [255, 255, 255]); near(r.layer[1], [128, 128, 128], 2, 'half opacity');
  assert.ok(r.built[0][0] > 250 && r.built[1][0] < 235, `blur did not follow its keyframes: ${r.built}`);
  assert.deepEqual(r.gone, { effects: [{ id: 'b', params: {} }, { id: 'c', params: {} }], kf: { x: 1, 'effects.1.params.k': 'c' } });
  assert.deepEqual(r.swapped.kf, { x: 1, 'effects.0.params.k': 'c', 'effects.1.params.k': 'a' });
  assert.deepEqual([r.dropped, r.path, r.none, r.ghost], [{ transitions: 2 }, { effects: [{ params: { k: 5 } }] }, { effects: [] }, null]);
});

test('transitions: window by align, params with keyframes, moments of the shutter', async () => {
  const r = await run(async () => {
    const wipe = { id: 'wipe', kind: 'transition', params: [{ key: 'b', label: 'Blue', type: 'float', def: 0 }], glsl: 'vec4 transition(vec2 uv) { vec4 c = uv.x < uProgress ? to(uv) : from(uv); c.b += u_b; return c; }' };
    const pair = (tr, kf = {}) => [['shader', 0, 2, { effect: { id: 'sh:solid', params: { c_r: 1, c_g: 0, c_b: 0 } } }], ['shader', 2, 2, { effect: { id: 'sh:solid', params: { c_r: 0, c_g: 1, c_b: 0 } }, transition: { id: 'sh:wipe', dur: 1, ...tr }, kf }]];
    const half = [[0.4, 0.5], [0.6, 0.5]], out = {};
    F.set(pair({}), [SH.solid, wipe]); out.mid = await F.spots(2, half);
    F.set(pair({ align: 1 }), [SH.solid, wipe]); out.early = [await F.spots(1.5, half), await F.spots(1.0, half), await F.spots(2, half)];
    F.set(pair({ align: 0 }), [SH.solid, wipe]); out.late = [await F.spots(1.9, half), await F.spots(2.5, half)];
    F.set(pair({}, { 'transition.params.b': F.kf([-0.5, 0], [0.5, 1]) }), [SH.solid, wipe]); out.keyed = [await F.spot(1.6, 0.9), await F.spot(2.4, 0.8)];
    // uShutter runs over the samples; a step of progress per frame comes along.
    const avg = { id: 'wipe', kind: 'transition', samples: 4, glsl: 'vec4 transition(vec2 uv) { return vec4(uShutter < 0.5 ? 1.0 : 0.0, uProgressStep * 10.0, uShutter, 1.0); }' };
    F.set(pair({ dur: 1 }), [SH.solid, avg]); out.shutter = await F.spot(2);
    const { visibleAt, transitionPads, maxTransitionDur } = window.__qveDebug.project;
    F.set(pair({ align: 1 }), [SH.solid, wipe]);
    const p = F.p();
    out.pure = [visibleAt(p, 1.2).length, visibleAt(p, 2.2).length, transitionPads(p, p.clips[0]), transitionPads(p, p.clips[1]), maxTransitionDur(p, p.clips[1])];
    return out;
  });
  const red = [255, 0, 0], green = [0, 255, 0];
  near(r.mid[0], green); near(r.mid[1], red);
  near(r.early[0][0], green); near(r.early[0][1], red); near(r.early[1][0], red); near(r.early[2][1], green);
  near(r.late[0][0], red); near(r.late[1][0], green); near(r.late[1][1], red);
  near(r.keyed[0], [255, 0, 26], 3); near(r.keyed[1], [0, 255, 230], 3);
  near(r.shutter, [128, 85, 128]);
  assert.deepEqual(r.pure, [2, 1, { before: 0, after: 0 }, { before: 1, after: 0 }, 2]);
});

test('inputs: another clip (off or hidden, held at its ends), a file, what is below, no circles', async () => {
  const r = await run(async () => {
    const show = { id: 'show', kind: 'effect', inputs: [{ key: 'pic', label: 'Picture', from: 'clip' }, { key: 'under', label: 'Below', from: 'below' }], glsl: 'vec4 effect(vec2 uv) { return vec4(tex(pic, uv).rg, tex(under, uv).b, 1.0) + vec4(0.0, 0.0, has_pic * 0.2, 0.0); }' };
    const src = (x) => ({ effect: { id: 'sh:solid', params: { c_r: 0, c_g: 0, c_b: 0 } }, ...x });
    const out = {}, blue = { effect: { id: 'sh:solid', params: { c_r: 0, c_g: 0, c_b: 0.5 } } };
    const other = { ...src(), kf: { 'effect.params.c_g': F.kf([0, 0], [1, 1]) } };
    const scene = (o, inputs = { pic: { clip: 'c2' } }) => [['shader', 0, 4, blue], ['shader', 0, 4, { ...src(), effects: [{ id: 'sh:show', params: {}, inputs }] }, 2], ['shader', 1, 1, { ...other, ...o }, 1]];
    F.set(scene({ disabled: true }), [SH.solid, show]);
    out.off = [await F.spot(1.5), await F.spot(0.2), await F.spot(3.5)];
    F.set(scene({}), [SH.solid, show]);
    const p = F.p(); p.tracks.find((t) => t.id === 'T1').hidden = true;
    out.hidden = await F.spot(1.5);
    F.set(scene({ disabled: true }, {}), [SH.solid, show]); out.none = await F.spot(1.5);
    F.set(scene({ disabled: true }, { pic: { media: 'half.png' } }), [SH.solid, show]); out.file = await F.spots(1.5, [[0.25, 0.5], [0.75, 0.5]]);
    // Two that read each other end somewhere.
    F.set([['shader', 0, 4, { ...src(), effects: [{ id: 'sh:show', params: {}, inputs: { pic: { clip: 'c1' } } }] }], ['shader', 0, 4, { ...src(), effects: [{ id: 'sh:show', params: {}, inputs: { pic: { clip: 'c0' } } }] }, 2]], [SH.solid, show]);
    out.circle = await F.spot(1);
    // A buffer at half size, shared code, and an input inside the buffer.
    const buf = { ...show, common: 'vec4 two(vec4 c) { return c * 2.0; }', buffers: [{ name: 'small', scale: 0.5, glsl: 'vec4 buffer(vec2 uv) { return vec4(uRes / 320.0, tex(pic, uv).g, -1.0); }' }], glsl: 'vec4 effect(vec2 uv) { vec4 s = tex(small, uv); return vec4(two(s).rg, s.b * -s.a, 1.0); }' };
    F.set(scene({ disabled: true }), [SH.solid, buf]); out.buffer = await F.spot(1.5);
    // Inside a compound clip the ids are the ones of its own timeline.
    F.set(scene({ disabled: true }), [SH.solid, show]);
    window.__qveDebug.compound.makeCompound(['c0', 'c1', 'c2']);
    out.nested = [await F.spot(1.5), Object.keys(F.p().compounds).length];
    return out;
  });
  near(r.off[0], [0, 128, 179], 3); near(r.off[1], [0, 0, 179], 3); near(r.off[2], [0, 255, 179], 3);
  near(r.hidden, r.off[0], 1); near(r.none, [0, 0, 128]);
  near(r.file[0], [255, 255, 179], 3); near(r.file[1], [0, 0, 179], 3);
  near(r.circle, [0, 0, 51], 60);
  near(r.buffer, [255, 143, 128], 3);
  near(r.nested[0], r.off[0], 2); assert.equal(r.nested[1], 1);
});

test('an echo after a jump is the same as played from the start', async () => {
  const r = await run(async () => {
    const dot = { id: 'dot', kind: 'generator', params: [{ key: 'x', label: 'X', type: 'float', def: 0 }], glsl: 'vec4 generate(vec2 uv) { return vec4(vec3(step(abs(uv.x - u_x), 0.03)), 1.0); }' };
    const echo = { id: 'echo', kind: 'effect', inputs: [{ key: 'last', label: 'Last', from: 'previous' }], runup: 16, glsl: 'vec4 effect(vec2 uv) { return max(src(uv), vec4(tex(last, uv).rgb * 0.6, 1.0)); }' };
    const scene = [['shader', 0, 4, { effect: { id: 'sh:dot', params: { x: 0 } }, kf: { 'effect.params.x': F.kf([0, 0], [4, 1]) } }], ['effect', 0.5, 3, { effect: { id: 'sh:echo', params: {} } }]];
    F.set(scene, [dot, echo]);
    const { compose } = window.__qveDebug;
    const worst = (x, y) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i])); return m; };
    const jump = await F.draw(2), played = await F.draw(2, { from: 0 }), cold = await F.draw(2, { from: 2 });
    // The same frame again (a repaint) does not add another echo.
    const again = await F.draw(2, { from: 2, keep: true });
    const twice = await F.draw(2, { from: 0 }), repaint = await F.draw(2, { from: 2, keep: true });
    const out = { runs: [0.2, 0.5, 0.6, 2, 3.6].map((t) => compose.runupFrames(F.p(), t)), jump: worst(jump, played), cold: worst(cold, played), again: worst(again, cold), repaint: worst(repaint, twice) };
    // In a compound clip as well.
    window.__qveDebug.compound.makeCompound(['c0', 'c1']);
    out.nested = [compose.runupFrames(F.p(), 2), worst(await F.draw(2), played)];
    // The still and the paused preview.
    F.set(scene, [dot, echo]);
    out.still = worst(await F.decode(await window.__qveDebug.snapshot.renderFrame({ t: 2 })), played);
    return out;
  });
  assert.deepEqual(r.runs, [0, 0, 3, 16, 0]);
  assert.ok(r.jump <= 1, `jump is ${r.jump} off`);
  assert.ok(r.cold > 60, 'without the frames before there is no echo to compare');
  assert.equal(r.again, 0); assert.equal(r.repaint, 0);
  assert.equal(r.nested[0], 16); assert.ok(r.nested[1] <= 2, `nested ${r.nested[1]}`);
  assert.ok(r.still <= 1, `still is ${r.still} off`);
});

test('float light: above 1 survives between clips, effects and blends, and is cut at the end', async () => {
  const r = await run(async () => {
    const scene = (blend) => [['shader', 0, 4, { effect: { id: 'sh:solid', params: { c_r: 0.8, c_g: 4, c_b: 0.2 } } }], ['shader', 0, 4, { blend, effect: { id: 'sh:solid', params: { c_r: 0.8, c_g: 0, c_b: 0 } } }, 2], ['effect', 0, 4, { effect: { id: 'sh:gain', params: { k: 0.25 } } }]];
    const out = {};
    for (const hdr of [false, true]) { F.set(scene('add'), [SH.solid, SH.gain], { hdr }); out[hdr ? 'on' : 'off'] = await F.spot(1); }
    F.set(scene('add').slice(0, 2), [SH.solid], { hdr: true }); out.cut = await F.spot(1);
    // Through a compound clip, a clip's own effects and a transform.
    F.set([['shader', 0, 4, { scale: 80, effect: { id: 'sh:solid', params: { c_r: 0.8, c_g: 4, c_b: 0.2 } }, effects: [{ id: 'sh:gain', params: { k: 1 } }] }], ['effect', 0, 4, { effect: { id: 'sh:gain', params: { k: 0.25 } } }]], [SH.solid, SH.gain], { hdr: true });
    window.__qveDebug.compound.makeCompound(['c0']); out.nested = await F.spot(1);
    return out;
  });
  near(r.off, [64, 64, 13]); near(r.on, [102, 255, 13]); near(r.cut, [255, 255, 51]); near(r.nested, [51, 255, 13]);
});

test('motion blur of a moving clip, and a matte file', async () => {
  const r = await run(async () => {
    const box = (shutter) => F.set([['shader', 0, 1, { scale: 20, shutter, effect: { id: 'sh:solid', params: { c_r: 1, c_g: 1, c_b: 1 } }, kf: { x: F.kf([0, 0], [1, 6]) } }]], [SH.solid]);
    const row = (px) => Array.from({ length: 320 }, (_, x) => px[(90 * 320 + x) * 4]);
    const out = {};
    box(0); const still = row(await F.draw(1 / 12));
    box(1); const moved = row(await F.draw(1 / 12));
    const sum = (l) => l.reduce((n, v) => n + v, 0);
    out.light = sum(moved) / sum(still);
    out.soft = [still, moved].map((l) => l.filter((v) => v > 8 && v < 247).length);
    F.set([['shader', 0, 1, { shutter: 1, effect: { id: 'sh:solid', params: { c_r: 1, c_g: 1, c_b: 1 } } }]], [SH.solid]); out.standing = await F.spot(0.5);
    const matte = { id: 'matte', kind: 'effect', inputs: [{ key: 'm', label: 'Matte', from: 'matte' }], glsl: 'vec4 effect(vec2 uv) { return vec4(tex(m, uv).r, has_m, 0.0, 1.0); }' };
    const two = [[0.25, 0.5], [0.75, 0.5]], white = { effect: { id: 'sh:solid', params: { c_r: 1, c_g: 1, c_b: 1 } }, matteMedia: 'half.png' };
    F.set([['shader', 0, 1, { ...white, removeBg: true }]], [SH.solid], { background: '#0000ff' }); out.cut = await F.spots(0.5, two);
    F.set([['shader', 0, 1, white]], [SH.solid]); out.uncut = await F.spots(0.5, two);
    F.set([['shader', 0, 1, { ...white, effects: [{ id: 'sh:matte', params: {} }] }]], [SH.solid, matte]); out.read = await F.spots(0.5, two);
    return out;
  });
  assert.ok(Math.abs(r.light - 1) < 0.03, `the blur changes the light: ${r.light}`);
  assert.ok(r.soft[0] < 4 && r.soft[1] > 90 && r.soft[1] < 150, `soft pixels ${r.soft}`);
  near(r.standing, [255, 255, 255]);
  near(r.cut[0], [255, 255, 255]); near(r.cut[1], [0, 0, 255]); near(r.uncut[1], [255, 255, 255]);
  near(r.read[0], [255, 255, 0]); near(r.read[1], [0, 255, 0]);
});

test('editing a shader compiles it anew and frees the old one; a file keeps shaders', async () => {
  const r = await run(async () => {
    F.set([['shader', 0, 4, { effect: { id: 'sh:solid', params: {} } }]], [SH.solid]);
    await F.draw(0);
    const q = window.__qveDebug, seen = [];
    for (let i = 0; i < 30; i++) {
      q.setProject((p) => ({ ...p, shaders: { 'sh:solid': { ...p.shaders['sh:solid'], glsl: `vec4 generate(vec2 uv) { return vec4(${(i / 29).toFixed(4)}, 0.0, 0.0, 1.0); }` } } }));
      seen.push((await F.spot(0, 0.5, 0.5, { keep: true }))[0]);
    }
    const back = q.project.normalizeProject(JSON.parse(JSON.stringify(F.p())));
    return { first: seen[0], last: seen[29], held: F.r.customCounts.shaders, same: JSON.stringify(back.shaders) === JSON.stringify(F.p().shaders), kind: back.clips[0].kind, effect: back.clips[0].effect.id };
  });
  assert.deepEqual([r.first, r.last, r.same, r.kind, r.effect], [0, 255, true, 'shader', 'sh:solid']);
  assert.ok(r.held <= 3, `${r.held} programs held`);
});

test('the inspector: a control for every param with keyframes, inputs, reorder, transition settings', async () => {
  const { page } = a;
  await run(() => {
    const fx = { id: 'fx', name: 'My look', kind: 'effect', params: [{ key: 'k', label: 'Gain', type: 'float', min: 0, max: 2, def: 1 }, { key: 'c', label: 'Tint', type: 'color', def: [1, 1, 1] }, { key: 'm', label: 'Mode', type: 'choice', options: ['Soft', 'Hard'], def: 0 }, { key: 'on', label: 'Glow on', type: 'bool', def: 1 }, { key: 'at', label: 'Place', type: 'point', def: [0.5, 0.5] }], inputs: [{ key: 'pic', label: 'Picture', from: 'clip' }], glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(c.rgb * u_k * u_c * (u_m > 0.5 ? 0.5 : 1.0), c.a); }' };
    const tr = { id: 'tr', name: 'My cut', kind: 'transition', params: [{ key: 'g', label: 'Green', type: 'float', def: 0.3 }], glsl: 'vec4 transition(vec2 uv) { vec4 c = mix(from(uv), to(uv), uProgress); c.g = u_g; return c; }' };
    F.set([['shader', 0, 2, { effect: { id: 'sh:solid', params: { c_r: 1, c_g: 1, c_b: 1 } }, effects: [{ id: 'sh:fx', params: {} }, { id: 'sh:gain', params: { k: 1 } }] }], ['shader', 2, 2, { effect: { id: 'sh:solid', params: {} }, transition: { id: 'sh:tr', dur: 1 } }]], [SH.solid, SH.gain, fx, tr]);
    window.__qveDebug.editor.set({ selection: ['c0'], rightTab: 'clip' });
    window.dispatchEvent(new CustomEvent('qve:inspector-sub', { detail: 'effects' }));
  });
  const clip = (i = 0) => run((i) => F.p().clips[i], i);
  await page.getByLabel('Mode', { exact: true }).selectOption('1');
  await page.getByRole('switch', { name: 'Glow on' }).click();
  await page.getByLabel('Tint', { exact: true }).fill('#ff0000');
  await page.getByLabel('Picture', { exact: true }).selectOption('c:c1');
  let c = await clip();
  assert.deepEqual([c.effects[0].params.m, c.effects[0].params.on, c.effects[0].params.c_r, c.effects[0].params.c_g, c.effects[0].inputs], [1, 0, 1, 0, { pic: { clip: 'c1' } }]);
  assert.ok(Array.isArray(c.effects));
  // The first look at a param shows its default, and a keyframe takes that value.
  await page.getByTitle('Add a keyframe for gain at the playhead').first().click();
  await page.getByTitle('Add a keyframe for tint at the playhead').click();
  c = await clip();
  assert.equal(c.kf['effects.0.params.k']?.[0].v, 1);
  assert.deepEqual(['r', 'g', 'b'].map((x) => c.kf['effects.0.params.c_' + x]?.[0].v), [1, 0, 0]);
  await page.getByTitle('Apply later').first().click();
  c = await clip();
  assert.deepEqual([c.effects.map((e) => e.id), Object.keys(c.kf).sort()], [['sh:gain', 'sh:fx'], ['c_b', 'c_g', 'c_r', 'k'].map((x) => 'effects.1.params.' + x)]);
  await page.getByTitle('Remove effect').nth(1).click();
  assert.deepEqual((await clip()).kf, {});
  // The transition: its settings can move before the cut.
  await run(() => { window.__qveDebug.editor.set({ selection: [], selectedTransition: 'c1' }); window.__qveDebug.actions.seek(1.6); });
  await page.getByTitle('Add a keyframe for green at the playhead').click();
  c = await clip(1);
  assert.ok(Math.abs(c.kf['transition.params.g'][0].t + 0.4) < 0.02 && c.kf['transition.params.g'][0].v === 0.3, JSON.stringify(c.kf));
  await run(() => window.__qveDebug.timeline.setTransition('c1', 'dissolve'));
  c = await clip(1);
  assert.deepEqual([c.transition, c.kf], [{ id: 'dissolve', dur: 1 }, {}]);
  // A generated clip has its own tab; a new one lands at the playhead.
  const id = await run(() => window.__qveDebug.timeline.addShaderClip('sh:solid', { track: 'new', start: 0 }));
  await page.locator('.subtabs [title="Shader"]').click();
  await page.getByLabel('Color', { exact: true }).fill('#00ff00');
  const made = await run((id) => F.p().clips.find((x) => x.id === id), id);
  assert.deepEqual([made.kind, made.effect.params], ['shader', { c_r: 0, c_g: 1, c_b: 0 }]);
  assert.match(await page.locator(`[data-clip="${id}"]`).innerText(), /solid/);
});

test('motion blur and a matte file: the slider and set_clip_properties', async () => {
  const { page } = a;
  await run(() => {
    F.set([['image', 0, 2, { media: 'half.png' }], ['shader', 2, 2, { effect: { id: 'sh:solid', params: {} } }], ['text', 4, 1, {}, 2], ['effect', 0, 1, { effect: { id: 'blur', params: {} } }], ['video', 5, 1, { media: 'ramp.mp4' }], ['sticker', 6, 1, { sticker: '⭐' }], ['compound', 7, 1], ['model', 8, 1]], [SH.solid]);
    window.__qveDebug.editor.set({ rightTab: 'clip', selectedTransition: null });
  });
  for (const id of ['c0', 'c1', 'c2', 'c4', 'c5', 'c6', 'c7']) {
    await run((id) => { window.__qveDebug.editor.set({ selection: [id] }); window.dispatchEvent(new CustomEvent('qve:inspector-sub', { detail: 'basic' })); }, id);
    await page.waitForFunction((id) => window.__qveDebug.editor.get().selection[0] === id && document.querySelector('.subtab-body')?.textContent.includes('Motion blur'), id);
  }
  const props = (id, properties) => a.call('set_clip_properties', { clip_ids: [id], properties });
  const clip = async (i) => (await a.project()).clips[i];
  assert.ok(!(await props('c1', { shutter: 0.5 })).err);
  assert.equal((await clip(1)).shutter, 0.5);
  await props('c1', { shutter: 0 });
  assert.equal((await clip(1)).shutter, undefined);
  assert.ok((await props('c1', { shutter: 2 })).err);
  assert.match((await props('c3', { shutter: 0.5 })).text, /need a clip with a picture/);
  const state = async () => { const c = await clip(0); return [c.matteMedia, c.removeBg]; };
  assert.ok(!(await props('c0', { matteMedia: 'half.png' })).err);
  assert.deepEqual(await state(), ['half.png', true]);
  await props('c0', { matteMedia: '' });
  assert.deepEqual(await state(), [undefined, false]);
  await props('c0', { matteMedia: 'half.png', removeBg: false });
  assert.deepEqual(await state(), ['half.png', false]);
  assert.match((await props('c0', { matteMedia: 'nope.mp4' })).text, /No media named/);
});

const pixels = (f, t) => execFileSync(FFMPEG, ['-v', 'error', '-ss', String(Math.max(0, t - 0.01)), '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
const pixel = (b, n, [x, y]) => { const i = (Math.floor(y * H) * W + Math.floor(x * W)) * n; return [b[i], b[i + 1], b[i + 2]]; };
const stillAt = (t, spots) => run(async ({ t, spots }) => { const px = await F.decode(await window.__qveDebug.snapshot.renderFrame({ t })); return spots.map(([x, y]) => F.at(px, x, y)); }, { t, spots });
/** What the paused preview shows at t, once it agrees with `want` (exact frames come after a moment) or time is up. */
async function shownAt(t, spots, want, tol = 7) {
  await run((t) => window.__qveDebug.actions.seek(t), t);
  await settled(a.page);
  const look = () => run((spots) => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); g.drawImage(document.querySelector('.viewer canvas, canvas.stage, .stage canvas'), 0, 0, 320, 180); const px = g.getImageData(0, 0, 320, 180).data; return spots.map(([x, y]) => F.at(px, x, y)); }, spots);
  let got = await look();
  for (const t0 = Date.now(); Date.now() - t0 < 15_000 && got.some((g, i) => g.some((v, k) => Math.abs(v - want[i][k]) > tol)); got = await look()) await a.page.waitForTimeout(100);
  return got;
}

test('set_canvas: hdr', async () => {
  for (const hdr of [true, false]) { await a.tool('set_canvas', { hdr }); assert.equal(!!(await a.project()).canvas.hdr, hdr); }
});

test('time keyframes: read by a shader, held, with an echo, a matte file and the shutter', async () => {
  await run(() => {
    const read = { id: 'read', kind: 'effect', inputs: [{ key: 'pic', label: 'P', from: 'clip' }], glsl: 'vec4 effect(vec2 uv) { return tex(pic, uv); }' };
    const echo = { id: 'echo', kind: 'effect', inputs: [{ key: 'last', label: 'L', from: 'previous' }], runup: 6, glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return vec4(mix(c.rgb, tex(last, uv).rgb, 0.6 * has_last), 1.0); }' };
    const time = F.kf([0, 1.5], [1, 0.5]); // backwards, then it stands
    const back = { media: 'ramp.mp4', in: 0, out: 1.5, kf: { time } };
    F.set([
      // Left: a turned-off clip read before, in and after its own time. Right: the echo of one.
      ['shader', 0, 3, { effect: { id: 'sh:solid', params: {} }, effects: [{ id: 'sh:read', params: {}, inputs: { pic: { clip: 'c1' } } }], scale: 50, x: 0.25, y: 0.25 }, 1],
      ['video', 0.5, 1.5, { ...back, disabled: true }, 1],
      ['video', 0, 1.5, { ...back, effects: [{ id: 'sh:echo', params: {} }], scale: 50, x: 0.75, y: 0.25 }, 2],
      // Below: its own matte, so the picture is multiplied by itself when both show the same moment. Moving with the shutter open.
      ['video', 0, 1.5, { ...back, matteMedia: 'ramp.mp4', removeBg: true, shutter: 1, scale: 50, y: 0.75, kf: { time, x: F.kf([0, 0.4], [1.5, 0.6]) } }, 3],
    ], [SH.solid, read, echo]);
  });
  const spots = [[0.25, 0.25], [0.75, 0.25], [0.5, 0.75]], times = [0.2, 1, 1.4, 2.5];
  const file = await a.exportFile({ name: 'fxt', quality: 'high' }), ranged = await a.exportFile({ name: 'fxtr', quality: 'high', from: 0.5, to: 1.4 });
  const g = (src) => (Math.min(59, Math.round(src * 30)) * 3.4 * 255) / 219; // gray of a source moment
  for (const t of times) {
    const out = pixels(file, t), want = spots.map((s) => pixel(out, 3, s));
    const at = Math.max(0, Math.min(1.4999, t - 0.5)), src = at < 1 ? 1.5 - at : 0.5;
    near(want[0], [g(src), g(src), g(src)], 5, `read at ${t}:`);
    if (t < 1.5) { const m = g(t < 1 ? 1.5 - t : 0.5), q = (m * m) / 255; near(want[2], [q, q, q], 6, `matte at ${t}:`); }
    const still = await stillAt(t, spots), shown = await shownAt(t, spots, want);
    spots.forEach((s, i) => { near(still[i], want[i], 5, `still at ${t}, ${s}:`); near(shown[i], want[i], 7, `preview at ${t}, ${s}:`); });
    if (t === 1) spots.forEach((s, i) => near(pixel(pixels(ranged, t - 0.5), 3, s), want[i], 5, `range at ${t}, ${s}:`));
  }
  for (const f of [file, ranged]) fs.rmSync(f, { force: true });
});

test('time keyframes in and out of a transition, also stabilized: export, still and preview agree', async () => {
  for (const stabilize of ['off', 'recommended']) {
    await run((stabilize) => F.set([
      // Runs backwards into the cut, and the next one backwards out of it: both show frames from outside their own time.
      ['video', 0, 1, { media: 'ramp.mp4', in: 0, out: 1, stabilize, kf: { time: F.kf([0, 1.5], [1, 0.8]) } }],
      ['video', 1, 1, { media: 'ramp.mp4', in: 0, out: 1, stabilize, kf: { time: F.kf([0, 1.2], [1, 0.2]) }, transition: { id: 'dissolve', dur: 0.6 } }],
    ]), stabilize);
    const spot = [[0.5, 0.5]], g = (src) => (Math.round(src * 30) * 3.4 * 255) / 219;
    if (stabilize !== 'off') await a.page.waitForFunction(() => Object.values(window.__qveDebug.editor.get().stab).some((s) => s.state === 'done'));
    const file = await a.exportFile({ name: 'fxtr', quality: 'high' });
    for (const t of [0.5, 0.8, 1.1, 1.2, 1.6]) {
      const [want] = [pixel(pixels(file, t), 3, spot[0])];
      const from = 1.5 - 0.7 * t, to = 1.2 - (t - 1);
      // In the transition: between the two pictures, each going on at its own speed.
      if (t > 0.7 && t < 1.3) assert.ok(want[0] >= Math.min(g(from), g(to)) - 5 && want[0] <= Math.max(g(from), g(to)) + 5, `${stabilize} ${t}: ${want}, ${g(from)} .. ${g(to)}`);
      else near(want, Array(3).fill(g(t < 1 ? from : to)), 5, `${stabilize} at ${t}:`);
      const [still] = await stillAt(t, spot), [shown] = await shownAt(t, spot, [want]);
      near(still, want, 5, `still, ${stabilize} at ${t}:`);
      near(shown, want, 7, `preview, ${stabilize} at ${t}:`);
    }
    fs.rmSync(file, { force: true });
  }
});

test('in-between frames: the matte file gets them too', async () => {
  await run(() => F.set([['video', 0, 1, { media: 'blink.mp4', in: 0, out: 1, matteMedia: 'blink.mp4', removeBg: true, smooth: 'blend', kf: { time: F.kf([0, 0.2], [1, 0.7]) } }]]));
  const file = await a.exportFile({ name: 'fxs', quality: 'high' });
  // Half way between a black and a white frame both are gray: a quarter of the light. With whole matte frames it is half or none.
  const seen = Array.from({ length: 12 }, (_, f) => pixel(pixels(file, 0.2 + f / 30), 3, [0.5, 0.5])[0]);
  assert.ok(seen.filter((v) => v > 50 && v < 80).length >= 4 && !seen.some((v) => v > 95 && v < 160), `${seen}`);
  fs.rmSync(file, { force: true });
});

test('in-between frames of the matte in the preview, paused and playing', async () => {
  await run(() => F.set([['video', 0, 2, { media: 'blink.mp4', in: 0, out: 1, speed: 0.5, matteMedia: 'blink.mp4', removeBg: true, smooth: 'blend' }]]));
  const file = await a.exportFile({ name: 'fxsp', quality: 'high' }); // waits for the copies
  const mid = [[0.5, 0.5]];
  const seen = [];
  for (let f = 12; f < 24; f++) {
    const want = pixel(pixels(file, f / 30), 3, mid[0]);
    const [shown] = await shownAt(f / 30, mid, [want]);
    near(shown, want, 7, `frame ${f}:`);
    seen.push(shown[0]);
  }
  assert.ok(seen.filter((v) => v > 50 && v < 80).length >= 3, `quarter light where both are half way: ${seen}`);
  // Playing: only the whole pictures and the half way ones show, never a new picture through an old matte.
  const live = await run(() => new Promise((done) => {
    const q = window.__qveDebug, c = new OffscreenCanvas(8, 8), g = c.getContext('2d', { willReadFrequently: true }), cv = document.querySelector('.viewer canvas'), out = [];
    q.actions.seek(0); q.engine.play();
    const look = () => { const t = q.editor.get().time; if (t > 1.7) { q.engine.pause(); return done(out); } if (t > 0.4) { g.drawImage(cv, 0, 0, 8, 8); out.push(g.getImageData(4, 4, 1, 1).data[0]); } requestAnimationFrame(look); };
    requestAnimationFrame(look);
  }));
  const share = (lo, hi) => live.filter((v) => v >= lo && v <= hi).length / live.length;
  assert.ok(share(50, 80) > 0.2 && share(235, 255) > 0.05, `playing: ${live.filter((_, i) => i % 4 === 0)}`);
  fs.rmSync(file, { force: true });
});

test('preview, still and export agree: a video only a shader reads, an echo, a transition', async () => {
  await run(() => {
    const read = { id: 'read', kind: 'effect', inputs: [{ key: 'pic', label: 'Picture', from: 'clip' }, { key: 'file', label: 'File', from: 'clip' }], glsl: 'vec4 effect(vec2 uv) { return uv.x < 0.5 ? tex(pic, uv) : tex(file, uv); }' };
    const echo = { id: 'echo', kind: 'effect', inputs: [{ key: 'last', label: 'Last', from: 'previous' }], runup: 8, glsl: 'vec4 effect(vec2 uv) { vec4 c = src(uv); return uv.y < 0.5 ? c : vec4(mix(c.rgb, tex(last, uv).rgb, 0.5 * has_last), 1.0); }' };
    const cut = { id: 'cut', kind: 'transition', params: [{ key: 'g', label: 'G', type: 'float', def: 0.3 }], glsl: 'vec4 transition(vec2 uv) { vec4 c = mix(from(uv), to(uv), uProgress); return vec4(c.r, u_g, c.b, 1.0); }' };
    F.set([
      ['shader', 0, 2, { effect: { id: 'sh:solid', params: { c_r: 0, c_g: 0, c_b: 0 } }, effects: [{ id: 'sh:read', params: {}, inputs: { pic: { clip: 'c2' }, file: { media: 'ramp.mp4', time: 0.5 } } }] }],
      ['shader', 2, 1, { effect: { id: 'sh:solid', params: { c_r: 1, c_g: 0, c_b: 1 } }, transition: { id: 'sh:cut', dur: 0.5, align: 1 } }],
      ['video', 0.5, 1, { media: 'ramp.mp4', disabled: true }, 1],
      ['effect', 0, 2, { effect: { id: 'sh:echo', params: {} } }],
    ], [SH.solid, read, echo, cut]);
  });
  const times = [0.2, 1, 1.4, 1.8], spots = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
  const file = await a.exportFile({ name: 'fx', quality: 'high' });
  const ranged = await a.exportFile({ name: 'fxr', quality: 'high', from: 1, to: 1.5 }).catch((e) => { throw new Error('range: ' + e.message); });
  const read = (f, t) => execFileSync(FFMPEG, ['-v', 'error', '-ss', String(Math.max(0, t - 0.01)), '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  const pick = (b, n, [x, y]) => { const i = (Math.floor(y * H) * W + Math.floor(x * W)) * n; return [b[i], b[i + 1], b[i + 2]]; };
  for (const t of times) {
    const out = read(file, t);
    const still = await run(async ({ t, spots }) => { const px = await F.decode(await window.__qveDebug.snapshot.renderFrame({ t })); return spots.map(([x, y]) => F.at(px, x, y)); }, { t, spots });
    await run((t) => window.__qveDebug.actions.seek(t), t);
    await settled(a.page);
    const look = () => run((spots) => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); g.drawImage(document.querySelector('.viewer canvas, canvas.stage, .stage canvas'), 0, 0, 320, 180); const px = g.getImageData(0, 0, 320, 180).data; return spots.map(([x, y]) => F.at(px, x, y)); }, spots);
    // The exact frames before this one are read after a moment; how long depends on the machine.
    let shown = await look();
    const t0 = Date.now(), off = () => spots.some((s, i) => pick(out, 3, s).some((v, k) => Math.abs(v - shown[i][k]) > 7));
    while (off() && Date.now() - t0 < 15_000) { await a.page.waitForTimeout(100); shown = await look(); }
    spots.forEach((s, i) => {
      near(still[i], pick(out, 3, s), 5, `still against export at ${t} s, ${s}:`);
      near(shown[i], pick(out, 3, s), 7, `preview against export at ${t} s, ${s}:`);
    });
    // The read clip stands on its first picture before 0.5 s and its last one after 1.5 s.
    if (t === 0.2) assert.ok(still[0][0] < 6 && still[1][0] > 60, `${still}`);
    if (t >= 1 && t < 1.5) spots.forEach((s) => near(pick(read(ranged, t - 1), 3, s), pick(out, 3, s), 5, `range at ${t}, ${s}:`));
  }
  for (const f of [file, ranged]) fs.rmSync(f, { force: true });
});
