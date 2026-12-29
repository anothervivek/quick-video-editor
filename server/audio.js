// The audio half of an export: every clip is cut from its source, sped up or
// slowed down, reversed, cleaned up, voice-changed, leveled, faded and placed
// on the timeline, then all clips are mixed into one stereo 48 kHz stream.
//
// AudioClip = {
//   media, in (source s), start (timeline s), dur (timeline s),
//   volume (%), fadeIn, fadeOut (s),
//   speed = 1, reverse, preservePitch = true,
//   volumeKeys?: [{t (s from clip start), v (%)}]   overrides `volume` when present,
//   denoise?, voice?: VOICE id, normalize?, stab? (ignored: same audio), freeze? (no audio)
//   afx?: {spec, from, len}   the processed copy the preview plays (audiofx.js); when
//                             present it replaces denoise/voice and the clip is cut from it
//   gainKeys?: [{t, v}]       linear gain over the clip (volume, gain, loudness, ducking,
//                             track and master), overrides volume/volumeKeys
//   panL?, panR?: [{t, v}]    linear left / right channel gains (pan and balance)
// }
// The source window is [in, in + dur*speed]. With `reverse`, `in` is measured on
// the reversed copy's timeline (see reverse.js).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG } from './bin.js';
import { probe, mediaPath, run } from './media.js';
import { reversedPath } from './reverse.js';
import { ensureAudioFx } from './audiofx.js';
import { tempoChain as sharedTempo, pitchFilters } from '../shared/audiofx.js';

const RATE = 48000;
/** Noise reduction, shared with the preview's processed sound (audiofx.js). */
export const DENOISE = 'afftdn=nr=14:nf=-40';
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const f4 = (v) => num(v).toFixed(4);
const toSample = (t) => Math.round(num(t) * RATE);
const f6 = (v) => num(v).toFixed(6);

const tempoChain = sharedTempo;
const pitch = pitchFilters;

/**
 * To 48 kHz-ready stereo float. Mono is copied to both sides at full level, the
 * way the browser plays it (ffmpeg's default upmix would make it 3 dB quieter).
 */
export const toStereo = (info) => (info?.audioChannels === 1
  ? 'pan=stereo|c0=c0|c1=c0,aformat=sample_fmts=fltp'
  : 'aformat=sample_fmts=fltp:channel_layouts=stereo');

/** Voice presets: ids are the API; labels are for the UI. Built from stock ffmpeg filters. */
export const VOICES = {
  none: { label: 'Original', filters: [] },
  chipmunk: { label: 'Chipmunk', filters: pitch(1.5) },
  deep: { label: 'Deep', filters: pitch(0.75) },
  robot: {
    label: 'Robot',
    // Zero every bin's phase: a flat, buzzy, pitch-locked voice.
    filters: ["afftfilt=real='hypot(re,im)*sin(0)':imag='hypot(re,im)*cos(0)':win_size=512:overlap=0.75", 'volume=1.4'],
  },
  echo: { label: 'Echo', filters: ['aecho=0.8:0.85:280|560:0.4|0.22'] },
  telephone: {
    label: 'Telephone',
    filters: ['highpass=f=400', 'highpass=f=400', 'lowpass=f=3200', 'lowpass=f=3200',
      'acompressor=threshold=0.125:ratio=6:attack=5:release=80:makeup=2.5'],
  },
  megaphone: {
    label: 'Megaphone',
    filters: ['highpass=f=600', 'lowpass=f=4000', 'acompressor=threshold=0.06:ratio=10:attack=2:release=60:makeup=5',
      'asoftclip=type=atan', 'equalizer=f=1800:t=q:w=1.2:g=6'],
  },
  hall: {
    label: 'Hall',
    filters: ['aecho=0.85:0.75:43|71|103|149|211|293:0.42|0.36|0.3|0.24|0.18|0.12'],
  },
};

/** Piecewise-linear volume (keys in %) as an ffmpeg expression of t, without nesting. */
export function volumeExpr(keys, scale = 100) {
  const k = keys
    .map((p) => ({ t: Math.max(0, num(p.t)), v: Math.max(0, num(p.v, scale)) / scale }))
    .sort((a, b) => a.t - b.t);
  let expr = f6(k[0].v);
  for (let i = 0; i + 1 < k.length; i++) {
    const dv = k[i + 1].v - k[i].v;
    if (Math.abs(dv) < 1e-6) continue;
    const span = k[i + 1].t - k[i].t;
    const ramp = span > 1e-6 ? `clip((t-${f6(k[i].t)})/${f6(span)},0,1)` : `gte(t,${f6(k[i].t)})`;
    expr += `${dv < 0 ? '-' : '+'}${f6(Math.abs(dv))}*${ramp}`;
  }
  return expr;
}

const GROUP = 16; // clips mixed together first
const LONG = 30; // s, clips that stay out of the groups
const MANY_KEYS = 120; // level points after which a clip is rendered on its own

/**
 * Hundreds of clips in one ffmpeg command are slow (every chain is polled for every block) and
 * longer than a command may be on Windows. Neighbors in time are mixed to files first.
 * Answers [[clip, ...], ...] and the clips that go straight into the last mix.
 */
function groupClips(list) {
  const keys = (a) => (a.gainKeys?.length ?? 0) + (a.panL?.length ?? 0) + (a.panR?.length ?? 0);
  const busy = list.filter((a) => keys(a) > MANY_KEYS);
  const short = list.filter((a) => keys(a) <= MANY_KEYS && num(a.dur) <= LONG).sort((x, y) => num(x.start) - num(y.start));
  const groups = busy.map((a) => [a]);
  if (short.length > GROUP * 1.5) for (let i = 0; i < short.length; i += GROUP) groups.push(short.slice(i, i + GROUP));
  const taken = new Set(groups.flat());
  return { groups, rest: list.filter((a) => !taken.has(a)) };
}

/** Mix one group to a float WAV; answers its file and where it starts (samples), or null when it has no sound. */
async function premix(group, dir, i) {
  const base = Math.min(...group.map((a) => toSample(Math.max(0, num(a.start)))));
  const { inputs, filters, mixed } = await clipChains(group, 0, base);
  if (!mixed.length) return null;
  const file = path.join(dir, `${i}.wav`), script = path.join(dir, `${i}.txt`);
  fs.writeFileSync(script, [...filters, `${mixed.join('')}${sum(mixed.length)}[out]`].join(';\n'));
  await run(FFMPEG, ['-v', 'error', '-nostdin', '-y', ...inputs.flat(), '-filter_complex_script', script, '-map', '[out]', '-c:a', 'pcm_f32le', '-rf64', 'auto', file]);
  return { file, base };
}

const sum = (n) => (n > 1 ? `amix=inputs=${n}:normalize=0:dropout_transition=0` : 'anull');

/** The master's soft clip (shared formula with the preview, lib/audio/mix.ts): out = ceiling * tanh(drive * in / ceiling). */
export function softClipFilters(m) {
  if (!m || !m.on) return [];
  const c = Math.pow(10, Math.min(0, Math.max(-24, num(m.ceiling, -1))) / 20), g = Math.pow(10, Math.min(24, Math.max(0, num(m.drive, 0))) / 20);
  return [`volume=${f6(g / c)}`, 'asoftclip=type=tanh', `volume=${f6(c)}`];
}

/**
 * Build the audio part of an ffmpeg command.
 * `firstInput` is the index the first audio input will get.
 * Returns {inputs: string[][], filters: string[], label: '[aout]' | null, cleanup()}.
 * Call cleanup() when ffmpeg is done: long lists of clips are mixed to files first.
 * With `fill`, an all-silent timeline still yields `duration` seconds of silence.
 * `softClip`: {on, drive, ceiling} (dB), rounds off the peaks of the whole mix.
 */
export async function buildAudio(clips, { duration, firstInput = 0, fill = false, softClip = null }) {
  const list = (Array.isArray(clips) ? clips : []).filter((a) => a && !a.freeze);
  const { groups, rest } = groupClips(list);
  let dir = null;
  const cleanup = () => { if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); };
  const pre = [];
  if (groups.length) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-mix-'));
    try {
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => { while (next < groups.length) { const i = next++; pre[i] = await premix(groups[i], dir, i); } }));
    } catch (err) { cleanup(); throw err; }
  }
  const { inputs, filters, mixed } = await clipChains(rest, firstInput, 0);
  for (const [i, g] of pre.entries()) {
    if (!g) continue;
    filters.push(`[${firstInput + inputs.length}:a:0]aformat=sample_fmts=fltp:channel_layouts=stereo${g.base > 0 ? `,adelay=${g.base}S:all=1` : ''}[g${i}]`);
    inputs.push(['-i', g.file]);
    mixed.push(`[g${i}]`);
  }
  const end = `${softClipFilters(softClip).map((f) => f + ',').join('')}apad,atrim=0:${f6(duration)}[aout]`;
  if (mixed.length) {
    filters.push(`${mixed.join('')}${sum(mixed.length)},${end}`);
  } else if (fill) {
    filters.push(`anullsrc=r=${RATE}:cl=stereo,atrim=0:${f6(duration)}[aout]`);
  } else {
    return { inputs, filters, label: null, cleanup };
  }
  return { inputs, filters, label: '[aout]', cleanup };
}

/** One chain per clip, placed on the timeline from sample `base` on. */
async function clipChains(clips, firstInput, base) {
  const inputs = [];
  const filters = [];
  const mixed = [];
  for (const [n, a] of clips.entries()) {
    const dur = Math.max(0.01, num(a.dur));
    const speed = Math.min(100, Math.max(0.05, num(a.speed, 1)));
    const span = dur * speed; // seconds of source
    let file = mediaPath(a.media);
    let info = await probe(file);
    if (!info.hasAudio) continue;

    let from = Math.max(0, num(a.in));
    let length = span;
    let reverseHere = false;
    if (a.reverse) {
      const rev = await reversedPath(a.media);
      if (rev) {
        file = rev;
        info = await probe(rev);
        if (!info.hasAudio) continue;
      } else {
        // No reversed copy yet: cut the matching forward window and reverse it here.
        const end = Math.max(0, info.duration - from);
        from = Math.max(0, end - span);
        length = end - from;
        reverseHere = true;
      }
    }
    let processed = false;
    if (a.afx && a.afx.spec && !reverseHere) {
      // Cut from the processed copy the preview plays: identical sound.
      const copy = await ensureAudioFx(a.media, { spec: a.afx.spec, from: a.afx.from, len: a.afx.len, reverse: !!a.reverse });
      if (copy) {
        file = copy;
        from = Math.max(0, from - Math.max(0, num(a.afx.from)));
        processed = true;
      }
    }
    if (length <= 0.001) continue;

    const idx = firstInput + inputs.length;
    inputs.push(['-ss', f6(from), '-t', f6(length), '-i', file]);
    const af = ['asetpts=PTS-STARTPTS', `aresample=${RATE}`, toStereo(info)];
    if (reverseHere) af.push('areverse');
    if (a.denoise && !processed) af.push(DENOISE);
    if (Math.abs(speed - 1) > 1e-3) {
      if (a.preservePitch === false) af.push(`asetrate=${Math.round(RATE * speed)}`, `aresample=${RATE}`);
      else af.push(...tempoChain(speed));
    }
    const voice = processed ? null : VOICES[a.voice];
    if (voice) af.push(...voice.filters);
    if (a.normalize) af.push('loudnorm=I=-16:TP=-1.5:LRA=11', `aresample=${RATE}`);
    // Placed to the sample: clips that touch on the timeline touch here too.
    const begin = toSample(Math.max(0, num(a.start)));
    af.push(`atrim=end_sample=${Math.max(1, toSample(Math.max(0, num(a.start)) + dur) - begin)}`, 'asetpts=PTS-STARTPTS');

    const valid = (ks) => (Array.isArray(ks) ? ks.filter((k) => k && Number.isFinite(Number(k.t)) && Number.isFinite(Number(k.v))) : []);
    const gainKeys = valid(a.gainKeys);
    const keys = valid(a.volumeKeys);
    if (gainKeys.length) {
      // Small frames so the gain follows the envelope closely (eval=frame steps per frame).
      if (gainKeys.length > 1) af.push('asetnsamples=n=256:p=0');
      af.push(gainKeys.length > 1 ? `volume='${volumeExpr(gainKeys, 1)}':eval=frame` : `volume=${Math.max(0, num(gainKeys[0].v, 1)).toFixed(6)}`);
    } else if (keys.length) {
      af.push(`volume='${volumeExpr(keys)}':eval=frame`);
    } else {
      const vol = Math.max(0, num(a.volume, 100)) / 100;
      if (Math.abs(vol - 1) > 1e-3) af.push(`volume=${vol.toFixed(4)}`);
    }
    const panL = valid(a.panL), panR = valid(a.panR);
    let panStmt = null;
    if (panL.length && panR.length) {
      const chan = (ks) => (ks.length > 1 ? `volume='${volumeExpr(ks, 1)}':eval=frame` : `volume=${Math.max(0, num(ks[0].v, 1)).toFixed(6)}`);
      panStmt = (src, dst) => `${src}channelsplit=channel_layout=stereo[pl${n}][pr${n}];[pl${n}]${chan(panL)}[pl2${n}];[pr${n}]${chan(panR)}[pr2${n}];[pl2${n}][pr2${n}]join=inputs=2:channel_layout=stereo${dst}`;
    }
    const fi = Math.min(dur, Math.max(0, num(a.fadeIn)));
    const fo = Math.min(dur, Math.max(0, num(a.fadeOut)));
    if (fi > 0) af.push(`afade=t=in:st=0:d=${f4(fi)}`);
    if (fo > 0) af.push(`afade=t=out:st=${f4(dur - fo)}:d=${f4(fo)}`);
    const delay = begin - base;
    if (delay > 0) af.push(`adelay=${delay}S:all=1`);
    if (panStmt) {
      // Fades and placement come after the channel gains.
      const tail = [];
      while (af.length && /^(afade|adelay)/.test(af[af.length - 1])) tail.unshift(af.pop());
      filters.push(`[${idx}:a:0]${af.join(',')}[ap${n}]`);
      filters.push(panStmt(`[ap${n}]`, tail.length ? `[aq${n}]` : `[a${n}]`));
      if (tail.length) filters.push(`[aq${n}]${tail.join(',')}[a${n}]`);
    } else {
      filters.push(`[${idx}:a:0]${af.join(',')}[a${n}]`);
    }
    mixed.push(`[a${n}]`);
  }
  return { inputs, filters, mixed };
}
