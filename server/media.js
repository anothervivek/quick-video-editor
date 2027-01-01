import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, DIRS } from './paths.js';
import { FFMPEG, FFPROBE, spawnTool, run } from './bin.js';
import { FIRST, work } from './work.js';
import { copyArgs } from './encoders.js';
import { rename, writeAtomic } from './files.js';
import { trashFile } from './native.js';
import { touch, touchServed } from './cache.js';
import { checkGlb } from './glb.js';

export { run } from './bin.js';

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mts', '.mxf']);
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.aif', '.aiff', '.opus']);
export const MODEL_EXT = new Set(['.glb']);
export const MEDIA_EXT = new Set([...VIDEO_EXT, ...IMAGE_EXT, ...AUDIO_EXT, ...MODEL_EXT]);
const BROWSER_AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus']);

/** 'video' | 'image' | 'audio' | 'model', from the file extension. */
export function mediaKind(name) {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXT.has(ext) ? 'image' : AUDIO_EXT.has(ext) ? 'audio' : MODEL_EXT.has(ext) ? 'model' : 'video';
}
const BROWSER_CODECS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const HDR_TRANSFERS = new Set(['arib-std-b67', 'smpte2084']);

function parseRate(rate) {
  if (!rate) return 0;
  const [n, d] = String(rate).split('/').map(Number);
  return d ? n / d : n;
}

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
/** What a file is found by: its place in the data folder, not where that folder is, so a moved or copied folder keeps its copies. */
function cacheKey(file, stat) {
  const inside = path.relative(DATA, file);
  return sha(`${inside.startsWith('..') || path.isAbsolute(inside) ? file : inside.split(path.sep).join('/')}|${stat.size}|${Math.floor(stat.mtimeMs / 1000)}`);
}
/** The key up to 0.9.0. Copies made under it are still good: `info.key` names them, `info.id` finds the info. */
const oldKey = (file, stat) => sha(`${file}|${stat.size}|${stat.mtimeMs}`);

/** Run at most `n` of the given jobs at once. */
function limiter(n) {
  let active = 0;
  const waiting = [];
  return async (job) => {
    if (active < n) active++;
    else await new Promise((r) => waiting.push(r));
    try { return await job(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}
const probeSlot = limiter(6); // a folder with hundreds of new files must not start hundreds of ffprobes
const quick = limiter(4); // pictures and waves for the library and the timeline: short, so they don't wait behind the copies (work.js)

// What ffprobe said is kept between runs, so opening a big library costs nothing.
const PROBE_FILE = path.join(DIRS.cache, 'probe.json');
const PROBE_VERSION = 2; // raise it when the facts below change
let probeCache = null; // key -> info, or a Promise while probing
let probeSave = null;

function loadProbes() {
  if (probeCache) return probeCache;
  probeCache = new Map();
  try {
    const saved = JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8'));
    if (saved.version === PROBE_VERSION) for (const info of saved.items) probeCache.set(info.id ?? info.key, info);
  } catch { /* first run, or unreadable: probe again */ }
  return probeCache;
}

function saveProbes() {
  probeSave ??= setTimeout(() => {
    probeSave = null;
    const items = [...probeCache.values()].filter((i) => !(i instanceof Promise)).slice(-5000);
    writeAtomic(PROBE_FILE, JSON.stringify({ version: PROBE_VERSION, items })).catch(() => { /* only a cache */ });
  }, 1500).unref();
}

/** ffprobe a file and return the facts the editor needs. Cached by name, size and date. */
export async function probe(file) {
  const stat = fs.statSync(file);
  const key = cacheKey(file, stat);
  const cache = loadProbes();
  if (!cache.has(key)) {
    const known = cache.get(oldKey(file, stat));
    if (known && !known.id) {
      cache.delete(known.key);
      cache.set(key, { ...known, id: key });
      saveProbes();
      return cache.get(key);
    }
    const job = probeSlot(() => probeFile(file, stat, key));
    cache.set(key, job);
    job.then((info) => { info.id = key; cache.set(key, info); saveProbes(); }, () => cache.delete(key));
  }
  return cache.get(key);
}

async function probeFile(file, stat, key) {
  if (mediaKind(file) === 'model') {
    return {
      key, kind: 'model', size: stat.size, duration: 0, width: 0, height: 0, fps: 0, codec: 'glb', pixFmt: null, colorSpace: null, colorRange: null,
      colorTransfer: null, hasAudio: false, audioChannels: 0, hdr: false, needsProxy: false, ...await checkGlb(file, stat.size),
    };
  }
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const json = JSON.parse(stdout);
  const v = json.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = json.streams.find((s) => s.codec_type === 'audio');
  const kind = mediaKind(file);
  if (kind === 'audio') {
    if (!a) throw new Error('No audio stream');
    const info = {
      key, kind, size: stat.size, duration: Number(json.format.duration || a.duration || 0),
      width: 0, height: 0, fps: 0, codec: a.codec_name, pixFmt: null, colorSpace: null, colorRange: null,
      colorTransfer: null, hasAudio: true, audioChannels: Number(a.channels) || 0, hdr: false, needsProxy: !BROWSER_AUDIO.has(path.extname(file).toLowerCase()),
    };
    return info;
  }
  if (!v) throw new Error('No video stream');

  const rotation = Number(v.side_data_list?.find((s) => s.rotation != null)?.rotation ?? v.tags?.rotate ?? 0);
  const sideways = Math.abs(rotation) % 180 === 90;
  const info = {
    key,
    kind,
    size: stat.size,
    duration: kind === 'image' ? 0 : Number(json.format.duration || v.duration || 0),
    width: sideways ? v.height : v.width,
    height: sideways ? v.width : v.height,
    fps: parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || 30,
    codec: v.codec_name,
    pixFmt: v.pix_fmt,
    colorSpace: v.color_space || null,
    colorRange: v.color_range || null,
    colorTransfer: v.color_transfer || null,
    hasAudio: kind === 'video' && !!a,
    audioChannels: Number(a?.channels) || 0,
  };
  if (kind === 'image') {
    info.fps = 0;
    if (!info.width) Object.assign(info, webpSize(file)); // ffmpeg can't read animated WebP
    // Phones store photos sideways with a note how to turn them; the browser turns them, ffmpeg doesn't.
    const turn = exifOrientation(file);
    if (turn > 1) info.orientation = turn;
    if (turn > 4) [info.width, info.height] = [info.height, info.width];
  }
  info.hdr = HDR_TRANSFERS.has(info.colorTransfer);
  info.needsProxy = kind === 'video' && (!BROWSER_CODECS.has(info.codec) || info.hdr);
  return info;
}

/** The first `n` bytes of a file. */
function head(file, n) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, 0)); } finally { fs.closeSync(fd); }
}

/** EXIF orientation of a JPEG: 1 (upright) to 8. */
export function exifOrientation(file) {
  const b = head(file, 128 * 1024);
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + b.readUInt16BE(at + 2)) {
    if (b[at + 1] !== 0xe1 || b.toString('latin1', at + 4, at + 10) !== 'Exif\0\0') continue;
    const t = at + 10; // the TIFF header; offsets count from here
    if (t + 8 > b.length) return 1;
    const le = b.toString('latin1', t, t + 2) === 'II';
    const u16 = (o) => (o + 2 > b.length ? 0 : le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const ifd = t + (le ? b.readUInt32LE(t + 4) : b.readUInt32BE(t + 4));
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
    }
    return 1;
  }
  return 1;
}
const TURN = { 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=0', 6: 'transpose=1', 7: 'transpose=3', 8: 'transpose=2' };

/** Canvas size of an extended (animated) WebP. */
function webpSize(file) {
  const b = head(file, 30);
  if (b.length < 30 || b.toString('latin1', 12, 16) !== 'VP8X') throw new Error('Could not read the picture');
  return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
}

/** Filter to append when a clip has an odd width or height, which 4:2:0 encoders refuse. */
export const evenCrop = (info) => (info.width % 2 || info.height % 2 ? ',crop=trunc(iw/2)*2:trunc(ih/2)*2' : '');

/**
 * How ffmpeg should turn this clip's YUV into RGB. Untagged HD is treated as
 * BT.709 and SD as BT.601, the same guess browsers make.
 */
export function inputColor(info) {
  const map = { bt709: 'bt709', smpte170m: 'bt601', bt470bg: 'bt601', bt2020nc: 'bt2020', bt2020c: 'bt2020', smpte240m: 'smpte240m' };
  const matrix = map[info.colorSpace] || (info.height >= 720 ? 'bt709' : 'bt601');
  const range = info.colorRange === 'pc' ? 'pc' : 'tv';
  return { matrix, range };
}

export function mediaPath(name) {
  const base = path.basename(String(name));
  const full = path.join(DIRS.media, base);
  // '..' would be the whole data folder; hidden files are never clips.
  if (base.startsWith('.') || !fs.statSync(full, { throwIfNoEntry: false })?.isFile()) throw Object.assign(new Error('Clip not found'), { status: 404 });
  return full;
}

/** A file we are still writing ("Voice.m4a.part.m4a"); "talk.part2.mp4" is somebody's clip. */
export const unfinished = (name) => /\.(mp4|m4a)\.part\.\1$/i.test(name);

export async function listMedia() {
  const files = fs.readdirSync(DIRS.media).filter((f) => !f.startsWith('.') && !unfinished(f) && MEDIA_EXT.has(path.extname(f).toLowerCase()));
  const items = await Promise.all(files.map(async (name) => {
    try {
      return { name, ...(await probe(path.join(DIRS.media, name))), mtime: fs.statSync(path.join(DIRS.media, name)).mtimeMs };
    } catch (err) {
      return { name, kind: mediaKind(name), error: err.message };
    }
  }));
  return items.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
}

/** Names of the saved projects that use a media file. */
export function projectsUsing(name) {
  const dir = path.join(DATA, 'projects');
  if (!fs.existsSync(dir)) return [];
  const needle = JSON.stringify(path.basename(name));
  return fs.readdirSync(dir).filter((f) => f.endsWith('.qve.json') && fs.readFileSync(path.join(dir, f), 'utf8').includes(needle)).map((f) => f.slice(0, -'.qve.json'.length));
}

/** Move a clip to the Trash (recoverable) and drop its cached previews. */
export async function trashMedia(name) {
  const file = mediaPath(name);
  const info = await probe(file).catch(() => null);
  await trashFile(file);
  if (!info) return;
  for (const sub of ['thumbs', 'strips', 'proxy', 'proxy-lo', 'waves', 'stab', 'rev', 'afx']) {
    const dir = path.join(DIRS.cache, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.startsWith(info.key)) try { fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch { /* still playing: cache.js removes it later */ }
  }
}

const pending = new Map();
/** Run `make(outPath)` once per output path, even if requested concurrently. */
export function once(outPath, make) {
  if (fs.existsSync(outPath)) { touch(outPath); return Promise.resolve(outPath); }
  if (!pending.has(outPath)) {
    const tmp = outPath + '.part' + path.extname(outPath);
    const job = make(tmp)
      .then(() => rename(tmp, outPath))
      .then(() => outPath)
      .catch((err) => { fs.rmSync(tmp, { force: true }); throw err; })
      .finally(() => pending.delete(outPath));
    pending.set(outPath, job);
  }
  return pending.get(outPath);
}

export async function thumbnail(name) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (info.kind === 'audio') throw Object.assign(new Error('Audio has no thumbnail'), { status: 404 });
  const out = path.join(DIRS.cache, 'thumbs', info.key + '.jpg');
  if (info.kind === 'model') return fs.existsSync(out) ? (touch(out), out) : null; // drawn by the page (saveThumbnail)
  const still = (tmp, input, vf) => quick(() => run(FFMPEG, ['-v', 'error', '-y', ...input, '-i', file, '-frames:v', '1', '-vf', vf, '-q:v', '4', tmp]));
  if (info.kind === 'image') {
    // No -ss here: seeking in a JPEG skips its only frame. Long, thin pictures stay a sane size.
    const k = Math.min(320 / info.width, 640 / info.height);
    const size = [info.width, info.height].map((n) => Math.max(2, Math.round((n * k) / 2) * 2)).join(':');
    const vf = [TURN[info.orientation], `scale=${size}`].filter(Boolean).join(',');
    // A picture only the browser can read (animated WebP) is its own thumbnail.
    return once(out, (tmp) => still(tmp, ['-noautorotate'], vf)).catch(() => file);
  }
  const at = Math.min(1, info.duration * 0.1);
  return once(out, async (tmp) => {
    await still(tmp, ['-ss', at.toFixed(3)], 'scale=320:-2');
    // The picture can end before the sound does: then take the first frame.
    if (!fs.existsSync(tmp)) await still(tmp, [], 'scale=320:-2');
  });
}

/** Keep the picture the page drew of a 3D model (a JPEG). */
export async function saveThumbnail(name, jpeg) {
  const info = await probe(mediaPath(name));
  if (info.kind !== 'model') throw Object.assign(new Error('Only 3D models get their thumbnail this way'), { status: 400 });
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) throw Object.assign(new Error('Not a JPEG'), { status: 400 });
  const dir = path.join(DIRS.cache, 'thumbs');
  fs.mkdirSync(dir, { recursive: true });
  await writeAtomic(path.join(dir, info.key + '.jpg'), jpeg);
}

export const STRIP_FRAMES = 30;

/** One JPEG holding STRIP_FRAMES evenly spaced frames side by side, for the timeline. */
export async function filmstrip(name) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (info.kind !== 'video') return thumbnail(name);
  const out = path.join(DIRS.cache, 'strips', info.key + '.jpg');
  const fps = (STRIP_FRAMES / Math.max(info.duration, 0.1)).toFixed(6);
  const fast = info.duration > 60 ? ['-skip_frame', 'nokey'] : [];
  return once(out, (tmp) => quick(() => run(FFMPEG, [
    '-v', 'error', '-y', ...fast, '-i', file,
    '-vf', `fps=${fps},scale=-2:90,tile=${STRIP_FRAMES}x1`,
    '-frames:v', '1', '-q:v', '5', tmp,
  ])));
}

/**
 * Clips the browser can't play (ProRes, HDR...) get an H.264 preview copy.
 * HDR is converted with the same matrix the exporter uses, so the preview
 * shows exactly the RGB that the grade will be applied to on export.
 */
export async function ensurePreview(name) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (!info.needsProxy) return `/media/${encodeURIComponent(name)}`;
  if (info.kind === 'audio') {
    const out = path.join(DIRS.cache, 'proxy', info.key + '.m4a');
    await once(out, (tmp) => work(() => run(FFMPEG, ['-v', 'error', '-y', '-i', file, '-vn', '-c:a', 'aac', '-b:a', '192k', '-f', 'mp4', tmp]), FIRST));
    return `/cache/proxy/${info.key}.m4a`;
  }
  const out = path.join(DIRS.cache, 'proxy', info.key + '.mp4');
  const { matrix, range } = inputColor(info);
  await once(out, async (tmp) => {
    const enc = await copyArgs({ w: info.width, h: info.height, rate: 20e6 });
    return work(() => run(FFMPEG, [
    '-v', 'error', '-y', '-i', file,
    '-vf', `scale=in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int,format=gbrp16le,` +
      'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p' + evenCrop(info),
    ...enc,
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp,
    ]), FIRST);
  });
  return `/cache/proxy/${info.key}.mp4`;
}

export const WAVE_RATE = 50; // peaks per second

/** The loudest sample (0..32768) of every 1/`rate` second. */
export function readPeaks(file, rate) {
  return new Promise((resolve, reject) => {
    const per = 40;
    const proc = spawnTool(FFMPEG, ['-v', 'error', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', String(rate * per), '-f', 's16le', 'pipe:1']);
    const peaks = [];
    let max = 0, count = 0, carry = null;
    proc.stderr.resume();
    proc.stdout.on('data', (chunk) => {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = buf.length - (buf.length % 2);
      carry = usable < buf.length ? buf.subarray(usable) : null;
      for (let i = 0; i < usable; i += 2) {
        const v = Math.abs(buf.readInt16LE(i));
        if (v > max) max = v;
        if (++count === per) { peaks.push(max); max = 0; count = 0; }
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (count) peaks.push(max);
      code === 0 ? resolve(peaks) : reject(new Error('Could not read the sound'));
    });
  });
}

/** Peak levels (0..1) at WAVE_RATE per second, for drawing audio clips. */
export async function waveform(name) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (!info.hasAudio) return { rate: WAVE_RATE, peaks: [] };
  const out = path.join(DIRS.cache, 'waves', info.key + '.json');
  await once(out, async (tmp) => {
    const peaks = (await quick(() => readPeaks(file, WAVE_RATE))).map((p) => Math.round((p / 32768) * 1000) / 1000);
    fs.writeFileSync(tmp, JSON.stringify({ rate: WAVE_RATE, peaks }));
  });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

// ---------------------------------------------------------------- preview proxies
// Lightweight copies of big videos for smooth editing: the preview player plays
// them in place of the original; exports always decode the original
// (frames.js), so the output keeps full quality.
//
//   GET  /api/media/:name/proxy?size=960  -> { state: none|running|done|error, progress, url? }
//   POST /api/media/:name/proxy?size=960  -> start making it (once) and answer the status
//
// .cache/proxy-lo/<key>_<size>.mp4: longest side `size`, BT.709 like the
// preview proxies, a keyframe every half second for quick scrubbing.

const PROXY_SIZES = new Set([640, 960, 1280, 1920]);
const proxyJobs = new Map(); // `${key}_${size}` -> { state, progress, error }
const proxyDir = () => path.join(DIRS.cache, 'proxy-lo');

function proxySize(v) {
  const n = Number(v);
  if (!PROXY_SIZES.has(n)) throw Object.assign(new Error('Unsupported proxy size'), { status: 400 });
  return n;
}

export async function proxyStatus(name, sizeParam) {
  const size = proxySize(sizeParam);
  const info = await probe(mediaPath(name));
  if (info.kind !== 'video') throw Object.assign(new Error('Only videos get proxies'), { status: 400 });
  const id = `${info.key}_${size}`;
  if (fs.existsSync(path.join(proxyDir(), id + '.mp4'))) return { state: 'done', progress: 1, url: `/cache/proxy-lo/${id}.mp4` };
  const job = proxyJobs.get(id);
  return job ? { state: job.state, progress: job.progress, error: job.error } : { state: 'none', progress: 0 };
}

export async function startProxy(name, sizeParam) {
  const status = await proxyStatus(name, sizeParam);
  if (status.state === 'done' || status.state === 'running') return status;
  const size = proxySize(sizeParam);
  const file = mediaPath(name);
  const info = await probe(file);
  const id = `${info.key}_${size}`;
  const running = proxyJobs.get(id); // another request may have started it meanwhile
  if (running?.state === 'running') return { state: 'running', progress: running.progress, error: null };
  const job = { state: 'running', progress: 0, error: null };
  proxyJobs.set(id, job);
  fs.mkdirSync(proxyDir(), { recursive: true });
  const out = path.join(proxyDir(), id + '.mp4');
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const { matrix, range } = inputColor(info);
  const landscape = info.width >= info.height;
  const scale = landscape ? `${size}:-2` : `-2:${size}`;
  const fps = Math.min(60, info.fps || 30);
  const [pw, ph] = landscape ? [size, size * info.height / info.width] : [size * info.width / info.height, size];
  const args = [
    '-hide_banner', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', file,
    '-vf', `scale=${scale}:in_color_matrix=${matrix}:in_range=${range}:out_color_matrix=bt709:out_range=tv:flags=bicubic,format=yuv420p`,
    ...await copyArgs({ w: pw, h: ph, rate: size >= 1920 ? 10e6 : size >= 1280 ? 6e6 : 3e6, crf: 23 }),
    '-g', String(Math.max(1, Math.round(fps / 2))),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp,
  ];
  work(() => new Promise((resolve, reject) => {
    const proc = spawnTool(FFMPEG, args);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && info.duration) job.progress = Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / info.duration);
    });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
  }))
    .then(() => rename(tmp, out))
    .then(() => { proxyJobs.delete(id); })
    .catch((err) => {
      fs.rmSync(tmp, { force: true });
      console.error(`Proxy ${name}: ${err.message}`);
      Object.assign(job, { state: 'error', error: err.message });
    });
  return { state: job.state, progress: job.progress, error: null };
}

/** Routes for the preview proxies (registered by index.js). */
export function registerProxies(app, h, express) {
  fs.mkdirSync(proxyDir(), { recursive: true });
  app.get('/api/media/:name/proxy', h(async (req, res) => res.json(await proxyStatus(req.params.name, req.query.size))));
  app.post('/api/media/:name/proxy', h(async (req, res) => res.json(await startProxy(req.params.name, req.query.size))));
  app.use('/cache/proxy-lo', touchServed(proxyDir()), express.static(proxyDir()));
}
