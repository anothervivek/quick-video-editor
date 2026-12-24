// Timeline smoothness in the real app: node tests/e2e/timeline-perf.mjs [clips] [out.json]
// Zooming, scrolling, dragging, trimming and playing with a long edit open.

import fs from 'node:fs';
import { launch, build, settled } from './app.mjs';

const N = Number(process.argv[2]) || 520;
const out = {};
const note = (k, v) => { out[k] = v; console.log(k.padEnd(14), JSON.stringify(v)); };

/** Frame pacing and main-thread cost while `act` runs. */
let cdp;
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
async function during(page, act) {
  cdp ??= await page.context().newCDPSession(page).then(async (c) => { await c.send('Performance.enable'); return c; });
  const m0 = await metrics();
  await page.evaluate(() => {
    const m = window.__pace = { gaps: [], long: 0, on: true, last: 0 };
    m.po = new PerformanceObserver((l) => { for (const e of l.getEntries()) m.long += e.duration; });
    m.po.observe({ entryTypes: ['longtask'] });
    const f = (t) => { if (m.last) m.gaps.push(t - m.last); m.last = t; if (m.on) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  await act();
  const m1 = await metrics();
  // Main-thread ms per second of the action: script, style and layout, everything.
  const per = (k) => Math.round(((m1[k] - m0[k]) * 1000) / (m1.Timestamp - m0.Timestamp));
  const cost = { busy: per('TaskDuration'), script: per('ScriptDuration'), style: per('RecalcStyleDuration'), layout: per('LayoutDuration') };
  const pace = await page.evaluate(() => {
    const m = window.__pace; m.on = false; m.po.disconnect();
    const g = m.gaps.sort((a, b) => a - b);
    return { fps: Math.round(g.length / (g.reduce((a, b) => a + b, 0) / 1000)), p95: +(g[Math.floor(g.length * 0.95)] ?? 0).toFixed(1), worst: +(g[g.length - 1] ?? 0).toFixed(1), slow: g.filter((x) => x > 34).length, longMs: Math.round(m.long) };
  });
  return { ...pace, ...cost };
}

const a = await launch({ media: ['landscape.mp4', 'vertical.mp4', 'beeps.wav', 'photo.jpg'] });
const { page } = a;
try {
  await build(page, ['landscape.mp4', 'beeps.wav']);
  await settled(page, 1500);
  await page.evaluate((N) => {
    const q = __qveDebug, P = q.project, base = q.editor.get().project;
    const media = base.tracks.find((t) => t.type === 'media'), audio = base.tracks.find((t) => t.type === 'audio');
    const over = P.newTrack('media', base), text = P.newTrack('text', base);
    const clips = [];
    const main = Math.round(N * 0.5), part = Math.round(N / 6);
    for (let i = 0; i < main; i++) clips.push(P.newClip('video', media.id, i * 2, 2, { media: i % 2 ? 'vertical.mp4' : 'landscape.mp4', in: i % 4, out: (i % 4) + 2 }));
    for (let i = 0; i < part; i++) clips.push(P.newClip('text', text.id, i * 6, 4, { text: { ...P.DEFAULT_TEXT, content: 'Title ' + i } }));
    for (let i = 0; i < part; i++) clips.push(P.newClip('image', over.id, i * 6 + 1, 3, { media: 'photo.jpg', scale: 30 }));
    for (let i = 0; i < part; i++) clips.push(P.newClip('audio', audio.id, i * 6, 5, { media: 'beeps.wav', in: i % 10, out: (i % 10) + 5 }));
    let p = P.insertTrack(P.insertTrack({ ...base, clips: [] }, over), text);
    q.setProject(() => ({ ...p, clips }));
    q.actions.seek(4);
    q.editor.set({ timelineHeight: 330 });
  }, N);
  await settled(page, 2500);
  note('clips', await page.evaluate(() => ({ clips: __qveDebug.editor.get().project.clips.length, blocks: document.querySelectorAll('.tl-clip').length, nodes: document.querySelectorAll('.timeline *').length })));

  const box = await page.locator('.tl-scroll').boundingBox();
  const mid = { x: box.x + 176 + (box.width - 176) / 2, y: box.y + 90 };
  const pps = (v) => page.evaluate((v) => __qveDebug.editor.set({ pps: v }), v);

  // Fit -> close up -> fit, anchored under the pointer.
  await page.mouse.move(mid.x, mid.y);
  note('zoom', await during(page, async () => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.down('Meta'); await page.mouse.wheel(0, i < 30 ? -12 : 12); await page.keyboard.up('Meta');
      await page.waitForTimeout(16);
    }
  }));
  await pps(60);
  await page.waitForTimeout(800);
  note('zoomClose', await during(page, async () => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.down('Meta'); await page.mouse.wheel(0, i % 30 < 15 ? -10 : 10); await page.keyboard.up('Meta');
      await page.waitForTimeout(16);
    }
  }));
  await pps(60);
  await page.waitForTimeout(800);
  note('scroll', await during(page, async () => {
    for (let i = 0; i < 90; i++) { await page.mouse.wheel(i < 45 ? 160 : -160, 0); await page.waitForTimeout(16); }
  }));
  const grab = (kind) => page.evaluate((kind) => {
    const q = __qveDebug, s = q.editor.get(), view = document.querySelector('.tl-scroll').getBoundingClientRect();
    for (const el of document.querySelectorAll('.tl-clip.' + kind)) {
      const r = el.getBoundingClientRect();
      if (r.left > view.left + 300 && r.right < view.right - 200) return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.right - 3 };
    }
    return null;
  }, kind);
  const drag = async (from, dx) => {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    for (let i = 0; i < 70; i++) { await page.mouse.move(from.x + Math.sin(i / 11) * dx, from.y); await page.waitForTimeout(16); }
    await page.mouse.move(from.x, from.y); await page.mouse.up();
  };
  const t = await grab('text');
  note('dragText', await during(page, () => drag(t, 90)));
  const v = await grab('video');
  note('dragVideo', await during(page, () => drag(v, 200)));
  note('trimText', await during(page, () => drag({ x: t.r, y: t.y }, 60)));
  await pps(null);
  await page.waitForTimeout(500);
  const w = await page.evaluate(() => { const r = document.querySelectorAll('.tl-clip.text')[40].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  note('dragFitted', await during(page, () => drag(w, 60)));
  await page.evaluate(() => { __qveDebug.actions.seek(4); __qveDebug.engine.play(); });
  await page.waitForTimeout(800);
  note('play', await during(page, () => page.waitForTimeout(3000)));
  await page.evaluate(() => __qveDebug.engine.pause());
  // What one playhead move costs the interface, without the video work.
  note('timeSetMs', await page.evaluate(() => {
    const q = __qveDebug; const t0 = performance.now();
    for (let i = 0; i < 300; i++) q.editor.set({ time: 5 + i / 60 });
    return +((performance.now() - t0) / 300).toFixed(3);
  }));
  note('errors', a.errors.filter((e) => !/photo\.jpg\/thumb/.test(e)).slice(0, 5));
} finally { await a.close(); }
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 2));
