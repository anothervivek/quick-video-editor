import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA, DIRS } from './paths.js';
import { FFMPEG, FFPROBE, track } from './bin.js';

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mts', '.mxf']);
export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.aif', '.aiff', '.opus']);
export const MEDIA_EXT = new Set([...VIDEO_EXT, ...IMAGE_EXT, ...AUDIO_EXT]);
const BROWSER_AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus']);

/** 'video' | 'image' | 'audio', from the file extension. */
export function mediaKind(name) {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXT.has(ext) ? 'image' : AUDIO_EXT.has(ext) ? 'audio' : 'video';
}
const BROWSER_CODECS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const HDR_TRANSFERS = new Set(['arib-std-b67', 'smpte2084']);

/** Run a command, resolve with stdout/stderr, reject on non-zero exit. */
export function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d));
    proc.stderr.on('data', (d) => (stderr += d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

function parseRate(rate) {
  if (!rate) return 0;
  const [n, d] = String(rate).split('/').map(Number);
  return d ? n / d : n;
}

function cacheKey(file, stat) {
  return crypto.createHash('sha1').update(`${file}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 16);
}

const probeCache = new Map();

/** ffprobe a file and return the facts the editor needs. Cached by mtime. */
export async function probe(file) {
  const stat = fs.statSync(file);
  const key = cacheKey(file, stat);
  if (probeCache.has(key)) return probeCache.get(key);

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
    probeCache.set(key, info);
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
  if (kind === 'image') info.fps = 0;
  info.hdr = HDR_TRANSFERS.has(info.colorTransfer);
  info.needsProxy = kind === 'video' && (!BROWSER_CODECS.has(info.codec) || info.hdr);
  probeCache.set(key, info);
  return info;
}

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
  const full = path.join(DIRS.media, path.basename(name));
  if (!fs.existsSync(full)) throw Object.assign(new Error('Clip not found'), { status: 404 });
  return full;
}

export async function listMedia() {
  const files = fs.readdirSync(DIRS.media).filter((f) => !f.startsWith('.') && !f.includes('.part') && MEDIA_EXT.has(path.extname(f).toLowerCase()));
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

/** Move a clip to the macOS Trash (recoverable) and drop its cached previews. */
export async function trashMedia(name) {
  const file = mediaPath(name);
  const info = await probe(file).catch(() => null);
  try {
    // Finder handles name clashes in the Trash and enables "Put Back".
    await run('osascript', ['-e', `tell application "Finder" to delete (POSIX file ${JSON.stringify(file)} as alias)`]);
  } catch {
    const trash = path.join(os.homedir(), '.Trash');
    let dest = path.join(trash, path.basename(file));
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(trash, `${path.parse(file).name} ${i}${path.extname(file)}`);
    fs.renameSync(file, dest);
  }
  if (info) {
    for (const [dir, ext] of [['thumbs', '.jpg'], ['strips', '.jpg'], ['proxy', '.mp4'], ['proxy', '.m4a'], ['waves', '.json']])
      fs.rmSync(path.join(DIRS.cache, dir, info.key + ext), { force: true });
    for (const sub of ['stab', 'rev', 'proxy-lo']) {
      const dir = path.join(DIRS.cache, sub);
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) if (f.startsWith(info.key)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    }
  }
}

const pending = new Map();
/** Run `make(outPath)` once per output path, even if requested concurrently. */
export function once(outPath, make) {
  if (fs.existsSync(outPath)) return Promise.resolve(outPath);
  if (!pending.has(outPath)) {
    const tmp = outPath + '.part' + path.extname(outPath);
    const job = make(tmp)
      .then(() => fs.renameSync(tmp, outPath))
      .then(() => outPath)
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
  const at = Math.min(1, info.duration * 0.1).toFixed(3);
  return once(out, (tmp) => run(FFMPEG, ['-v', 'error', '-y', '-ss', at, '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', tmp]));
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
  return once(out, (tmp) => run(FFMPEG, [
    '-v', 'error', '-y', ...fast, '-i', file,
    '-vf', `fps=${fps},scale=-2:90,tile=${STRIP_FRAMES}x1`,
    '-frames:v', '1', '-q:v', '5', tmp,
  ]));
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
    await once(out, (tmp) => run(FFMPEG, ['-v', 'error', '-y', '-i', file, '-vn', '-c:a', 'aac', '-b:a', '192k', '-f', 'mp4', tmp]));
    return `/cache/proxy/${info.key}.m4a`;
  }
  const out = path.join(DIRS.cache, 'proxy', info.key + '.mp4');
  const { matrix, range } = inputColor(info);
  await once(out, (tmp) => run(FFMPEG, [
    '-v', 'error', '-y', '-i', file,
    '-vf', `scale=in_color_matrix=${matrix}:in_range=${range}:flags=accurate_rnd+full_chroma_int,format=gbrp16le,` +
      'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p',
    '-c:v', 'h264_videotoolbox', '-b:v', '20M', '-allow_sw', '1',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp,
  ]));
  return `/cache/proxy/${info.key}.mp4`;
}

export const WAVE_RATE = 50; // peaks per second

/** Peak levels (0..1) at WAVE_RATE per second, for drawing audio clips. */
export async function waveform(name) {
  const file = mediaPath(name);
  const info = await probe(file);
  if (!info.hasAudio) return { rate: WAVE_RATE, peaks: [] };
  const out = path.join(DIRS.cache, 'waves', info.key + '.json');
  await once(out, (tmp) => new Promise((resolve, reject) => {
    const sampleRate = 2000;
    const per = sampleRate / WAVE_RATE;
    const proc = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1']);
    const peaks = [];
    let max = 0, count = 0, carry = null;
    proc.stdout.on('data', (chunk) => {
      let buf = carry ? Buffer.concat([carry, chunk]) : chunk;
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
      if (code !== 0) return reject(new Error('Could not read audio'));
      if (count) peaks.push(max);
      fs.writeFileSync(tmp, JSON.stringify({ rate: WAVE_RATE, peaks: peaks.map((p) => Math.round((p / 32768) * 1000) / 1000) }));
      resolve();
    });
  }));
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
  const job = { state: 'running', progress: 0, error: null };
  proxyJobs.set(id, job);
  fs.mkdirSync(proxyDir(), { recursive: true });
  const out = path.join(proxyDir(), id + '.mp4');
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const { matrix, range } = inputColor(info);
  const landscape = info.width >= info.height;
  const scale = landscape ? `${size}:-2` : `-2:${size}`;
  const fps = Math.min(60, info.fps || 30);
  const args = [
    '-hide_banner', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', file,
    '-vf', `scale=${scale}:in_color_matrix=${matrix}:in_range=${range}:out_color_matrix=bt709:out_range=tv:flags=bicubic,format=yuv420p`,
    '-c:v', 'h264_videotoolbox', '-b:v', size >= 1920 ? '10M' : size >= 1280 ? '6M' : '3M', '-allow_sw', '1',
    '-g', String(Math.max(1, Math.round(fps / 2))),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp,
  ];
  new Promise((resolve, reject) => {
    const proc = track(spawn(FFMPEG, args));
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && info.duration) job.progress = Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / info.duration);
    });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join(' | ') || `ffmpeg exited ${code}`))));
  })
    .then(() => { fs.renameSync(tmp, out); proxyJobs.delete(id); })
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
  app.use('/cache/proxy-lo', express.static(proxyDir()));
}
