// The assistant's tools: every one called with missing, null, unknown and
// nonsense input. None may throw, hang, say something meaningless, or leave the
// project with values the editor can't draw or save.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { SLOW } from './app.mjs';
import { start } from './features-app.mjs';

let a;
before(async () => { a = await start({ media: ['landscape.mp4', 'silent.mp4', 'photo.jpg', 'beeps.wav'] }); a.page.setDefaultTimeout(170_000); });
after(() => a?.close());

test('no input breaks a tool or the project', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4'); await a.add('silent.mp4');
  const I = await a.add('photo.jpg'), A = await a.add('beeps.wav', { start: 0 });
  const T = (await a.tool('add_text', { text: 'Hi', start: 0 })).data[0].id;
  await a.tool('add_marker', { time: 2, note: 'intro' });
  await a.tool('create_shader', { id: 'sh:used', name: 'Used', kind: 'effect', params: [{ key: 'k' }], glsl: 'vec4 effect(vec2 uv) { return src(uv) * u_k; }' });
  await a.tool('create_shader', { id: 'sh:scene', name: 'Scene', kind: 'generator', glsl: 'vec4 generate(vec2 uv) { return vec4(uv, 0.0, 1.0); }' });
  await a.tool('apply_effect', { effect_id: 'sh:used', clip_ids: [V] });
  const bad = await a.page.evaluate(async ({ V, I, A, T, limit }) => {
    const q = window.__qveDebug, out = [], base = q.editor.get().project;
    // Ids that make a call reach past validation, by argument name.
    const known = { clip_id: V, clip_ids: [V], reference_id: I, from_id: V, to_ids: [I], media: 'photo.jpg', track_id: base.tracks[0].id, marker_ids: [base.markers[0].id], effect_id: 'glow', transition_id: 'dissolve', template_id: 'lt-line', layout_id: 'side', sticker_id: 'fun-0', style: 'clean', time: 1, start: 1, text: 'x', property: 'x', properties: { opacity: 50 }, keyframes: [{ time: 0, value: 0 }], edge: 'end', by: 0.5, db: 1, role: 'music', preset_id: 'podcast', look: 'mono', shader_id: 'sh:scene', kind: 'effect', glsl: 'vec4 effect(vec2 uv) { return src(uv); }', changes: { name: 'New' }, tracks: [{ clip_id: V, property: 'x', keyframes: [{ time: 0, value: 0.5 }] }], steps: [{ tool: 'select_clips', args: { clip_ids: [V] } }], reference: 'photo.jpg' };
    // These leave the edit, write files or need a model; they have tests of their own.
    const skip = /^(export|new_project|open_project|save_project|send_to_editing_app|generate_captions|find_shorts|make_shorts|speak_text|enlarge_clip|import_capcut_project|stabilize|auto_reframe|track_motion|check_edit|render_preview|get_job_status|_after_import)$/;
    const problems = (p) => {
      const r = [], P = q.project, tracks = new Map(p.tracks.map((t) => [t.id, t]));
      const same = (v, d, at) => {
        if (typeof v === 'number' && !Number.isFinite(v)) r.push(`${at} is ${v}`);
        if (d === null || d === undefined || v === null) return;
        if (typeof v !== typeof d) r.push(`${at} is a ${typeof v}`);
        else if (typeof d === 'object' && !Array.isArray(d)) for (const k in d) same(v[k], d[k], `${at}.${k}`);
      };
      for (const c of p.clips) {
        const { curve, id, media, ...d } = P.newClip(c.kind, 't', 0, 1, c.text ? { text: P.DEFAULT_TEXT } : {});
        same(c, d, c.kind);
        const t = tracks.get(c.track), len = P.clipDur(c);
        if (!t || !P.trackAccepts(t, c.kind)) r.push('on a wrong track');
        if (!(len > 0) || c.start < 0 || c.start > 1e5 || len > 1e6) r.push(`${c.kind} at ${c.start}, ${len} s long`);
        if (c.fadeIn + c.fadeOut > len + 0.01) r.push('fades longer than the clip');
        for (const e of [...c.effects, c.effect, ...c.audio.fx].filter(Boolean)) for (const k in e.params) if (!Number.isFinite(e.params[k])) r.push(`${e.id}.${k} is ${e.params[k]}`);
        if (p.clips.some((o) => o !== c && o.track === c.track && o.start < P.clipEnd(c) - 0.02 && P.clipEnd(o) > c.start + 0.02)) r.push('overlaps another clip');
      }
      if (!/^#[0-9a-f]{6}$/i.test(p.canvas.background) || !(p.canvas.w > 0 && p.canvas.fps > 0)) r.push('canvas');
      for (const m of p.markers) if (!/^#[0-9a-f]{6}$/i.test(m.color) || typeof m.note !== 'string') r.push('marker');
      for (const t of p.tracks) if (!t.name.trim()) r.push('track without a name');
      return r;
    };
    const call = async (name, args) => {
      q.editor.set({ project: base, selection: [], past: [], future: [], time: 0 });
      const what = `${name}(${JSON.stringify(args)?.slice(0, 160)})`;
      const r = await Promise.race([q.mcp.runTool(name, args).catch((e) => ({ thrown: e.message })), new Promise((d) => setTimeout(d, limit, { thrown: `no answer in ${limit / 1000} s` }))]);
      if (r.thrown) { out.push(`${what}: ${r.thrown}`); return r; }
      const text = r.content.map((c) => c.text ?? '').join(' ');
      if (r.isError && /cannot read|not a function|not iterable|reading '|not defined/i.test(text)) out.push(`${what}: ${text}`);
      if (/\bundefined\b|\bNaN\b/.test(text.slice(0, 300))) out.push(`${what} says: ${text.slice(0, 120)}`);
      const p = problems(q.editor.get().project);
      if (p.length) out.push(`${what} leaves: ${[...new Set(p)].slice(0, 4).join('; ')}`);
      if (q.editor.get().past.length > 1) out.push(`${what}: ${q.editor.get().past.length} undo steps`);
      return r;
    };
    for (const t of q.mcp.allTools()) {
      if (skip.test(t.name)) continue;
      const props = t.input.properties ?? {}, req = t.input.required ?? [];
      const ok = Object.fromEntries(req.map((k) => [k, known[k] ?? (props[k].enum?.[0] ?? (props[k].type === 'number' || props[k].type === 'integer' ? 1 : props[k].type === 'array' ? [V, I] : 'x'))]));
      await call(t.name, ok);
      if (req.length && !(await call(t.name, {})).isError) out.push(`${t.name}: runs without ${req}`);
      for (const k of req) if (!(await call(t.name, { ...ok, [k]: null })).isError) out.push(`${t.name}: takes null for ${k}`);
      if (!(await call(t.name, { ...ok, nope: 1 })).isError) out.push(`${t.name}: takes an unknown field`);
      for (const [k, s] of Object.entries(props)) {
        if (/^(wait_seconds|transcribe|listen|on|language)$/.test(k)) continue;
        const odd = { string: [5, '', '   ', 'zzz-nope'], boolean: ['yes', true], array: ['x', [], ['nope'], [null], [V, V]], object: [5, [], {}] }[s.type] ?? ['1', 0, -5, 0.0001, 1e9, NaN];
        for (const v of odd) await call(t.name, { ...ok, [k]: v });
      }
    }
    // The open settings objects take only what the project keeps there.
    const refuse = [[V, { mask: { shape: 'banana' } }], [V, { mask: { cx: 'a' } }], [V, { mask: { bogus: 1 } }], [V, { chroma: { on: 'yes' } }], [V, { chroma: { color: 'green' } }], [V, { adjust: { brightness: 'lots' } }], [V, { adjust: { brightness: 1e6 } }], [V, { adjust: { wheels: 5 } }], [V, { adjust: { curves: { rgb: [[0, 0]] } } }], [V, { adjust: { hsl: { pink: { h: 1 } } } }], [V, { crop: { l: 0.6, r: 0.6 } }], [V, { x: 960 }], [T, { text: { content: 5 } }], [T, { text: { size: 'big' } }], [T, { text: { color: 'red' } }]];
    for (const [id, properties] of refuse) if (!(await call('set_clip_properties', { clip_ids: [id], properties })).isError) out.push('accepted ' + JSON.stringify(properties));
    const take = [[V, { mask: { shape: 'circle', feather: 20 }, crop: { l: 0.2 }, adjust: { hue: 170, wheels: { shadows: { x: 0.2 } }, curves: { rgb: [[0, 0.1], [1, 1]] }, hsl: { red: { s: -40 } } } }], [T, { text: { size: 90, caps: 'upper', shadowColor: '#00000080', font: 'Georgia, serif' } }]];
    for (const [id, properties] of take) { const r = await call('set_clip_properties', { clip_ids: [id], properties }); if (r.isError) out.push(r.content[0].text); }
    for (const property of ['start', 'in', 'speed', 'fadeIn', '__proto__.x']) if (!(await call('set_keyframes', { clip_id: V, property, keyframes: [{ time: 0, value: 1 }] })).isError) out.push('animates ' + property);
    q.editor.set({ project: base });
    return out;
  }, { V, I, A, T, limit: 15_000 * SLOW });
  assert.deepEqual(bad, []);
});

test('locked tracks are left alone, also by tools that pick clips themselves', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4'); await a.add('beeps.wav', { start: 0 });
  await a.page.evaluate(() => window.__qveDebug.setProject((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, locked: true })) })));
  const was = (await a.project()).clips;
  for (const [n, x] of [['audio_gain', { db: 3 }], ['normalize_audio', {}], ['apply_audio_preset', { preset_id: 'podcast' }], ['set_clip_audio', { pan: 20 }], ['split_clip', { time: 3 }], ['cut_to_beats', {}], ['copy_color', { from_id: V, to_ids: [V] }], ['set_clip_properties', { clip_ids: [V], properties: { opacity: 5 } }]]) {
    assert.ok((await a.call(n, x)).err, n);
    assert.deepEqual((await a.project()).clips, was, n);
  }
});

test('a look is a layer on the timeline, never a change to the clips', async () => {
  await a.reset();
  await a.add('landscape.mp4');
  const second = await a.add('photo.jpg');
  const was = (await a.project()).clips, layers = async () => (await a.project()).clips.filter((c) => c.kind === 'effect').map((c) => [c.adjust.look.id, c.start, c.out - c.in]);
  await a.tool('apply_look', { look: 'mono' });
  assert.deepEqual(await layers(), [['mono', 0, 17]]);
  await a.tool('apply_look', { look: 'sepia-tone', amount: 60 });
  assert.deepEqual(await layers(), [['sepia-tone', 0, 17]]);
  await a.tool('apply_look', { look: 'none' });
  assert.deepEqual(await layers(), []);
  await a.tool('apply_look', { look: 'mono', clip_ids: [second] });
  assert.deepEqual(await layers(), [['mono', 12, 5]]);
  assert.deepEqual((await a.project()).clips.filter((c) => c.kind !== 'effect'), was);
  await a.tool('undo');
  assert.deepEqual((await a.project()).clips, was);
});

test('cuts, trims and moves land on whole frames', async () => {
  await a.reset();
  const V = await a.add('landscape.mp4');
  await a.tool('set_clip_properties', { clip_ids: [V], properties: { speed: 1.37 } });
  const cut = (await a.tool('split_clip', { time: 0.777 })).data[0];
  await a.tool('trim_clip', { clip_id: cut.right, end: 1.4142 });
  await a.tool('move_clip', { clip_id: cut.right, start: 5.4321 });
  const off = await a.page.evaluate(() => {
    const q = window.__qveDebug, p = q.editor.get().project, fps = p.canvas.fps || 30;
    return p.clips.flatMap((c) => [c.start, q.project.clipEnd(c)]).filter((t) => Math.abs(t * fps - Math.round(t * fps)) > 1e-3);
  });
  assert.deepEqual(off, []);
});

test('long words in a title template stay inside their badge', async () => {
  const r = await a.page.evaluate(() => {
    const T = window.__qveDebug.templates, canvas = { w: 1920, h: 1080 }, out = [];
    for (const t of T.TEMPLATES) {
      const own = T.placeTemplate(t, canvas);
      own.forEach((p, i) => { if (t.els[i].max && Math.abs(p.text.size - t.els[i].style.size) > 0.01) out.push(`${t.id}: its own word "${p.text.content}" got smaller`); });
      const long = { ...t, els: t.els.map((e) => (e.max ? { ...e, style: { ...e.style, content: 'Considerably longer' } } : e)) };
      T.placeTemplate(long, canvas).forEach((p, i) => { if (t.els[i].max && p.w > t.els[i].max * 1.1) out.push(`${t.id}: ${Math.round(p.w)} px wide, ${t.els[i].max} fit`); });
      if (t.pair) {
        const w = own.filter((p) => p.kind === 'text');
        const off = Math.min(...w.map((p) => p.x * 1920 - p.w / 2)) + Math.max(...w.map((p) => p.x * 1920 + p.w / 2)) - 1920;
        if (Math.abs(off) > 2) out.push(`${t.id} is ${off} px off center`);
      }
    }
    return out;
  });
  assert.deepEqual(r, []);
});
