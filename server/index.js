import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { ROOT, DATA, DIRS, SESSION_FILE, LOOKS_FILE, ensureDirs, safeJoin, uniquePath } from './paths.js';
import { listLuts, watchLuts, LUT_EXT } from './luts.js';
import { listMedia, projectsUsing, thumbnail, filmstrip, ensurePreview, trashMedia, waveform, registerProxies, MEDIA_EXT, STRIP_FRAMES } from './media.js';
import { startExport } from './export.js';
import { getJob, cancelJob } from './jobs.js';
import { startStabilize, stabilizeStatus } from './stabilize.js';
import { startReverse, reverseStatus } from './reverse.js';
import { startAudioFx, audioFxStatus, measureAudio, speechRanges, finePeaks } from './audiofx.js';
import { streamFrames } from './frames.js';
import { startRenderExport, postFrames, finishRender, warmEncoders } from './render-export.js';
import { listVoices, makeSpeech, previewSpeech } from './tts.js';
import { registerProjects } from './projects.js';
import { registerSettings } from './settings.js';
import { FFMPEG } from './bin.js';
import { startCaptions, captionsStatus, cancelCaptions } from './captions.js';
import { silences, scenes, pcm } from './smart.js';
import { modelStatus, ensureSegmenter, mediapipeWasmDir } from './models.js';
import { SFX_DIR, listSfx, useSfx } from './sfx.js';
import { extractAudio, saveRecording } from './extract.js';
import { registerVision } from './vision.js';
import { registerRecordings } from './recordings.js';
import { registerVersions } from './versions.js';
import { syncMedia } from './sync.js';
import { registerReview } from './review.js';
import { registerMcp } from './mcp/index.js';

/**
 * Start the editor's local server. `dev` serves the UI through Vite with hot
 * reload; otherwise the prebuilt UI in web/dist is served (the desktop app).
 * Resolves with the URL once it is listening.
 */
export async function startServer({ port = 5317, dev = true, host = '127.0.0.1', onNeedWindow } = {}) {
  ensureDirs();

  const app = express();
  const server = http.createServer(app);

  // Wrap async handlers so thrown errors become JSON responses.
  const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
    console.error(err.message);
    res.status(err.status || 500).json({ error: err.message });
  });

  /** Stream the raw request body into `dest` (written atomically). */
  function receiveFile(req, dest) {
    return new Promise((resolve, reject) => {
      const tmp = dest + '.uploading';
      const out = fs.createWriteStream(tmp);
      req.pipe(out);
      out.on('finish', () => { fs.renameSync(tmp, dest); resolve(dest); });
      out.on('error', reject);
      req.on('error', reject);
    });
  }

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
    const dest = uniquePath(DIRS.luts, path.basename(name, ext), ext);
    await receiveFile(req, dest);
    res.json({ id: path.basename(dest) });
  }));

  app.use('/luts', express.static(DIRS.luts, { maxAge: 0 }));

  // ---------- Media ----------
  app.get('/api/media', h(async (req, res) => res.json({ items: await listMedia(), stripFrames: STRIP_FRAMES })));

  app.post('/api/media/upload', h(async (req, res) => {
    const name = path.basename(String(req.query.name || ''));
    const ext = path.extname(name).toLowerCase();
    if (!MEDIA_EXT.has(ext)) return res.status(400).json({ error: `Unsupported file type ${ext}` });
    const dest = uniquePath(DIRS.media, path.basename(name, ext), ext);
    await receiveFile(req, dest);
    res.json({ name: path.basename(dest) });
  }));

  app.get('/api/media/:name/thumb', h(async (req, res) => res.sendFile(await thumbnail(req.params.name))));
  app.get('/api/media/:name/filmstrip', h(async (req, res) => res.sendFile(await filmstrip(req.params.name))));
  app.get('/api/media/:name/waveform', h(async (req, res) => res.json(await waveform(req.params.name))));
  app.post('/api/media/:name/prepare', h(async (req, res) => res.json({ url: await ensurePreview(req.params.name) })));
  app.get('/api/media/:name/projects', h(async (req, res) => res.json(projectsUsing(req.params.name))));
  app.delete('/api/media/:name', h(async (req, res) => {
    await trashMedia(req.params.name);
    res.json({ ok: true });
  }));

  app.use('/media', express.static(DIRS.media));
  app.use('/cache/proxy', express.static(path.join(DIRS.cache, 'proxy')));
  app.use('/cache/stab', express.static(path.join(DIRS.cache, 'stab')));
  app.use('/cache/rev', express.static(path.join(DIRS.cache, 'rev')));
  app.use('/cache/afx', express.static(path.join(DIRS.cache, 'afx')));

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
  app.get('/api/media/:name/peaks', h(async (req, res) => res.json(await finePeaks(req.params.name, req.query.rate))));

  // ---------- Sound effects, extracted audio, voiceover ----------
  app.get('/api/sfx', h(async (req, res) => res.json(await listSfx())));
  app.use('/sfx', express.static(SFX_DIR, { maxAge: '1h' }));
  app.post('/api/sfx/:id/use', h(async (req, res) => res.json(await useSfx(req.params.id))));
  app.post('/api/media/:name/extract-audio', h(async (req, res) => res.json(await extractAudio(req.params.name))));
  app.post('/api/voiceover', h(async (req, res) => res.json(await saveRecording(req, req.query.name))));

  // ---------- Text to speech ----------
  app.get('/api/tts/voices', h(async (req, res) => res.json(await listVoices())));
  app.post('/api/tts', express.json({ limit: '1mb' }), h(async (req, res) => res.json(await makeSpeech(req.body))));
  app.post('/api/tts/preview', express.json({ limit: '64kb' }), h(async (req, res) => res.type('audio/wav').send(await previewSpeech(req.body))));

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
  const wasmDir = mediapipeWasmDir();
  if (wasmDir) app.use('/ai/mediapipe/wasm', express.static(wasmDir, { maxAge: '1d', fallthrough: false }));

  // ---------- Vision tools (reframe, tracking, object cutout models; smooth slow motion) ----------
  registerVision(app, h);

  // ---------- Stabilization ----------
  app.get('/api/media/:name/stabilize', h(async (req, res) => res.json(await stabilizeStatus(req.params.name, String(req.query.level)))));
  app.post('/api/media/:name/stabilize', h(async (req, res) => res.json(await startStabilize(req.params.name, String(req.query.level)))));

  // ---------- Session (the open edit, autosaved) ----------
  app.get('/api/session', (req, res) => {
    try { res.type('json').send(fs.readFileSync(SESSION_FILE, 'utf8')); }
    catch { res.json(null); }
  });
  app.put('/api/session', express.json({ limit: '64mb' }), h((req, res) => {
    fs.writeFileSync(SESSION_FILE + '.tmp', JSON.stringify(req.body));
    fs.renameSync(SESSION_FILE + '.tmp', SESSION_FILE);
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
  app.put('/api/presets/:name', express.json({ limit: '2mb' }), h((req, res) => {
    fs.writeFileSync(presetFile(req.params.name), JSON.stringify(req.body, null, 2));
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
  app.put('/api/looks', express.json({ limit: '1mb' }), h((req, res) => {
    if (!Array.isArray(req.body) || req.body.length > 500) return res.status(400).json({ error: 'Expected a list of at most 500 looks' });
    fs.writeFileSync(LOOKS_FILE + '.tmp', JSON.stringify(req.body));
    fs.renameSync(LOOKS_FILE + '.tmp', LOOKS_FILE);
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
  warmEncoders();
  app.post('/api/render-export', express.json({ limit: '64mb' }), h(async (req, res) => res.json(await startRenderExport(req.body))));
  app.post('/api/render-export/:id/frames', h(async (req, res) => res.json(await postFrames(req.params.id, req))));
  app.post('/api/render-export/:id/finish', h(async (req, res) => res.json(await finishRender(req.params.id))));

  app.post('/api/export-lut', h(async (req, res) => {
    const ext = String(req.query.ext) === 'png' ? '.png' : '.cube';
    const dest = uniquePath(DIRS.exports, String(req.query.name || 'My Grade'), ext);
    await receiveFile(req, dest);
    res.json({ fileName: path.basename(dest) });
  }));

  // ---------- Finder helpers ----------
  app.post('/api/reveal', express.json(), h((req, res) => {
    const { folder, file } = req.body;
    if (!['luts', 'media', 'exports', 'presets'].includes(folder)) return res.status(400).json({ error: 'Unknown folder' });
    const target = file ? safeJoin(DIRS[folder], path.basename(file)) : DIRS[folder];
    spawn('open', file ? ['-R', target] : [target]);
    res.json({ ok: true });
  }));

  // ---------- MCP: AI assistants drive the editor (server/mcp, docs/MCP.md) ----------
  // Without a desktop window (npm start), a call with no editor tab open opens one in the browser.
  let lastOpen = 0;
  const mcp = registerMcp(app, {
    onNeedWindow: onNeedWindow ?? (() => {
      if (process.env.NO_OPEN || Date.now() - lastOpen < 60_000) return;
      lastOpen = Date.now();
      spawn('open', [`http://localhost:${server.address().port}`]);
    }),
  });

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

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const url = `http://localhost:${server.address().port}`;
  mcp.started(server.address().port);
  server.on('close', () => mcp.close());
  console.log(`\n  Quick Video Editor running at ${url}\n  Files: ${DATA}\n  ffmpeg: ${FFMPEG}\n`);
  return { url, server };
}

// `npm start`: run from source with hot reload and open the browser.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await startServer({ port: Number(process.env.PORT) || 5317, dev: !process.env.QVE_STATIC });
  if (!process.env.NO_OPEN) spawn('open', [url]);
}
