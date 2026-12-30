import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { ROOT, DATA, DIRS, SESSION_FILE, LOOKS_FILE, ensureDirs, safeJoin, uniquePath } from './paths.js';
import { cleanLeftovers, plainError, receiveFile, rename, writeAtomic } from './files.js';
import { openPath, openUrl, reveal } from './native.js';
import { keepCacheSmall, touchServed } from './cache.js';
import { warmEncoders } from './encoders.js';
import { guard } from './security.js';
import { listLuts, watchLuts, LUT_EXT } from './luts.js';
import { listMedia, projectsUsing, thumbnail, saveThumbnail, filmstrip, ensurePreview, trashMedia, waveform, registerProxies, MEDIA_EXT, STRIP_FRAMES } from './media.js';
import { startExport } from './export.js';
import { getJob, cancelJob } from './jobs.js';
import { startStabilize, stabilizeStatus } from './stabilize.js';
import { startReverse, reverseStatus } from './reverse.js';
import { startAudioFx, audioFxStatus, measureAudio, speechRanges, finePeaks, soundSamples } from './audiofx.js';
import { streamFrames } from './frames.js';
import { startRenderExport, postFrames, finishRender } from './render-export.js';
import { installedFonts } from './fonts.js';
import { listVoices, makeSpeech, previewSpeech } from './tts.js';
import { PROJECTS_DIR, registerProjects } from './projects.js';
import { registerSettings } from './settings.js';
import { FFMPEG } from './bin.js';
import { startCaptions, captionsStatus, cancelCaptions } from './captions.js';
import { silences, scenes, pcm } from './smart.js';
import { MODELS_DIR, modelStatus, ensureSegmenter, mediapipeWasmDir } from './models.js';
import { SFX_DIR, listSfx, useSfx } from './sfx.js';
import { extractAudio, saveRecording } from './extract.js';
import { registerVision } from './vision.js';
import { registerVoices } from './voices.js';
import { registerUpscale } from './upscale.js';
import { registerMattes } from './mattes.js';
import { registerPreviews } from './previews.js';
import { registerBestCutout } from './cutout-best.js';
import { registerCapcut } from './capcut.js';
import { registerUpdate } from './update.js';
import { registerRecordings } from './recordings.js';
import { registerVersions } from './versions.js';
import { syncMedia } from './sync.js';
import { registerReview } from './review.js';
import { registerShaders } from './shaders.js';
import { registerMcp } from './mcp/index.js';

// A forgotten promise somewhere must not end the app with an unsaved edit.
process.on('unhandledRejection', (err) => console.error('Unhandled:', err));

/**
 * Start the editor's local server. `dev` serves the UI through Vite with hot
 * reload; otherwise the prebuilt UI in web/dist is served (the desktop app).
 * Resolves with the URL once it is listening.
 */
export async function startServer({ port = 5317, dev = true, host = '127.0.0.1', onNeedWindow } = {}) {
  ensureDirs();

  const app = express();
  app.disable('x-powered-by');
  // Sound settings with many keyframes travel in the address (audiofx.js).
  const server = http.createServer({ maxHeaderSize: 1 << 20 }, app);
  // More ports for a page in a browser (security.js): { ports } with at least `n` of them.
  const lanes = [];
  app.get('/api/lanes', (req, res, next) => Promise.all(Array.from({ length: Math.max(1, Math.min(40, Number(req.query.n) || 1)) }, (_, i) => (lanes[i] ??= new Promise((resolve, reject) => {
    const extra = http.createServer({ maxHeaderSize: 1 << 20 }, app);
    Object.assign(extra, { requestTimeout: 0, pagePort: server.address().port });
    extra.once('error', (err) => { lanes[i] = undefined; reject(err); });
    extra.listen(0, host, () => resolve(extra));
  })))).then((all) => res.json({ ports: all.map((s) => s.address().port) }), next));
  server.on('close', () => { for (const l of lanes) l?.then((s) => { s.closeAllConnections(); s.close(); }, () => {}); });
  server.requestTimeout = 0; // importing a huge file from a slow disk may take longer than Node's 5 minutes
  app.use(guard);

  // Wrap async handlers so thrown errors become JSON responses.
  const failed = (err, res) => {
    const status = err.code === 'ENOSPC' ? 507 : err.status || 500;
    if (status >= 500) console.error(err.message);
    if (res.headersSent) res.destroy();
    else res.status(status).json({ error: plainError(err) });
  };
  const h = (fn) => async (req, res) => { try { await fn(req, res); } catch (err) { failed(err, res); } };

  // ---------- LUTs ----------
  app.get('/api/luts', h((req, res) => res.json(listLuts())));

  const lutListeners = new Set();
  app.get('/api/luts/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    lutListeners.add(res);
    req.on('close', () => lutListeners.delete(res));
  });
  watchLuts(() => { for (const res of lutListeners) res.write('data: changed\n\n'); });

  app.post('/api/luts/upload', h(async (req, res) => {
    const name = path.basename(String(req.query.name || ''));
    const ext = path.extname(name).toLowerCase();
    if (!LUT_EXT.has(ext)) return res.status(400).json({ error: 'LUTs must be .png, .cube or .jpg' });
    const dest = await receiveFile(req, DIRS.luts, () => uniquePath(DIRS.luts, path.parse(name).name, ext));
    res.json({ id: path.basename(dest) });
  }));

  app.use('/luts', express.static(DIRS.luts, { maxAge: 0 }));

  // ---------- Media ----------
  app.get('/api/media', h(async (req, res) => res.json({ items: await listMedia(), stripFrames: STRIP_FRAMES })));

  app.post('/api/media/upload', h(async (req, res) => {
    const name = path.basename(String(req.query.name || ''));
    const ext = path.extname(name).toLowerCase();
    if (!MEDIA_EXT.has(ext)) return res.status(400).json({ error: `Unsupported file type ${ext}` });
    const dest = await receiveFile(req, DIRS.media, () => uniquePath(DIRS.media, path.parse(name).name, ext));
    res.json({ name: path.basename(dest) });
  }));

  app.get('/api/media/:name/thumb', h(async (req, res) => {
    const file = await thumbnail(req.params.name);
    if (file) res.sendFile(file); else res.status(204).end(); // a 3D model nobody drew yet
  }));
  app.put('/api/media/:name/thumb', express.raw({ type: 'image/jpeg', limit: '2mb' }), h(async (req, res) => { await saveThumbnail(req.params.name, req.body); res.json({ ok: true }); }));
  app.get('/api/media/:name/filmstrip', h(async (req, res) => res.sendFile(await filmstrip(req.params.name))));
  app.get('/api/media/:name/waveform', h(async (req, res) => res.json(await waveform(req.params.name))));
  app.post('/api/media/:name/prepare', h(async (req, res) => res.json({ url: await ensurePreview(req.params.name) })));
  app.get('/api/media/:name/projects', h(async (req, res) => res.json(projectsUsing(req.params.name))));
  app.delete('/api/media/:name', h(async (req, res) => {
    await trashMedia(req.params.name);
    res.json({ ok: true });
  }));

  app.use('/media', express.static(DIRS.media));
  for (const sub of ['proxy', 'stab', 'rev', 'afx']) {
    const dir = path.join(DIRS.cache, sub);
    app.use(`/cache/${sub}`, touchServed(dir), express.static(dir));
  }

  // Raw RGBA source frames for the exporter's renderer (frames.js).
  app.get('/api/frames', h(streamFrames));

  // ---------- Reversed copies ----------
  app.get('/api/media/:name/reverse', h(async (req, res) => res.json(await reverseStatus(req.params.name))));
  app.post('/api/media/:name/reverse', h(async (req, res) => res.json(await startReverse(req.params.name))));

  // ---------- Processed sound for the preview (noise reduction, voice effects) ----------
  app.get('/api/media/:name/afx', h(async (req, res) => res.json(await audioFxStatus(req.params.name, req.query))));
  app.post('/api/media/:name/afx', h(async (req, res) => res.json(await startAudioFx(req.params.name, req.query))));
  app.get('/api/media/:name/loudness', h(async (req, res) => res.json(await measureAudio(req.params.name, req.query))));
  app.get('/api/media/:name/speech', h(async (req, res) => res.json(await speechRanges(req.params.name, req.query))));
  app.get('/api/media/:name/sound', h((req, res) => soundSamples(req.params.name, req.query, res)));
  app.get('/api/media/:name/peaks', h(async (req, res) => res.json(await finePeaks(req.params.name, req.query.rate))));

  // ---------- Sound effects, extracted audio, voiceover ----------
  app.get('/api/sfx', h(async (req, res) => res.json(await listSfx())));
  app.use('/sfx', express.static(SFX_DIR, { maxAge: '1h' }));
  app.post('/api/sfx/:id/use', h(async (req, res) => res.json(await useSfx(req.params.id))));
  app.post('/api/media/:name/extract-audio', h(async (req, res) => res.json(await extractAudio(req.params.name))));
  app.post('/api/voiceover', h(async (req, res) => res.json(await saveRecording(req, req.query.name))));

  app.get('/api/fonts', h(async (req, res) => res.json(await installedFonts(req.query.fresh === '1'))));

  // ---------- Text to speech ----------
  /** Aborted when the page stops waiting for the answer. */
  const gone = (res) => { const a = new AbortController(); res.on('close', () => { if (!res.writableEnded) a.abort(); }); return a.signal; };
  app.get('/api/tts/voices', h(async (req, res) => res.json(await listVoices())));
  app.post('/api/tts', express.json({ limit: '1mb' }), h(async (req, res) => res.json(await makeSpeech(req.body, gone(res)))));
  app.post('/api/tts/preview', express.json({ limit: '64kb' }), h(async (req, res) => res.type('audio/wav').send(await previewSpeech(req.body, gone(res)))));

  // ---------- AI (on-device models, smart tools) ----------
  app.post('/api/captions', express.json({ limit: '1mb' }), h(async (req, res) => res.json(startCaptions(req.body))));
  app.get('/api/captions/:id', h(async (req, res) => res.json(captionsStatus(req.params.id))));
  app.post('/api/captions/:id/cancel', h(async (req, res) => res.json(cancelCaptions(req.params.id))));
  app.get('/api/ai/models', h(async (req, res) => res.json(modelStatus())));
  app.get('/api/ai/segmenter.tflite', h(async (req, res) => res.sendFile(await ensureSegmenter(), { maxAge: '1y' })));
  app.get('/api/ai/silences', h(async (req, res) => res.json(await silences(req, res))));
  app.get('/api/ai/scenes', h(async (req, res) => res.json(await scenes(req, res))));
  app.get('/api/ai/pcm', h(pcm));
  app.post('/api/sync', express.json({ limit: '1mb' }), h(async (req, res) => res.json(await syncMedia(req.body))));
  // Edit check (black frames) and "Send to editing app" timelines (review.js).
  registerReview(app, h, express);
  registerShaders(app, h, express);
  const wasmDir = mediapipeWasmDir();
  if (wasmDir) app.use('/ai/mediapipe/wasm', express.static(wasmDir, { maxAge: '1d', fallthrough: false }));

  // ---------- Vision tools (reframe, tracking, object cutout models; smooth slow motion) ----------
  registerVision(app, h);
  registerVoices(app, h);
  registerUpscale(app, h);
  registerMattes(app, h);
  registerPreviews(app, h);
  registerBestCutout(app, h);
  registerCapcut(app, h);
  registerUpdate(app, h);

  // ---------- Stabilization ----------
  app.get('/api/media/:name/stabilize', h(async (req, res) => res.json(await stabilizeStatus(req.params.name, String(req.query.level)))));
  app.post('/api/media/:name/stabilize', h(async (req, res) => res.json(await startStabilize(req.params.name, String(req.query.level)))));

  // ---------- Session (the open edit, autosaved) ----------
  app.get('/api/session', h(async (req, res) => {
    let text;
    try { text = fs.readFileSync(SESSION_FILE, 'utf8'); } catch { return res.json(null); }
    try { JSON.parse(text); } catch {
      // Damaged (a disk problem): keep it for a rescue and start with an empty edit.
      await rename(SESSION_FILE, `${SESSION_FILE}.damaged-${Date.now()}`).catch(() => {});
      return res.json(null);
    }
    res.type('json').send(text);
  }));
  app.put('/api/session', express.json({ limit: '64mb' }), h(async (req, res) => {
    await writeAtomic(SESSION_FILE, JSON.stringify(req.body));
    res.json({ ok: true });
  }));

  // ---------- Saved projects + frame stills (projects.js), settings, preview proxies ----------
  registerProjects(app, h);
  // Screen / camera recordings; version history, crash recovery and relinking missing media.
  registerRecordings(app, h);
  registerVersions(app, h);
  registerSettings(app, h);
  registerProxies(app, h, express);

  // ---------- Presets ----------
  const presetFile = (name) => safeJoin(DIRS.presets, path.basename(name).replace(/\.json$/i, '') + '.json');

  app.get('/api/presets', h((req, res) => {
    const items = fs.readdirSync(DIRS.presets)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const stat = fs.statSync(path.join(DIRS.presets, f));
          return { name: f.slice(0, -5), params: JSON.parse(fs.readFileSync(path.join(DIRS.presets, f), 'utf8')), mtime: stat.mtimeMs };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    res.json(items);
  }));
  app.put('/api/presets/:name', express.json({ limit: '2mb' }), h(async (req, res) => {
    await writeAtomic(presetFile(req.params.name), JSON.stringify(req.body, null, 2));
    res.json({ ok: true });
  }));
  app.delete('/api/presets/:name', h((req, res) => {
    fs.rmSync(presetFile(req.params.name), { force: true });
    res.json({ ok: true });
  }));

  // ---------- My looks (color looks saved by the user or installed from a pack) ----------
  app.get('/api/looks', h((req, res) => {
    try { const list = JSON.parse(fs.readFileSync(LOOKS_FILE, 'utf8')); res.json(Array.isArray(list) ? list : []); } catch { res.json([]); }
  }));
  app.put('/api/looks', express.json({ limit: '1mb' }), h(async (req, res) => {
    if (!Array.isArray(req.body) || req.body.length > 500) return res.status(400).json({ error: 'Expected a list of at most 500 looks' });
    await writeAtomic(LOOKS_FILE, JSON.stringify(req.body));
    res.json({ ok: true });
  }));

  // ---------- Export ----------
  app.post('/api/export', express.json({ limit: '256mb' }), h(async (req, res) => res.json(await startExport(req.body))));
  app.get('/api/export/:id', (req, res) => {
    const job = getJob(req.params.id);
    job ? res.json(job) : res.status(404).json({ error: 'No such job' });
  });
  app.post('/api/export/:id/cancel', (req, res) => res.json(cancelJob(req.params.id)));

  // Frame-input export: the browser renders, ffmpeg encodes (render-export.js).
  app.post('/api/render-export', express.json({ limit: '64mb' }), h(async (req, res) => res.json(await startRenderExport(req.body))));
  app.post('/api/render-export/:id/frames', h(async (req, res) => res.json(await postFrames(req.params.id, req))));
  app.post('/api/render-export/:id/finish', h(async (req, res) => res.json(await finishRender(req.params.id))));

  app.post('/api/export-lut', h(async (req, res) => {
    const ext = String(req.query.ext) === 'png' ? '.png' : '.cube';
    const dest = await receiveFile(req, DIRS.exports, () => uniquePath(DIRS.exports, String(req.query.name || 'My Grade'), ext));
    res.json({ fileName: path.basename(dest) });
  }));

  // ---------- Finder / Explorer helpers ----------
  app.post('/api/reveal', express.json(), h((req, res) => {
    const { folder, file } = req.body ?? {};
    if (!['luts', 'media', 'exports', 'presets'].includes(folder)) return res.status(400).json({ error: 'Unknown folder' });
    const target = file ? safeJoin(DIRS[folder], path.basename(String(file))) : DIRS[folder];
    if (!fs.existsSync(target)) return res.status(404).json({ error: 'The file is gone' });
    if (file) reveal(target); else openPath(target);
    res.json({ ok: true });
  }));

  // ---------- MCP: AI assistants drive the editor (server/mcp, docs/MCP.md) ----------
  // Without a desktop window (npm start), a call with no editor tab open opens one in the browser.
  let lastOpen = 0;
  const mcp = registerMcp(app, {
    onNeedWindow: onNeedWindow ?? (() => {
      if (process.env.NO_OPEN || Date.now() - lastOpen < 60_000) return;
      lastOpen = Date.now();
      openUrl(`http://localhost:${server.address().port}`);
    }),
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---------- Frontend ----------
  if (dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: path.join(ROOT, 'vite.config.js'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(ROOT, 'web', 'dist');
    app.use(express.static(dist));
    app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // Errors outside our handlers (a body that isn't JSON or is too big, a missing file).
  app.use((err, req, res, next) => failed(err, res));

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  // On Windows "localhost" tries IPv6 first, which costs a moment for every connection.
  const url = `http://${process.platform === 'win32' ? '127.0.0.1' : 'localhost'}:${server.address().port}`;
  mcp.started(server.address().port);
  server.on('close', () => mcp.close());
  // Housekeeping, once the editor is up and has loaded.
  setTimeout(() => {
    cleanLeftovers([DATA, ...Object.values(DIRS), PROJECTS_DIR, MODELS_DIR]);
    warmEncoders();
  }, 4000).unref();
  keepCacheSmall();
  console.log(`\n  Quick Video Editor running at ${url}\n  Files: ${DATA}\n  ffmpeg: ${FFMPEG}\n`);
  return { url, server };
}

// `npm start`: run from source with hot reload and open the browser.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await startServer({ port: Number(process.env.PORT) || 5317, dev: !process.env.QVE_STATIC });
  if (!process.env.NO_OPEN) openUrl(url);
}
