// The picture: every effect, look, transition, animation, text style, sticker
// and template draws something without a graphics error, lands as its own layer
// where it should and undoes in one step; preview and export show the same.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FFMPEG } from '../../server/bin.js';
import { ROOT, settled } from './app.mjs';
import { start } from './features-app.mjs';

let a;
before(async () => {
  a = await start({
    media: ['landscape.mp4'],
    make: {
      // A red box crossing a green screen.
      'green.mp4': ['-f', 'lavfi', '-i', 'color=0x00ff00:s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'color=red:s=120x120:r=30:d=3', '-filter_complex', "[0][1]overlay=x='60+100*t':y=120", '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
    },
    seed: (d) => { for (const s of ['lake', 'night', 'coffee']) fs.copyFileSync(path.join(ROOT, 'web/public/samples', s + '.jpg'), path.join(d, 'media', s + '.jpg')); },
  });
  await a.page.waitForFunction(() => window.__qveDebug.editor.get().media.length >= 5);
  await a.page.evaluate(() => {
    const q = window.__qveDebug, W = 320, H = 180, images = new Map();
    let r = null;
    window.T = {
      call: async (name, args) => { const x = await q.mcp.runTool(name, args); if (x.isError) throw new Error(`${name}: ${x.content[0].text}`); const t = x.content[0].text; try { return JSON.parse(t.slice(t.indexOf('\n') + 1)); } catch { return t; } },
      p: () => q.editor.get().project,
      errors: 0,
      /** The photo edit at t, drawn by the export's compositor: RGBA pixels. */
      async draw(t) {
        r ??= new q.renderer.Renderer(document.createElement('canvas'));
        const p = T.p();
        for (const c of p.clips) if (c.media && !images.has(c.media)) { const i = new Image(); i.src = '/media/' + encodeURIComponent(c.media); await i.decode(); images.set(c.media, i); }
        r.setOutput(p.canvas.w, p.canvas.h, W, H, p.canvas.background);
        const d = q.compose.composeFrame(t, { project: p, media: q.editor.get().media, getLut: () => null }, r, {
          video: () => null,
          image: (n, rr) => { const k = 'i:' + n, i = images.get(n); if (!rr.hasTexture(k)) rr.upload(k, i, i.naturalWidth, i.naturalHeight); return k; },
        });
        r.draw(d, false);
        const px = r.readPixels();
        if (r.gl.getError()) T.errors++;
        return px;
      },
      /** Share of pixels that differ visibly, %. */
      diff(x, y) { let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 3) n++; return (n / (x.length / 4)) * 100; },
      bright(x) { let n = 0; for (let i = 0; i < x.length; i += 4) n += x[i] + x[i + 1] + x[i + 2]; return n / (x.length / 4) / 3; },
      opaque(x) { for (let i = 3; i < x.length; i += 4) if (x[i] < 250) return false; return true; },
    };
  });
});
after(() => a?.close());

/** Two photos back to back, filling the frame. */
const photos = async () => {
  await a.reset();
  const ids = [await a.add('lake.jpg'), await a.add('night.jpg')];
  await a.tool('set_clip_properties', { clip_ids: ids, properties: { fit: 'cover' } });
  return ids;
};

/** Try each tool call on the photos; returns what is wrong. `at`: times to look, `kind`: the layer it must land on. */
const sweep = (calls, o) => a.page.evaluate(async ({ calls, o }) => {
  const q = window.__qveDebug, bad = [], base = T.p(), plain = [];
  for (const t of o.at) plain.push(await T.draw(t));
  for (const [label, tool, args] of calls) {
    q.editor.set({ project: base, past: [], future: [], selection: [] });
    T.errors = 0;
    try {
      await T.call(tool, args);
      const p = T.p();
      if (o.kind) {
        for (const c of base.clips) if (JSON.stringify(p.clips.find((x) => x.id === c.id)) !== JSON.stringify(c)) bad.push(`${label}: changed a clip instead of adding a layer`);
        const made = p.clips.filter((c) => !base.clips.some((x) => x.id === c.id));
        if (!made.length || !made.every((c) => o.kind.includes(c.kind))) bad.push(`${label}: made ${made.map((c) => c.kind)}`);
      }
      if (q.editor.get().past.length !== 1) bad.push(`${label}: ${q.editor.get().past.length} undo steps`);
      for (const c of p.clips) if (c.sticker && q.stickers.stickerById(c.sticker)) await q.stickers.loadSticker(c.sticker);
      let most = 0, light = 0;
      for (const [i, t] of o.at.entries()) { const px = await T.draw(t); most = Math.max(most, T.diff(px, plain[i])); light = Math.max(light, T.bright(px)); if (!T.opaque(px)) bad.push(`${label}: see-through at ${t}`); }
      if (most < o.min) bad.push(`${label}: hardly changes the picture (${most.toFixed(2)} %)`);
      if (light < 4) bad.push(`${label}: black`);
      if (T.errors) bad.push(`${label}: graphics error`);
      window.__qve.undo();
      if (JSON.stringify(T.p().clips) !== JSON.stringify(base.clips)) bad.push(`${label}: undo leaves something`);
    } catch (e) { bad.push(`${label}: ${e.message}`); }
  }
  q.editor.set({ project: base });
  return bad;
}, { calls, o });
const list = async (tool, args) => (await a.tool(tool, args)).data;

test('effects and their styles are layers', async () => {
  await photos();
  const calls = (await list('list_effects')).flatMap((e) => [undefined, ...(e.styles ?? [])].map((style) => [`${e.id}${style ? ' ' + style : ''}`, 'apply_effect', { effect_id: e.id, start: 0, duration: 3, ...(style ? { style } : {}) }]));
  assert.ok(calls.length > 60, `${calls.length} effects`);
  assert.deepEqual(await sweep(calls, { at: [0.05, 1.5, 2.9], kind: ['effect'], min: 0.1 }), []);
});

test('looks are layers', async () => {
  await photos();
  const calls = (await list('list_looks')).map((l) => [l.id, 'apply_look', { look: l.id }]);
  assert.ok(calls.length > 60);
  assert.deepEqual(await sweep(calls, { at: [2, 7], kind: ['effect'], min: 0.1 }), []);
});

test('text styles, stickers and templates', async () => {
  await photos();
  const t = await list('list_text_styles');
  assert.deepEqual(await sweep([...t.looks, ...t.presets, ...t.titles].map((s) => [s.id, 'add_text', { text: 'Summer days', style: s.id, start: 0 }]), { at: [0.1, 1.5, 2.8], kind: ['text'], min: 0.2 }), []);
  assert.deepEqual(await sweep((await list('list_stickers')).map((s) => [s.id, 'add_sticker', { sticker_id: s.id, start: 0 }]), { at: [1.5], kind: ['sticker'], min: 0.1 }), []);
  assert.deepEqual(await sweep((await list('list_templates')).map((s) => [s.id, 'apply_template', { template_id: s.id, start: 0 }]), { at: [2], kind: ['text', 'sticker'], min: 0.3 }), []);
});

test('transitions and animations', async () => {
  const [, second] = await photos();
  // Off the exact middle: some (shutter, dip to black) are rightly black there.
  assert.deepEqual(await sweep((await list('list_transitions')).map((t) => [t.id, 'apply_transition', { transition_id: t.id, clip_id: second, duration: 1 }]), { at: [4.8, 5.2], min: 3 }), []);
  const text = (await a.tool('add_text', { text: 'Hello big world', start: 0, duration: 4 })).data[0].id;
  const anims = await a.page.evaluate(() => window.__qveDebug.animations.ANIMATIONS.flatMap((x) => x.kinds.map((k) => [x.id, k])));
  assert.deepEqual(await sweep(anims.map(([id, k]) => [`${id} ${k}`, 'apply_animation', { clip_ids: [text], [k]: k === 'loop' ? { id } : { id, duration: 1 } }]), { at: [0.05, 0.3, 0.6, 1.3, 3.2, 3.6, 3.95], min: 0.1 }), []);
});

/** Mean difference (0..255) between two pictures given as files, compared at 320x180. */
const read = (file, t) => execFileSync(FFMPEG, ['-v', 'error', ...(t === undefined ? [] : ['-ss', String(t)]), '-i', file, '-frames:v', '1', '-vf', 'scale=320:180:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 });
const mean = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += Math.abs(x[i] - y[i]); return s / x.length; };

test('preview and export show the same picture', async () => {
  await a.reset();
  await a.tool('set_canvas', { width: 640, height: 360 });
  const v = await a.add('landscape.mp4', { duration: 3 });
  const n = await a.add('night.jpg', { duration: 3 });
  await a.tool('set_clip_properties', { clip_ids: [n], properties: { fit: 'cover', mask: { shape: 'circle', w: 0.9, h: 0.9, feather: 20 }, adjust: { saturation: 40 } } });
  await a.tool('set_keyframes', { clip_id: v, property: 'scale', keyframes: [{ time: 0, value: 100 }, { time: 3, value: 140 }] });
  await a.tool('apply_transition', { transition_id: 'dissolve', clip_id: n, duration: 1 });
  await a.tool('apply_look', { look: 'mono', clip_ids: [v] });
  await a.tool('apply_effect', { effect_id: 'glow', start: 4, duration: 2 });
  await a.tool('add_text', { text: 'Hello', style: 'neon', start: 0, duration: 6 });
  const file = await a.exportFile({ name: 'same', quality: 'high' });
  const shot = path.join(a.data, 'shot.png');
  for (const t of [1, 2.5, 3, 5]) {
    await a.page.evaluate((t) => window.__qveDebug.actions.seek(t), t);
    await settled(a.page, 600);
    // What the player itself draws (read right after it draws; a screenshot would add the display's color profile).
    const url = await a.page.evaluate(() => new Promise((done) => {
      const cv = document.querySelector('.viewer canvas'), out = document.createElement('canvas');
      out.width = 640; out.height = 360;
      window.__qveDebug.engine.invalidate();
      requestAnimationFrame(() => { out.getContext('2d').drawImage(cv, 0, 0, 640, 360); done(out.toDataURL('image/png')); });
    }));
    fs.writeFileSync(shot, Buffer.from(url.split(',')[1], 'base64'));
    const d = mean(read(shot), read(file, t));
    assert.ok(d < 6, `at ${t} s the preview is ${d.toFixed(1)} off the export`);
  }
});

test('green screen, reverse, freeze, stabilize and smooth slow motion in an export', async () => {
  const px = (f, x, y) => [...f.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)];
  await a.reset();
  await a.tool('set_canvas', { width: 640, height: 360 });
  await a.add('night.jpg', { start: 0, duration: 3 });
  const g = await a.add('green.mp4', { start: 0, track: 'new' });
  const red = (f) => { let s = 0, n = 0; for (let y = 60; y < 120; y++) for (let x = 0; x < 320; x++) { const [r, gg, b] = px(f, x, y); if (r > 180 && gg < 70 && b < 70) { s += x; n++; } } return { n, x: s / n }; };
  const frame = async (t) => { const f = await a.exportFile({ name: 'fx' }), out = read(f, t); fs.rmSync(f); return out; };
  await a.tool('set_clip_properties', { clip_ids: [g], properties: { chroma: { on: true, color: '#00ff00', strength: 40 } } });
  let f = await frame(0.5);
  const greens = Array.from({ length: 320 * 180 }, (_, i) => f[i * 3 + 1] > 200 && f[i * 3] < 80 && f[i * 3 + 2] < 80).filter(Boolean).length;
  assert.equal(greens, 0, 'no green left');
  assert.ok(red(f).n > 2500 && Math.abs(red(f).x - 85) < 6, 'the box stays: ' + JSON.stringify(red(f)));
  await a.tool('set_clip_properties', { clip_ids: [g], properties: { reverse: true } });
  f = await frame(0.5);
  assert.ok(Math.abs(red(f).x - 185) < 8, 'reversed: ' + JSON.stringify(red(f)));
  await a.tool('set_clip_properties', { clip_ids: [g], properties: { reverse: false, freeze: true } });
  f = await frame(2.5);
  assert.ok(Math.abs(red(f).x - 60) < 6, 'frozen on the first frame: ' + JSON.stringify(red(f)));
  await a.tool('set_clip_properties', { clip_ids: [g], properties: { freeze: false, speed: 0.5, smooth: 'blend' } });
  f = await frame(2);
  assert.ok(Math.abs(red(f).x - 110) < 6, 'half speed: ' + JSON.stringify(red(f)));
  await a.tool('set_clip_properties', { clip_ids: [g], properties: { speed: 1, smooth: 'off' } });
  await a.tool('stabilize', { clip_ids: [g], level: 'minimal', wait_seconds: 60 });
  f = await frame(0.5);
  assert.ok(red(f).n > 1500, 'the steadied copy is used: ' + JSON.stringify(red(f)));
});
