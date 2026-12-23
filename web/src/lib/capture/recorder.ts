// Screen, camera and microphone recorder. Each source is recorded by its own
// MediaRecorder (in the browser's media thread, so the editor stays responsive),
// uploaded when you stop, converted to MP4 (H.264 + AAC) or M4A on the server
// (server/recordings.js) and placed on the timeline at the playhead (place.ts).
//
// Sources: screen (whole screen or a window), camera, microphone, alone or together.
// The microphone goes with the camera when there is one (a talking head keeps its
// lip sync), else with the screen, else it is its own audio take.

import type { MediaItem } from '../api';
import { editor, refreshMedia, toast } from '../editor';
import { createStore, useStore } from '../store';
import { selectSource, isDenied } from './native';
import { BubbleOptions, DEFAULT_BUBBLE, placeRecordings } from './place';

export type CapturePhase = 'idle' | 'starting' | 'countdown' | 'recording' | 'paused' | 'saving';
export type CaptureProblem = null | { kind: 'screen-denied' | 'camera-denied' | 'mic-denied' | 'failed'; message: string };

export interface CaptureOptions {
  /** Record the screen: `sourceId` from captureSources() (desktop app), else the system picker. */
  screen?: { sourceId?: string | null } | null;
  camera?: { deviceId?: string | null } | null;
  mic?: { deviceId?: string | null } | null;
  /** Seconds of countdown before recording starts (0 = none). */
  countdown?: number;
  fps?: number;
  /** Camera bubble when recording the camera with the screen (null: full-size camera clip). */
  bubble?: BubbleOptions | null;
  /** Timeline position for the clips (default: the playhead when recording starts). */
  at?: number;
  /** Ready-made streams (tests, synthetic sources) instead of asking the system. */
  streams?: { screen?: MediaStream; camera?: MediaStream; mic?: MediaStream };
}

export interface CaptureState {
  phase: CapturePhase;
  countdown: number;
  elapsed: number; // recorded seconds (pauses excluded)
  saving: number; // 0..1 while converting
  problem: CaptureProblem;
  sources: { screen: boolean; camera: boolean; mic: boolean };
  level: number; // microphone level 0..1
  panelOpen: boolean;
  /** Clip ids of the last recording placed on the timeline. */
  last: { screen?: string; camera?: string; audio?: string } | null;
}

export const capture = createStore<CaptureState>({
  phase: 'idle', countdown: 0, elapsed: 0, saving: 0, problem: null, sources: { screen: false, camera: false, mic: false }, level: 0, panelOpen: false, last: null,
});
export const useCapture = <U>(sel: (s: CaptureState) => U) => useStore(capture, sel);
export const openRecorder = () => capture.set({ panelOpen: true, problem: null });
export const closeRecorder = () => { if (capture.get().phase === 'idle') capture.set({ panelOpen: false }); };

interface Take { role: 'screen' | 'camera' | 'audio'; rec: MediaRecorder; chunks: Blob[]; done: Promise<void> }
interface Session {
  opts: CaptureOptions;
  streams: MediaStream[];
  owned: MediaStream[]; // streams we opened (stopped at the end)
  takes: Take[];
  at: number;
  startedAt: number; // performance.now() of the current running stretch
  recorded: number; // seconds before the current stretch
  timer: number;
  meter: { ctx: AudioContext; raf: number } | null;
  canceled: boolean;
  countdownTimer: number;
  countdownDone: (() => void) | null;
}

let cur: Session | null = null;

const pick = (types: string[]) => types.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? '';
const VIDEO_MIME = () => pick(['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']);
const AUDIO_MIME = () => pick(['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']);

/** The streams for these options; errors say which source was refused. */
async function openStreams(o: CaptureOptions, fps: number): Promise<{ screen?: MediaStream; camera?: MediaStream; mic?: MediaStream; owned: MediaStream[] }> {
  const owned: MediaStream[] = [];
  const out: { screen?: MediaStream; camera?: MediaStream; mic?: MediaStream; owned: MediaStream[] } = { owned };
  try {
    if (o.screen) {
      if (o.streams?.screen) out.screen = o.streams.screen;
      else {
        if (o.screen.sourceId) await selectSource(o.screen.sourceId).catch(() => {});
        try {
          out.screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: false });
        } catch (err) {
          throw Object.assign(new Error(isDenied(err) ? 'Screen recording is blocked for Quick Video Editor.' : `Couldn't record the screen: ${(err as Error).message}`), { kind: isDenied(err) ? 'screen-denied' : 'failed' });
        }
        owned.push(out.screen);
      }
    }
    if (o.camera) {
      if (o.streams?.camera) out.camera = o.streams.camera;
      else {
        try {
          out.camera = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: o.camera.deviceId ? { exact: o.camera.deviceId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          });
        } catch (err) {
          throw Object.assign(new Error(isDenied(err) ? 'The camera is blocked for Quick Video Editor.' : `Couldn't open the camera: ${(err as Error).message}`), { kind: isDenied(err) ? 'camera-denied' : 'failed' });
        }
        owned.push(out.camera);
      }
    }
    if (o.mic) {
      if (o.streams?.mic) out.mic = o.streams.mic;
      else {
        try {
          out.mic = await navigator.mediaDevices.getUserMedia({
            audio: { deviceId: o.mic.deviceId ? { exact: o.mic.deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        } catch (err) {
          throw Object.assign(new Error(isDenied(err) ? 'The microphone is blocked for Quick Video Editor.' : `Couldn't open the microphone: ${(err as Error).message}`), { kind: isDenied(err) ? 'mic-denied' : 'failed' });
        }
        owned.push(out.mic);
      }
    }
    return out;
  } catch (err) {
    for (const s of owned) s.getTracks().forEach((t) => t.stop());
    throw err;
  }
}

function makeTake(role: Take['role'], stream: MediaStream, bits: number): Take {
  const mime = role === 'audio' ? AUDIO_MIME() : VIDEO_MIME();
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), ...(role === 'audio' ? { audioBitsPerSecond: 160_000 } : { videoBitsPerSecond: bits, audioBitsPerSecond: 160_000 }) });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const done = new Promise<void>((resolve) => { rec.onstop = () => resolve(); rec.onerror = () => resolve(); });
  return { role, rec, chunks, done };
}

function startMeter(s: Session, mic: MediaStream) {
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(mic).connect(an);
    const buf = new Float32Array(an.fftSize);
    let last = 0;
    const tick = (now: number) => {
      if (now - last > 80) {
        last = now;
        an.getFloatTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        const lv = Math.min(1, peak * 1.4);
        if (Math.abs(lv - capture.get().level) > 0.02) capture.set({ level: lv });
      }
      s.meter!.raf = requestAnimationFrame(tick);
    };
    s.meter = { ctx, raf: requestAnimationFrame(tick) };
  } catch { /* no meter */ }
}

const elapsedOf = (s: Session) => s.recorded + (capture.get().phase === 'recording' ? (performance.now() - s.startedAt) / 1000 : 0);

function release(s: Session) {
  clearInterval(s.timer);
  clearTimeout(s.countdownTimer);
  if (s.meter) { cancelAnimationFrame(s.meter.raf); s.meter.ctx.close().catch(() => {}); }
  for (const st of s.owned) st.getTracks().forEach((t) => t.stop());
}

/**
 * Start recording. Resolves once recording has begun (after the countdown);
 * stopRecording() finishes it. Throws if a source can't be opened (the reason is
 * also in capture.problem, for the panel's permission help).
 */
export async function startRecording(o: CaptureOptions): Promise<void> {
  if (cur) throw new Error('Already recording');
  if (!o.screen && !o.camera && !o.mic) throw new Error('Pick something to record');
  const fps = Math.min(60, Math.max(15, o.fps ?? 30));
  capture.set({ phase: 'starting', problem: null, elapsed: 0, saving: 0, level: 0, sources: { screen: !!o.screen, camera: !!o.camera, mic: !!o.mic } });
  let st: Awaited<ReturnType<typeof openStreams>>;
  try {
    st = await openStreams(o, fps);
  } catch (err) {
    const kind = (err as { kind?: string }).kind as NonNullable<CaptureProblem>['kind'] ?? 'failed';
    capture.set({ phase: 'idle', problem: { kind, message: (err as Error).message } });
    throw err;
  }
  const s: Session = {
    opts: o, streams: [st.screen, st.camera, st.mic].filter(Boolean) as MediaStream[], owned: st.owned, takes: [],
    at: o.at ?? editor.get().time, startedAt: 0, recorded: 0, timer: 0, meter: null, canceled: false, countdownTimer: 0, countdownDone: null,
  };
  cur = s;
  const micTracks = st.mic?.getAudioTracks() ?? [];
  if (st.screen) {
    const tracks = [...st.screen.getVideoTracks(), ...(!st.camera ? micTracks : [])];
    const [w, h] = (() => { const set = st.screen.getVideoTracks()[0]?.getSettings(); return [set?.width ?? 1920, set?.height ?? 1080]; })();
    s.takes.push(makeTake('screen', new MediaStream(tracks), Math.round(Math.min(24e6, Math.max(4e6, w * h * fps * 0.12)))));
    // Stopping the share from macOS (menu bar) ends the recording.
    st.screen.getVideoTracks()[0]?.addEventListener('ended', () => { if (cur === s && !s.canceled) stopRecording().catch(() => {}); });
  }
  if (st.camera) s.takes.push(makeTake('camera', new MediaStream([...st.camera.getVideoTracks(), ...micTracks]), 6e6));
  if (st.mic && !st.screen && !st.camera) s.takes.push(makeTake('audio', new MediaStream(micTracks), 0));
  if (st.mic) startMeter(s, st.mic);

  // Countdown: the sources are already open, so the count is honest.
  const n = Math.max(0, Math.round(o.countdown ?? 3));
  if (n > 0) {
    capture.set({ phase: 'countdown', countdown: n });
    await new Promise<void>((resolve) => {
      s.countdownDone = resolve;
      const step = (left: number) => {
        if (s.canceled) return resolve();
        if (left <= 0) return resolve();
        capture.set({ countdown: left });
        s.countdownTimer = window.setTimeout(() => step(left - 1), 1000);
      };
      step(n);
    });
    s.countdownDone = null;
    if (s.canceled) return;
  }
  for (const t of s.takes) t.rec.start(1000);
  s.startedAt = performance.now();
  capture.set({ phase: 'recording', countdown: 0, elapsed: 0 });
  s.timer = window.setInterval(() => capture.set({ elapsed: elapsedOf(s) }), 250);
}

export function pauseRecording() {
  const s = cur;
  if (!s || capture.get().phase !== 'recording') return;
  for (const t of s.takes) if (t.rec.state === 'recording') t.rec.pause();
  s.recorded += (performance.now() - s.startedAt) / 1000;
  capture.set({ phase: 'paused', elapsed: s.recorded });
}

export function resumeRecording() {
  const s = cur;
  if (!s || capture.get().phase !== 'paused') return;
  for (const t of s.takes) if (t.rec.state === 'paused') t.rec.resume();
  s.startedAt = performance.now();
  capture.set({ phase: 'recording' });
}

/** Throw the recording away. */
export function cancelRecording() {
  const s = cur;
  if (!s) return;
  s.canceled = true;
  s.countdownDone?.();
  for (const t of s.takes) if (t.rec.state !== 'inactive') t.rec.stop();
  release(s);
  cur = null;
  capture.set({ phase: 'idle', countdown: 0, elapsed: 0, level: 0 });
}

async function upload(blob: Blob, name: string, kind: 'video' | 'audio', fps: number, dur: number, onProgress: (p: number) => void): Promise<MediaItem> {
  const q = new URLSearchParams({ name, kind, fps: String(fps), dur: dur.toFixed(2) });
  const res = await fetch(`/api/recordings?${q}`, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not save the recording');
  for (;;) {
    await new Promise((r) => setTimeout(r, 300));
    const j = await fetch(`/api/recordings/${body.id}`).then((r) => r.json());
    if (j.status === 'done') return j.item as MediaItem;
    if (j.status === 'error') throw new Error(j.error || 'Could not convert the recording');
    onProgress(j.progress || 0);
  }
}

/** Next free "<base> N" name among the media files. */
function nextName(base: string) {
  const re = new RegExp(`^${base} (\\d+)\\.`);
  const n = editor.get().media.reduce((m, it) => Math.max(m, Number(re.exec(it.name)?.[1] ?? 0)), 0);
  return `${base} ${n + 1}`;
}

/**
 * Stop, save every take to the media folder and put them on the timeline.
 * Resolves with the new clip ids.
 */
export async function stopRecording(): Promise<{ screen?: string; camera?: string; audio?: string }> {
  const s = cur;
  if (!s) return {};
  if (capture.get().phase === 'countdown') { cancelRecording(); return {}; }
  const dur = elapsedOf(s);
  for (const t of s.takes) if (t.rec.state !== 'inactive') t.rec.stop();
  await Promise.all(s.takes.map((t) => t.done));
  release(s);
  cur = null;
  if (s.canceled) return {};
  capture.set({ phase: 'saving', saving: 0, level: 0, elapsed: dur });
  const fps = Math.min(60, Math.max(15, s.opts.fps ?? 30));
  const parts = s.takes.filter((t) => t.chunks.length);
  const prog = new Map<string, number>();
  const report = () => capture.set({ saving: [...prog.values()].reduce((a, b) => a + b, 0) / Math.max(1, parts.length) });
  try {
    const names = { screen: nextName('Screen recording'), camera: nextName('Camera recording'), audio: nextName('Mic recording') };
    const items = await Promise.all(parts.map(async (t) => {
      const blob = new Blob(t.chunks, { type: t.rec.mimeType || (t.role === 'audio' ? 'audio/webm' : 'video/webm') });
      const item = await upload(blob, names[t.role], t.role === 'audio' ? 'audio' : 'video', fps, dur, (p) => { prog.set(t.role, p); report(); });
      prog.set(t.role, 1);
      report();
      return [t.role, item] as const;
    }));
    await refreshMedia();
    const got = Object.fromEntries(items) as { screen?: MediaItem; camera?: MediaItem; audio?: MediaItem };
    const ids = placeRecordings(got, s.at, s.opts.bubble === undefined ? DEFAULT_BUBBLE : s.opts.bubble);
    capture.set({ phase: 'idle', saving: 0, last: ids, panelOpen: false });
    toast(`Recording added to the timeline (${Math.round(dur)} s)`);
    return ids;
  } catch (err) {
    capture.set({ phase: 'idle', saving: 0, problem: { kind: 'failed', message: (err as Error).message } });
    toast((err as Error).message);
    throw err;
  }
}

/** Is a recording in progress (countdown, recording, paused or saving)? */
export const isRecording = () => capture.get().phase !== 'idle';

/** A synthetic screen-like stream (moving shapes on a canvas) for tests and demos. */
export function testPattern(w = 1280, h = 720, fps = 30, label = 'Test screen'): MediaStream {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d')!;
  const t0 = performance.now();
  const draw = () => {
    const t = (performance.now() - t0) / 1000;
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1d2b53');
    g.addColorStop(1, '#7e2553');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffec27';
    ctx.beginPath();
    ctx.arc(w / 2 + Math.cos(t * 2) * w * 0.3, h / 2 + Math.sin(t * 2) * h * 0.3, h * 0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(h / 12)}px -apple-system, sans-serif`;
    ctx.fillText(`${label} ${t.toFixed(1)} s`, w * 0.05, h * 0.12);
  };
  draw();
  const id = window.setInterval(draw, 1000 / fps);
  const stream = cv.captureStream(fps);
  stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(id));
  (stream as MediaStream & { stopPattern?: () => void }).stopPattern = () => clearInterval(id);
  return stream;
}

/** A synthetic microphone (a quiet tone) for tests. */
export function testTone(freq = 440): MediaStream {
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  gain.gain.value = 0.25;
  osc.frequency.value = freq;
  const dest = ctx.createMediaStreamDestination();
  osc.connect(gain).connect(dest);
  osc.start();
  return dest.stream;
}

