// Performance numbers from the real app: node tests/e2e/perf.mjs [out.json]
// Startup, idle cost, playback smoothness, scrubbing, big timelines, export speed, memory.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { launch, build, settled, ROOT } from './app.mjs';
import { makeMedia, MEDIA } from './media.mjs';

const out = {};
const note = (k, v) => { out[k] = v; console.log(k.padEnd(34), typeof v === 'object' ? JSON.stringify(v) : v); };
const r1 = (n) => Math.round(n * 10) / 10;

/** Frame pacing for `ms`: average fps, slow frames, and main-thread busy time (long tasks). */
const pacing = (page, ms) => page.evaluate((ms) => new Promise((done) => {
  const gaps = []; let last = 0, long = 0;
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) long += e.duration; });
  po.observe({ entryTypes: ['longtask'] });
  const t0 = performance.now();
  const f = (t) => {
    if (last) gaps.push(t - last);
    last = t;
    if (performance.now() - t0 < ms) return requestAnimationFrame(f);
    po.disconnect();
    gaps.sort((a, b) => a - b);
    done({ fps: Math.round(gaps.length / (gaps.reduce((a, b) => a + b, 0) / 1000)), p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] * 10) / 10, slow: gaps.filter((g) => g > 34).length, longMs: Math.round(long) });
  };
  requestAnimationFrame(f);
}), ms);

const cpu = async (app, ms) => {
  await app.evaluate(({ app }) => app.getAppMetrics());
  await new Promise((r) => setTimeout(r, ms));
  const m = await app.evaluate(({ app }) => app.getAppMetrics().map((p) => ({ type: p.type, cpu: p.cpu.percentCPUUsage, mb: p.memory.workingSetSize / 1024 })));
  return { cpu: r1(m.reduce((a, p) => a + p.cpu, 0)), mb: Math.round(m.reduce((a, p) => a + p.mb, 0)) };
};

// Export speed runs in the app's own snapshot mode: Playwright records every
// request body, which makes the frame uploads more than ten times slower.
function exportSpeed(file) {
  makeMedia();
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-perf-'));
  fs.mkdirSync(path.join(box, 'media'));
  fs.copyFileSync(path.join(MEDIA, file), path.join(box, 'media', file));
  const js = `(async () => {
    const q = __qveDebug;
    q.actions.addMedia(q.editor.get().media[0]);
    q.setProject((p) => ({ ...p, clips: p.clips.map((c) => ({ ...c, adjust: { ...c.adjust, contrast: 20, saturation: 15 } })) }));
    const fps = q.editor.get().project.canvas.fps, t0 = performance.now();
    const run = await q.exporter.runExport({ name: 'perf', format: 'h264', resolution: 'source', quality: 'standard', mute: false, range: { from: 0, to: 6 } }, () => {});
    const job = await run.done;
    return { status: job.status, fps: Math.round(6 * fps / ((performance.now() - t0) / 1000)) };
  })()`;
  const electron = createRequire(import.meta.url)('electron');
  const r = spawnSync(electron, [ROOT], { encoding: 'utf8', timeout: 240_000, env: { ...process.env, QVE_DATA: box, PORT: '0', QVE_MCP_DISCOVERY: path.join(box, 'mcp.json'), QVE_SNAPSHOT: path.join(box, 's.png'), QVE_SNAPSHOT_JS: js } });
  fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const m = /SNAPSHOT_JS (.*)/.exec(r.stdout || '');
  return m ? JSON.parse(m[1]) : { status: 'failed', log: (r.stderr || '').slice(-400) };
}
note('export1080p', exportSpeed('landscape.mp4'));
note('export4k60', exportSpeed('uhd60.mp4'));

const starts = [];
for (let i = 0; i < 3; i++) { const a = await launch(); starts.push(a.readyMs); await a.close(); }
note('startupMs', Math.round(starts.sort((a, b) => a - b)[1]));

const a = await launch({ media: ['landscape.mp4', 'uhd60.mp4', 'vertical.mp4', 'photo.jpg', 'beeps.wav'] });
const { app, page } = a;
try {
  await build(page, ['landscape.mp4']);
  await settled(page, 2500);
  note('idle', await cpu(app, 4000));

  await page.evaluate(() => { __qveDebug.actions.seek(0); __qveDebug.engine.play(); });
  await page.waitForTimeout(500);
  note('play1080p', await pacing(page, 4000));
  note('playCpu', await cpu(app, 3000));
  await page.evaluate(() => __qveDebug.engine.pause());

  // How long a seek takes to show: every step waits for the video element to land.
  note('scrubMs', await page.evaluate(async () => {
    const q = __qveDebug, id = q.editor.get().project.clips[0].id, times = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      q.actions.seek(0.5 + ((i * 3.7) % 11));
      await new Promise((r) => requestAnimationFrame(r));
      const el = q.engine.elementFor(id);
      while (el.seeking) await new Promise((r) => setTimeout(r, 2));
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return { median: Math.round(times[10]), p95: Math.round(times[18]) };
  }));

  // A long edit: 240 cuts on two tracks plus titles.
  await page.evaluate(() => {
    const q = __qveDebug, P = q.project, base = q.editor.get().project;
    const media = base.tracks.find((t) => t.type === 'media');
    const names = ['landscape.mp4', 'vertical.mp4'];
    const text = P.newTrack('text', base);
    const clips = [];
    for (let i = 0; i < 200; i++) clips.push(P.newClip('video', media.id, i, 1, { media: names[i % 2], in: i % 5, out: (i % 5) + 1 }));
    for (let i = 0; i < 40; i++) clips.push(P.newClip('text', text.id, i * 5, 3, {}));
    q.setProject((p) => ({ ...P.insertTrack(p, text), clips }));
    q.actions.seek(0);
  });
  await settled(page, 2500);
  note('bigIdle', await cpu(app, 3000));
  await page.evaluate(() => __qveDebug.engine.play());
  await page.waitForTimeout(500);
  note('bigPlay', await pacing(page, 5000));
  await page.evaluate(() => __qveDebug.engine.pause());

  // Seeking through the whole long edit: main-thread cost and leftover video players.
  note('bigScrub', await page.evaluate(async () => {
    const q = __qveDebug; let worst = 0, sum = 0;
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      q.actions.seek(i + 0.5);
      await new Promise((r) => requestAnimationFrame(r));
      const d = performance.now() - t0; sum += d; worst = Math.max(worst, d);
    }
    return { avgMs: Math.round(sum / 200), worstMs: Math.round(worst), players: document.querySelectorAll('.media-host video').length };
  }));
  await page.waitForTimeout(2000);
  note('bigMemory', await cpu(app, 1000));

  // Editing cost: change one clip 60 times (like dragging a slider or a clip).
  note('bigEdit', await page.evaluate(async () => {
    const q = __qveDebug, id = q.editor.get().project.clips[50].id; let worst = 0; const t = [];
    q.actions.select([id]);
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      q.actions.updateClip(id, { scale: 100 + i });
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      t.push(performance.now() - t0); worst = Math.max(worst, performance.now() - t0);
    }
    return { avgMs: Math.round(t.reduce((a, b) => a + b, 0) / 60 * 10) / 10, worstMs: Math.round(worst) };
  }));
  // Zooming the timeline.
  const box = await page.locator('.timeline').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const zoom = pacing(page, 2500);
  for (let i = 0; i < 40; i++) {
    await page.keyboard.down('Meta'); await page.mouse.wheel(0, i < 20 ? -40 : 40); await page.keyboard.up('Meta');
    await page.waitForTimeout(30);
  }
  note('bigZoom', await zoom);
  note('errors', a.errors.length);
  if (a.errors.length) console.log(a.errors.slice(0, 10));
} finally {
  await a.close();
}
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 2));
