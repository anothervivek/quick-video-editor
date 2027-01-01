// Single source of truth for clip audio processing.
//
// The client builds a "spec" from a clip's audio settings (the effect rack,
// classic noise reduction and voice effect); the server turns the same spec
// into one ffmpeg filter chain. That chain renders the processed copy the
// preview plays (server/audiofx.js), and the export cuts the very same copy
// (server/audio.js), so what you hear while editing is what you export.
//
// Effects: {id, on, params}. Only enabled effects that change the sound end up
// in the spec; normalizeSpec() makes equal settings produce equal keys.
//
// Params marked `anim` can move: a spec effect then has auto: {key: [[t, v], ...]},
// t in seconds of the file the chain reads (the source, or its reversed copy).
// Two points at the same t are a jump. Frequencies run on a log scale.
// ffmpeg gets new values every AUTO_STEP samples (asendcmd), so a moving filter
// has the same sound in the copy the preview plays and the export cuts.

const RATE = 48000;
const AUTO_STEP = 64; // samples between two values of a moving param (1.3 ms)
const AUTO_MAX = 4000; // points per param

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r3 = (v) => Math.round(v * 1000) / 1000;
const f6 = (v) => num(v).toFixed(6);

/** @typedef {{key: string, label: string, min: number, max: number, step?: number, def: number, unit?: string, hint?: string, anim?: boolean, log?: boolean, options?: {value: number, label: string}[]}} Param */
/** @typedef {{id: string, name: string, group: string, hint: string, params: Param[]}} EffectDef */

// ---------------------------------------------------------------- equalizer bands

/** Parametric EQ: low shelf, four bells, high shelf. Keys f1/g1/q1 ... f6/g6/q6. */
export const EQ_BANDS = [
  { n: 1, type: 'lowshelf', label: 'Low', f: 100 },
  { n: 2, type: 'bell', label: 'Low mid', f: 300 },
  { n: 3, type: 'bell', label: 'Mid', f: 1000 },
  { n: 4, type: 'bell', label: 'High mid', f: 3500 },
  { n: 5, type: 'bell', label: 'Air', f: 8000 },
  { n: 6, type: 'highshelf', label: 'High', f: 10000 },
];

const eqParams = EQ_BANDS.flatMap((b) => [
  { key: `f${b.n}`, label: `${b.label} frequency`, min: 20, max: 20000, def: b.f, unit: 'Hz', anim: true, log: true },
  { key: `g${b.n}`, label: `${b.label} gain`, min: -18, max: 18, step: 0.1, def: 0, unit: 'dB', anim: true },
  { key: `q${b.n}`, label: `${b.label} width (Q)`, min: 0.2, max: 12, step: 0.01, def: b.type === 'bell' ? 1 : 0.71, anim: true },
]);

/** @type {Record<string, EffectDef>} */
export const AUDIO_EFFECTS = {
  eq: { id: 'eq', name: 'Equalizer', group: 'Tone', hint: 'Shape the tone with six bands; drag the points', params: eqParams },
  filter: {
    id: 'filter', name: 'Filter', group: 'Tone', hint: 'Low-pass, high-pass or band-pass with a cutoff you can move over time',
    params: [
      { key: 'type', label: 'Keep', min: 0, max: 2, def: 0, options: [{ value: 0, label: 'Lows' }, { value: 1, label: 'Highs' }, { value: 2, label: 'Band' }] },
      { key: 'cutoff', label: 'Cutoff', min: 20, max: 20000, def: 1000, unit: 'Hz', anim: true, log: true },
      { key: 'q', label: 'Resonance', min: 0.5, max: 12, step: 0.01, def: 0.71, anim: true },
      { key: 'slope', label: 'Slope', min: 12, max: 24, step: 12, def: 24, unit: 'dB/oct', options: [{ value: 12, label: 'Gentle' }, { value: 24, label: 'Steep' }] },
    ],
  },
  cut: {
    id: 'cut', name: 'Low / high cut', group: 'Tone', hint: 'Remove rumble below and hiss above a frequency',
    params: [
      { key: 'hp', label: 'Low cut', min: 0, max: 1000, def: 80, unit: 'Hz', hint: '0 = off', anim: true, log: true },
      { key: 'lp', label: 'High cut', min: 0, max: 20000, step: 10, def: 0, unit: 'Hz', hint: '0 = off', anim: true, log: true },
      { key: 'slope', label: 'Slope', min: 12, max: 24, step: 12, def: 24, unit: 'dB/oct', options: [{ value: 12, label: 'Gentle' }, { value: 24, label: 'Steep' }] },
    ],
  },
  comp: {
    id: 'comp', name: 'Compressor', group: 'Dynamics', hint: 'Evens out loud and quiet moments',
    params: [
      { key: 'threshold', label: 'Threshold', min: -60, max: 0, step: 0.5, def: -20, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.1, def: 3, unit: ':1' },
      { key: 'attack', label: 'Attack', min: 0.1, max: 200, step: 0.1, def: 10, unit: 'ms' },
      { key: 'release', label: 'Release', min: 10, max: 2000, def: 150, unit: 'ms' },
      { key: 'makeup', label: 'Makeup gain', min: 0, max: 24, step: 0.5, def: 3, unit: 'dB' },
      { key: 'knee', label: 'Knee', min: 1, max: 8, step: 0.1, def: 2.8 },
    ],
  },
  limit: {
    id: 'limit', name: 'Limiter', group: 'Dynamics', hint: 'Stops peaks from going over a ceiling',
    params: [
      { key: 'ceiling', label: 'Ceiling', min: -24, max: 0, step: 0.1, def: -1, unit: 'dB' },
      { key: 'release', label: 'Release', min: 1, max: 1000, def: 60, unit: 'ms' },
    ],
  },
  gate: {
    id: 'gate', name: 'Noise gate', group: 'Dynamics', hint: 'Silences the gaps between words',
    params: [
      { key: 'threshold', label: 'Threshold', min: -80, max: -10, step: 0.5, def: -45, unit: 'dB' },
      { key: 'reduction', label: 'Reduction', min: 0, max: 60, step: 1, def: 24, unit: 'dB' },
      { key: 'attack', label: 'Attack', min: 0.1, max: 100, step: 0.1, def: 5, unit: 'ms' },
      { key: 'release', label: 'Release', min: 10, max: 1500, def: 200, unit: 'ms' },
    ],
  },
  deess: {
    id: 'deess', name: 'De-esser', group: 'Repair', hint: 'Softens harsh "s" and "sh" sounds',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 100, def: 50, unit: '%' },
      { key: 'freq', label: 'Keep highs', min: 0, max: 100, def: 50, unit: '%' },
    ],
  },
  declick: {
    id: 'declick', name: 'Click remover', group: 'Repair', hint: 'Removes mouth clicks, pops and crackle',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 100, def: 50, unit: '%' },
    ],
  },
  dehum: {
    id: 'dehum', name: 'De-hum', group: 'Repair', hint: 'Removes electrical hum and its harmonics',
    params: [
      { key: 'freq', label: 'Mains', min: 50, max: 60, step: 10, def: 50, unit: 'Hz', options: [{ value: 50, label: '50 Hz' }, { value: 60, label: '60 Hz' }] },
      { key: 'harmonics', label: 'Harmonics', min: 1, max: 8, def: 4 },
      { key: 'width', label: 'Notch width', min: 1, max: 20, step: 0.5, def: 4, unit: 'Hz' },
    ],
  },
  denoise: {
    id: 'denoise', name: 'Noise reduction', group: 'Repair', hint: 'Lowers steady hiss and background noise',
    params: [
      { key: 'amount', label: 'Amount', min: 0, max: 100, def: 40, unit: '%' },
      { key: 'auto', label: 'Find the noise level automatically', min: 0, max: 1, def: 1 },
      { key: 'floor', label: 'Noise level', min: -80, max: -20, def: -45, unit: 'dB' },
    ],
  },
  isolate: {
    id: 'isolate', name: 'Voice isolation', group: 'Repair', hint: 'Keeps the voice, removes background noise and music (on-device neural net)',
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 100, def: 100, unit: '%' }],
  },
  reverb: {
    id: 'reverb', name: 'Reverb', group: 'Space', hint: 'Places the sound in a room',
    params: [
      { key: 'size', label: 'Room size', min: 0.2, max: 6, step: 0.05, def: 1.4, unit: 's' },
      { key: 'mix', label: 'Amount', min: 0, max: 100, def: 25, unit: '%', anim: true },
      { key: 'predelay', label: 'Pre-delay', min: 0, max: 120, def: 15, unit: 'ms' },
      { key: 'tone', label: 'Brightness', min: 0, max: 100, def: 55, unit: '%' },
    ],
  },
  delay: {
    id: 'delay', name: 'Echo', group: 'Space', hint: 'Repeats the sound',
    params: [
      { key: 'time', label: 'Time', min: 20, max: 1500, def: 320, unit: 'ms' },
      { key: 'feedback', label: 'Repeats', min: 0, max: 90, def: 35, unit: '%' },
      { key: 'mix', label: 'Amount', min: 0, max: 100, def: 35, unit: '%', anim: true },
    ],
  },
  drive: {
    id: 'drive', name: 'Drive', group: 'Creative', hint: 'Soft clipping: warmth, then distortion',
    params: [
      { key: 'drive', label: 'Drive', min: 0, max: 40, step: 0.5, def: 12, unit: 'dB', anim: true },
      { key: 'mix', label: 'Amount', min: 0, max: 100, def: 100, unit: '%', anim: true },
      { key: 'level', label: 'Level', min: -24, max: 12, step: 0.5, def: 0, unit: 'dB', anim: true },
    ],
  },
  pitch: {
    id: 'pitch', name: 'Pitch shift', group: 'Creative', hint: 'Higher or lower voice, same length',
    params: [{ key: 'semitones', label: 'Semitones', min: -12, max: 12, step: 0.5, def: 3, unit: 'st' }],
  },
  stereo: {
    id: 'stereo', name: 'Stereo', group: 'Space', hint: 'Width, mono, channel swap, one-sided mics',
    params: [
      { key: 'width', label: 'Width', min: 0, max: 200, def: 100, unit: '%', hint: '0 = mono', anim: true },
      { key: 'source', label: 'Use', min: 0, max: 2, def: 0, options: [{ value: 0, label: 'Both' }, { value: 1, label: 'Left only' }, { value: 2, label: 'Right only' }] },
      { key: 'swap', label: 'Swap left and right', min: 0, max: 1, def: 0 },
    ],
  },
};

export const EFFECT_ORDER = ['declick', 'isolate', 'denoise', 'dehum', 'cut', 'gate', 'eq', 'deess', 'comp', 'drive', 'filter', 'pitch', 'delay', 'reverb', 'stereo', 'limit'];

/** Default params of an effect. */
export function defaultFxParams(id) {
  const def = AUDIO_EFFECTS[id];
  const out = {};
  if (def) for (const p of def.params) out[p.key] = p.def;
  return out;
}

/** Classic "Reduce noise" switch (round 1): same strength as before. */
export const CLASSIC_DENOISE = { amount: 32, auto: 0, floor: -40 };

// ---------------------------------------------------------------- spec

function cleanParams(id, params) {
  const def = AUDIO_EFFECTS[id];
  const out = {};
  for (const p of def.params) out[p.key] = r3(clamp(num(params?.[p.key], p.def), p.min, p.max));
  return out;
}

/** The definition of a param that may move over time, or null. */
export const animParam = (id, key) => AUDIO_EFFECTS[id]?.params.find((p) => p.key === key && p.anim) ?? null;

/** Keyframe path of a rack param: audio.fx.<index>.params.<key>. */
export const FX_PATH = /^audio\.fx\.(\d+)\.params\.(\w+)$/;

/** Low / high cut: 0 (off) is where the filter is wide open, so it can move from and to "off". */
const open = (id, key, v) => (id !== 'cut' ? v : key === 'lp' ? (v <= 0 ? 20000 : v) : key === 'hp' ? Math.max(20, v) : v);

/** Value of a moving param at t (points [[t, v], ...], sorted; the later of two points at t counts). */
export function autoAt(pts, t, log) {
  if (t < pts[0][0]) return pts[0][1];
  let lo = 0, hi = pts.length;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] <= t) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[lo + 1];
  if (!b) return a[1];
  return mixValue(a[1], b[1], (t - a[0]) / (b[0] - a[0]), log);
}

/** Between two values: a straight line, or for frequencies equal steps in octaves. */
export const mixValue = (a, b, k, log) => (log ? Math.exp(Math.log(Math.max(20, a)) + (Math.log(Math.max(20, b)) - Math.log(Math.max(20, a))) * k) : a + (b - a) * k);

/** Checked automation of an effect: {key: points}. A param that never changes is left to `params`. */
function cleanAuto(id, raw, params) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const p of AUDIO_EFFECTS[id].params) {
    if (!p.anim || !Array.isArray(raw[p.key])) continue;
    const pts = raw[p.key]
      .filter((k) => Array.isArray(k) && Number.isFinite(Number(k[0])) && Number.isFinite(Number(k[1]))).slice(0, AUTO_MAX)
      .map(([t, v]) => [Math.round(Number(t) * 1e5) / 1e5, r3(open(id, p.key, clamp(Number(v), p.min, p.max)))])
      .sort((a, b) => a[0] - b[0]);
    if (!pts.length) continue;
    params[p.key] = pts[0][1];
    if (pts.some((k) => k[1] !== pts[0][1])) out[p.key] = pts;
  }
  return Object.keys(out).length ? out : null;
}

/** One effect of a spec, or null when it changes nothing. */
function cleanEffect(id, rawParams, rawAuto) {
  const params = cleanParams(id, rawParams);
  const auto = cleanAuto(id, rawAuto, params);
  if (auto) return { id, params, auto };
  return audible(id, params) ? { id, params } : null;
}

/** Does an effect with these params change the sound at all? */
function audible(id, p) {
  switch (id) {
    case 'eq': return EQ_BANDS.some((b) => Math.abs(p[`g${b.n}`]) >= 0.05);
    case 'filter': return !(p.type === 0 && p.cutoff >= 20000) && !(p.type === 1 && p.cutoff <= 20);
    case 'drive': return p.mix > 0 || p.level !== 0;
    case 'cut': return p.hp >= 20 || (p.lp > 0 && p.lp < 20000);
    case 'comp': return p.ratio > 1.01 || p.makeup > 0;
    case 'limit': return true;
    case 'gate': return p.reduction > 0;
    case 'deess': return p.amount > 0;
    case 'dehum': return true;
    case 'declick': return p.amount > 0;
    case 'denoise': return p.amount > 0;
    case 'isolate': return p.amount > 0;
    case 'reverb': return p.mix > 0;
    case 'delay': return p.mix > 0 && p.feedback >= 0;
    case 'pitch': return Math.abs(p.semitones) >= 0.01;
    case 'stereo': return p.width !== 100 || p.source !== 0 || p.swap !== 0;
    default: return false;
  }
}

/**
 * The canonical processing spec of a clip's audio settings, or null when the
 * clip plays its own sound. `a` is ClipAudio (web/src/lib/project.ts).
 * `auto(index)`: the moving params of rack effect `index`, {key: points}, or null.
 */
export function specOf(a, voices, auto) {
  if (!a) return null;
  const fx = [];
  const rack = Array.isArray(a.fx) ? a.fx : [];
  if (a.denoise && !rack.some((e) => e && e.id === 'denoise' && e.on !== false)) fx.push({ id: 'denoise', params: cleanParams('denoise', CLASSIC_DENOISE) });
  for (const [i, e] of rack.entries()) {
    if (!e || e.on === false || !AUDIO_EFFECTS[e.id]) continue;
    const clean = cleanEffect(e.id, e.params, auto?.(i));
    if (clean) fx.push(clean);
  }
  const voice = a.voice && a.voice !== 'none' && (!voices || voices[a.voice]) ? String(a.voice) : null;
  if (!fx.length && !voice) return null;
  return voice ? { fx, voice } : { fx };
}

/** Re-validate a spec that came over the wire. */
export function normalizeSpec(raw, voices) {
  if (!raw || typeof raw !== 'object') return null;
  const fx = [];
  for (const e of Array.isArray(raw.fx) ? raw.fx : []) {
    if (!e || !AUDIO_EFFECTS[e.id]) continue;
    const clean = cleanEffect(e.id, e.params, e.auto);
    if (clean) fx.push(clean);
  }
  const voice = raw.voice && voices?.[raw.voice] && raw.voice !== 'none' ? String(raw.voice) : null;
  if (!fx.length && !voice) return null;
  return voice ? { fx, voice } : { fx };
}

/** Stable string for a spec (equal settings, equal string). */
export const specString = (spec) => (spec ? JSON.stringify(spec) : '');

/** Small, stable hash (FNV-1a, 52 bits as base36) for cache keys. */
export function hashString(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 2246822519) >>> 0;
  }
  return h1.toString(36) + (h2 & 0xfffff).toString(36);
}

// ---------------------------------------------------------------- ffmpeg

/** atempo factors (each within 0.5..2) whose product is `f`. */
export function tempoChain(f) {
  const out = [];
  while (f > 2) { out.push(2); f /= 2; }
  while (f < 0.5) { out.push(0.5); f /= 0.5; }
  if (Math.abs(f - 1) > 1e-4) out.push(f);
  return out.map((x) => `atempo=${f6(x)}`);
}

/** Shift the pitch by `ratio` (2 = an octave up) without changing the length. */
export const pitchFilters = (ratio) => [`asetrate=${Math.round(RATE * ratio)}`, `aresample=${RATE}`, ...tempoChain(1 / ratio)];

const lin = (db) => Math.pow(10, db / 20);

/** Escape a file path for use as a filter option value inside a filtergraph. */
export function graphPath(p) {
  const opt = String(p).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
  return `'${opt.replace(/'/g, "'\\''")}'`;
}

const uses = (e, key) => !!e.auto?.[key];
/** Value of a param of a spec effect at t (seconds of the file the chain reads). */
const valueOf = (e, key, t) => (e.auto?.[key] ? autoAt(e.auto[key], t, !!animParam(e.id, key)?.log) : e.params[key]);

/**
 * A filter with its options, moving when `keys` of the effect do: `opts(get)` gives
 * [[option, command, value], ...] at one moment. A moving one gets a name and a list of
 * commands (ctx.commands), read just before it so it works on the file's own time.
 */
function moving(e, keys, name, opts, fixed, ctx) {
  const auto = keys.some((k) => uses(e, k));
  const at = (t) => opts((k) => valueOf(e, k, t));
  const step = AUTO_STEP / RATE;
  const from = ctx.from ?? 0;
  const first = at(from + step / 2);
  const line = (tag) => `${name}${tag}=${[...first.map(([o, , v]) => `${o}=${f6(v)}`), ...fixed].join(':')}`;
  if (!auto) return [line('')];
  const id = `m${ctx.n = (ctx.n ?? 0) + 1}`;
  const last = first.map(([, , v]) => v);
  // Only the stretches where something moves are looked at.
  const pts = keys.flatMap((k) => e.auto?.[k] ?? []).map((k) => k[0] - from);
  const i0 = Math.max(0, Math.floor(Math.min(...pts) / step) - 1), i1 = Math.min(Math.ceil((ctx.len ?? 1e9) / step), Math.ceil(Math.max(...pts) / step) + 1);
  const cmds = [];
  for (let i = i0; i <= i1; i++) {
    const now = [];
    for (const [j, [, cmd, v]] of at(from + (i + 0.5) * step).entries()) {
      // Steps below what can be heard are saved up.
      if (Math.abs(v - last[j]) <= 0.0015 * Math.max(Math.abs(last[j]), 1e-3) && i < i1) continue;
      if (v === last[j]) continue;
      last[j] = v;
      // A named filter is "m1" up to ffmpeg 6.0 (our Macs) and "lowpass@m1" after it (our Windows); the other name reaches nobody.
      now.push(`${id} ${cmd} ${f6(v)}`, `${name}@${id} ${cmd} ${f6(v)}`);
    }
    if (now.length) cmds.push(`${f6(Math.max(0, i * step - 2e-6))} ${now.join(', ')};`);
  }
  if (!cmds.length) return [line('')];
  return [`asetnsamples=n=${AUTO_STEP}:p=0`, `asendcmd=f=${graphPath(ctx.commands(cmds.join('\n') + '\n'))}`, line(`@${id}`)];
}

/** How much of a filter is heard near its open end: it is out of the way completely at 20 kHz / 20 Hz. */
const lpMix = (f) => clamp(Math.log(20000 / f) / Math.log(20000 / 16000), 0, 1);
const hpMix = (f) => clamp(Math.log(f / 20) / Math.log(30 / 20), 0, 1);
/** Moving biquads use the form that stays clean while its settings change. */
const BIQUAD = ['t=q', 'a=zdf'];

function filterEffect(e, ctx) {
  const { type, slope } = e.params;
  const steep = slope >= 24;
  // Two Butterworth halves; resonance lifts the second.
  const qs = steep && type !== 2 ? [() => 0.5412, (q) => 1.3066 * (q / 0.71)] : steep ? [(q) => q, (q) => q] : [(q) => q];
  const name = ['lowpass', 'highpass', 'bandpass'][type] ?? 'lowpass';
  return qs.flatMap((q) => moving(e, ['cutoff', 'q'], name, (get) => {
    const f = get('cutoff');
    return [['f', 'f', Math.min(f, 23000)], ['w', 'w', Math.max(0.1, q(get('q')))], ['m', 'm', type === 0 ? lpMix(f) : type === 1 ? hpMix(f) : 1]];
  }, BIQUAD, ctx));
}

/** Plain filters for one effect (everything except those with a dry and a wet path, see chainGraph). */
function simpleFilters(e, ctx) {
  const { id, params: p } = e;
  switch (id) {
    case 'eq': {
      const out = [];
      for (const b of EQ_BANDS) {
        const keys = [`f${b.n}`, `g${b.n}`, `q${b.n}`];
        const type = b.type === 'bell' ? 'equalizer' : b.type;
        if (keys.some((k) => uses(e, k))) {
          out.push(...moving(e, keys, type, (get) => [['f', 'f', clamp(get(keys[0]), 20, 20000)], ['w', 'w', get(keys[2])], ['g', 'g', get(keys[1])]], BIQUAD, ctx));
          continue;
        }
        const g = p[`g${b.n}`];
        if (Math.abs(g) < 0.05) continue;
        out.push(`${type}=f=${clamp(p[`f${b.n}`], 20, 20000)}:t=q:w=${p[`q${b.n}`]}:g=${g}`);
      }
      return out;
    }
    case 'filter':
      return filterEffect(e, ctx);
    case 'cut': {
      const out = [];
      const n = p.slope >= 24 ? 2 : 1;
      const w = ['w', 'w', 0.707];
      for (let i = 0; i < n; i++) {
        if (uses(e, 'hp')) out.push(...moving(e, ['hp'], 'highpass', (get) => [['f', 'f', get('hp')], w, ['m', 'm', hpMix(get('hp'))]], BIQUAD, ctx));
        else if (p.hp >= 20) out.push(`highpass=f=${p.hp}:t=q:w=0.707`);
        if (uses(e, 'lp')) out.push(...moving(e, ['lp'], 'lowpass', (get) => [['f', 'f', Math.max(200, get('lp'))], w, ['m', 'm', lpMix(get('lp'))]], BIQUAD, ctx));
        else if (p.lp > 0 && p.lp < 20000) out.push(`lowpass=f=${Math.max(200, p.lp)}:t=q:w=0.707`);
      }
      return out;
    }
    case 'comp':
      return [`acompressor=threshold=${f6(lin(p.threshold))}:ratio=${p.ratio}:attack=${p.attack}:release=${p.release}:makeup=${f6(Math.max(1, lin(p.makeup)))}:knee=${p.knee}:detection=rms`];
    case 'limit':
      return [`alimiter=limit=${f6(clamp(lin(p.ceiling), 0.0625, 1))}:attack=5:release=${p.release}:level=0:latency=1`];
    case 'gate':
      return [`agate=threshold=${f6(lin(p.threshold))}:range=${f6(clamp(lin(-p.reduction), 0, 1))}:attack=${p.attack}:release=${p.release}:ratio=4:knee=2`];
    case 'deess':
      return [`deesser=i=${f6(p.amount / 100)}:m=0.6:f=${f6(clamp(p.freq / 100, 0, 1))}`];
    case 'declick':
      // Autoregressive click detection: a lower threshold catches softer clicks.
      return [`adeclick=w=40:o=75:a=2:t=${f6(10 - 8 * clamp(p.amount / 100, 0, 1))}:b=2`];
    case 'dehum': {
      const out = [];
      for (let k = 1; k <= p.harmonics; k++) out.push(`bandreject=f=${p.freq * k}:t=h:w=${p.width}`);
      return out;
    }
    case 'denoise':
      // The noise floor matters most: measured from the quietest moments unless set by hand.
      return [`afftdn=nr=${f6(2 + (p.amount / 100) * 38)}:nf=${p.auto ? clamp(Math.round(num(ctx.noiseFloor, -45)), -80, -20) : p.floor}`];
    case 'isolate':
      if (!ctx.model) throw new Error('The voice isolation model is not available');
      // RNNoise works on 48 kHz; mix blends the cleaned voice with the original.
      return [`arnndn=m=${graphPath(ctx.model)}:mix=${f6(p.amount / 100)}`];
    case 'delay': {
      const taps = [], decays = [];
      // Moving amount: only the repeats, at full level (chainGraph mixes them in).
      const mix = uses(e, 'mix') ? 1 : p.mix / 100, fb = p.feedback / 100;
      for (let k = 1; k <= 12; k++) {
        const d = mix * Math.pow(fb, k - 1);
        if (k > 1 && d < 0.01) break;
        taps.push(Math.round(p.time * k));
        decays.push(r3(d));
      }
      return [`aecho=${uses(e, 'mix') ? '0.000001' : 1}:1:${taps.join('|')}:${decays.join('|')}`];
    }
    case 'pitch':
      return pitchFilters(Math.pow(2, p.semitones / 12));
    case 'stereo': {
      const out = [];
      if (p.source === 1) out.push('pan=stereo|c0=c0|c1=c0');
      else if (p.source === 2) out.push('pan=stereo|c0=c1|c1=c1');
      if (uses(e, 'width')) out.push(...moving(e, ['width'], 'extrastereo', (get) => [['m', 'm', get('width') / 100]], ['c=0'], ctx));
      else if (p.width !== 100) out.push(`extrastereo=m=${f6(p.width / 100)}:c=0`);
      if (p.swap) out.push('pan=stereo|c0=c1|c1=c0');
      return out;
    }
    default:
      return [];
  }
}

/**
 * The processing chain as filter_complex statements, from `inLabel` to
 * `outLabel`. ctx: {voices, model (RNNoise file), ir(params) -> input label,
 * from, len (the part of the file that is read), commands(text) -> file (moving params)}.
 */
export function chainGraph(spec, inLabel, outLabel, ctx) {
  const stmts = [];
  let cur = inLabel;
  let filters = [];
  let n = 0;
  const label = () => `[fx${n++}]`;
  const flush = () => {
    if (!filters.length) return;
    const next = label();
    stmts.push(`${cur}${filters.join(',')}${next}`);
    cur = next;
    filters = [];
  };
  /** Mix a changed copy of the sound with the untouched one; the gains follow the effect's `keys`. */
  const blend = (e, keys, wetPath, dry, wet) => {
    flush();
    const [d, w, dd, ww, out] = Array.from({ length: 5 }, label);
    const gain = (fn) => moving(e, keys, 'volume', (get) => [['volume', 'volume', fn(get)]], [], ctx).join(',');
    stmts.push(`${cur}asplit=2${d}${w}`);
    stmts.push(`${w}${wetPath},${gain(wet)}${ww}`);
    stmts.push(`${d}${gain(dry)}${dd}`);
    stmts.push(`${dd}${ww}amix=inputs=2:normalize=0:duration=first${out}`);
    cur = out;
  };
  const bent = (get) => (get('mix') / 100) * (Math.PI / 2);
  for (const e of spec?.fx ?? []) {
    if (e.id === 'reverb') {
      // The room hears everything; only its level moves, so a tail rings on.
      blend(e, ['mix'], `${ctx.ir(e.params)}afir=gtype=none:dry=1:wet=1:irfmt=input:maxir=8`, (get) => Math.cos(bent(get)), (get) => Math.sin(bent(get)));
    } else if (e.id === 'delay' && uses(e, 'mix')) {
      blend(e, ['mix'], simpleFilters(e, ctx).join(','), () => 1, (get) => get('mix') / 100);
    } else if (e.id === 'drive') {
      // tanh, scaled so a full-scale peak stays one: quiet parts come up, loud ones round off.
      const pre = moving(e, ['drive'], 'volume', (get) => [['volume', 'volume', lin(get('drive'))]], [], ctx).join(',');
      blend(e, ['drive', 'mix', 'level'], `${pre},asoftclip=type=tanh`,
        (get) => (1 - get('mix') / 100) * lin(get('level')),
        (get) => (get('mix') / 100) * lin(get('level')) / Math.tanh(lin(get('drive'))));
    } else {
      filters.push(...simpleFilters(e, ctx));
      // Filters that change the channel layout or rate: bring it back to 48 kHz stereo.
      if (e.id === 'isolate' || e.id === 'pitch') filters.push(`aresample=${RATE}`, 'aformat=sample_fmts=fltp:channel_layouts=stereo');
    }
  }
  if (spec?.voice && ctx.voices?.[spec.voice]) filters.push(...ctx.voices[spec.voice].filters);
  // Small blocks were only for the moving params.
  filters.push(ctx.n ? 'asetnsamples=n=1024:p=0' : 'anull');
  stmts.push(`${cur}${filters.join(',')}${outLabel}`);
  return stmts;
}

// ---------------------------------------------------------------- frequency response (for drawing)

/** Magnitude (dB) of an RBJ biquad at frequency f (same formulas as ffmpeg's biquads). */
function biquadDb(type, f0, q, g, f, rate = RATE) {
  const A = Math.pow(10, g / 40);
  const w0 = (2 * Math.PI * Math.min(f0, rate / 2 - 1)) / rate;
  const cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'bell') {
    b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s);
    a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s;
  } else if (type === 'highshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s);
    a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s;
  } else if (type === 'highpass') {
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
    a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  } else { // lowpass
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
    a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
  }
  const w = (2 * Math.PI * f) / rate;
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
  const dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

/** EQ response (dB) at each frequency in `freqs`; `band` limits it to one band. */
export function eqResponse(params, freqs, band) {
  const p = cleanParams('eq', params);
  return freqs.map((f) => {
    let db = 0;
    for (const b of EQ_BANDS) {
      if (band && b.n !== band) continue;
      const g = p[`g${b.n}`];
      if (Math.abs(g) < 0.05) continue;
      db += biquadDb(b.type, p[`f${b.n}`], p[`q${b.n}`], g, f);
    }
    return db;
  });
}

/** Low / high cut response (dB). */
export function cutResponse(params, freqs) {
  const p = cleanParams('cut', params);
  const n = p.slope >= 24 ? 2 : 1;
  return freqs.map((f) => {
    let db = 0;
    if (p.hp >= 20) db += n * biquadDb('highpass', p.hp, 0.707, 0, f);
    if (p.lp > 0 && p.lp < 20000) db += n * biquadDb('lowpass', Math.max(200, p.lp), 0.707, 0, f);
    return db;
  });
}

/** The same for the Filter effect, at its resting cutoff or the one given. */
export function filterResponse(params, freqs) {
  const p = cleanParams('filter', params);
  if (!audible('filter', p) || p.type === 2) return freqs.map(() => 0);
  const type = p.type === 1 ? 'highpass' : 'lowpass';
  const qs = p.slope >= 24 ? [0.5412, 1.3066 * (p.q / 0.71)] : [p.q];
  return freqs.map((f) => qs.reduce((db, q) => db + biquadDb(type, p.cutoff, q, 0, f), 0));
}

// ---------------------------------------------------------------- presets

/** Equalizer presets (gains only; frequencies and widths as listed). */
export const EQ_PRESETS = [
  { id: 'flat', name: 'Flat', params: {} },
  { id: 'clarity', name: 'Voice clarity', params: { f1: 120, g1: -2, f2: 300, g2: -2.5, q2: 1.2, f4: 3500, g4: 4, q4: 1, f6: 10000, g6: 2 } },
  { id: 'warm', name: 'Warm voice', params: { f1: 150, g1: 3, f2: 400, g2: -1.5, f4: 3000, g4: 1.5, f6: 9000, g6: -2 } },
  { id: 'bass', name: 'Bass boost', params: { f1: 90, g1: 6, f2: 250, g2: -1 } },
  { id: 'basscut', name: 'Less bass', params: { f1: 150, g1: -8 } },
  { id: 'treble', name: 'Bright', params: { f5: 6000, g5: 3, f6: 11000, g6: 5 } },
  { id: 'demud', name: 'De-mud', params: { f2: 350, g2: -5, q2: 1.4 } },
  { id: 'telephone', name: 'Telephone', params: { f1: 400, g1: -18, f2: 1700, g2: 6, q2: 0.8, f6: 3400, g6: -18 } },
  { id: 'smile', name: 'Loudness smile', params: { f1: 80, g1: 5, f3: 1200, g3: -2, q3: 0.7, f6: 9000, g6: 4 } },
];

/** Whole-clip presets: a type, an effect rack and loudness. */
export const AUDIO_PRESETS = [
  {
    id: 'clear-voice', name: 'Clear voice', role: 'dialogue', hint: 'Cleaner, clearer speech',
    fx: [['cut', { hp: 80, lp: 0 }], ['denoise', { amount: 35 }], ['eq', EQ_PRESETS[1].params], ['comp', { threshold: -22, ratio: 3, makeup: 3 }], ['deess', { amount: 30 }]],
    normalize: -16,
  },
  {
    id: 'podcast', name: 'Podcast voice', role: 'dialogue', hint: 'Close, warm and even',
    fx: [['cut', { hp: 90 }], ['denoise', { amount: 40 }], ['eq', { f1: 120, g1: 2, f2: 350, g2: -3, q2: 1.2, f4: 4000, g4: 4, f6: 11000, g6: 1.5 }],
      ['comp', { threshold: -26, ratio: 4, attack: 8, release: 120, makeup: 5 }], ['deess', { amount: 40 }], ['limit', { ceiling: -1 }]],
    normalize: -16,
  },
  {
    id: 'noisy-location', name: 'Noisy location', role: 'dialogue', hint: 'Isolates the voice from noise and music',
    fx: [['isolate', { amount: 90 }], ['cut', { hp: 100 }], ['eq', { f4: 3500, g4: 3 }], ['comp', { threshold: -24, ratio: 3, makeup: 3 }]],
    normalize: -16,
  },
  {
    id: 'radio', name: 'Radio host', role: 'dialogue', hint: 'Punchy, dense broadcast sound',
    fx: [['cut', { hp: 110 }], ['eq', { f1: 110, g1: 3, f2: 300, g2: -3, f4: 3800, g4: 5, f6: 10000, g6: 3 }],
      ['comp', { threshold: -30, ratio: 6, attack: 3, release: 90, makeup: 7 }], ['limit', { ceiling: -1 }]],
    normalize: -14,
  },
  {
    id: 'phone', name: 'Phone call', role: 'dialogue', hint: 'Narrow, lo-fi phone line',
    fx: [['cut', { hp: 400, lp: 3200, slope: 24 }], ['eq', { f3: 1700, g3: 5, q3: 0.9 }], ['comp', { threshold: -24, ratio: 6, makeup: 4 }]],
    normalize: -18,
  },
  {
    id: 'music-bed', name: 'Music under voice', role: 'music', hint: 'Quieter music that ducks under speech',
    fx: [['eq', { f2: 400, g2: -2, q2: 0.8, f4: 3000, g4: -3, q4: 0.8 }]],
    normalize: -22, duck: { on: true, amount: 12 },
  },
  {
    id: 'music-punch', name: 'Punchy music', role: 'music', hint: 'More bass and sparkle, louder',
    fx: [['eq', EQ_PRESETS[8].params], ['comp', { threshold: -18, ratio: 2.5, attack: 20, release: 200, makeup: 2 }], ['limit', { ceiling: -1 }]],
    normalize: -14,
  },
  {
    id: 'lofi', name: 'Lo-fi', role: 'music', hint: 'Warm, narrow and soft',
    fx: [['cut', { hp: 180, lp: 5000, slope: 12 }], ['stereo', { width: 60 }], ['reverb', { size: 0.8, mix: 15, tone: 30 }]],
    normalize: -18,
  },
  {
    id: 'big-room', name: 'Big room', role: 'sfx', hint: 'Large hall reverb',
    fx: [['reverb', { size: 3.2, mix: 35, predelay: 30, tone: 50 }]],
    normalize: null,
  },
  {
    id: 'vlog', name: 'Vlog voice', role: 'dialogue', hint: 'Bright and loud for phones',
    fx: [['cut', { hp: 90 }], ['denoise', { amount: 30 }], ['eq', { f2: 300, g2: -2, f4: 4000, g4: 4, f6: 11000, g6: 3 }], ['comp', { threshold: -24, ratio: 4, makeup: 5 }], ['deess', { amount: 35 }], ['limit', { ceiling: -1 }]],
    normalize: -14,
  },
  {
    id: 'echoey-room', name: 'Echoey room fix', role: 'dialogue', hint: 'Less room echo and boom',
    fx: [['isolate', { amount: 60 }], ['gate', { threshold: -42, reduction: 12, attack: 3, release: 160 }], ['eq', EQ_PRESETS[6].params], ['comp', { threshold: -22, ratio: 3, makeup: 3 }]],
    normalize: -16,
  },
  {
    id: 'asmr', name: 'Close & soft', role: 'dialogue', hint: 'Intimate, detailed, gentle',
    fx: [['cut', { hp: 60 }], ['denoise', { amount: 45 }], ['eq', { f1: 120, g1: 2, f5: 7000, g5: 3, f6: 12000, g6: 4 }], ['comp', { threshold: -30, ratio: 2, attack: 15, release: 250, makeup: 6 }]],
    normalize: -18,
  },
  {
    id: 'deep-voice', name: 'Deep voice', role: 'dialogue', hint: 'Lower and fuller',
    fx: [['pitch', { semitones: -3 }], ['eq', { f1: 120, g1: 3, f2: 350, g2: -2 }], ['comp', { threshold: -24, ratio: 3, makeup: 3 }]],
    normalize: -16,
  },
  {
    id: 'chipmunk', name: 'Chipmunk', role: 'dialogue', hint: 'High and squeaky',
    fx: [['pitch', { semitones: 7 }], ['cut', { hp: 150 }]],
    normalize: -16,
  },
  {
    id: 'megaphone', name: 'Megaphone', role: 'dialogue', hint: 'Distant loudspeaker',
    fx: [['cut', { hp: 600, lp: 3800, slope: 24 }], ['eq', { f3: 1800, g3: 8, q3: 1.2 }], ['comp', { threshold: -30, ratio: 8, makeup: 8 }], ['reverb', { size: 0.6, mix: 12, tone: 70 }]],
    normalize: -16,
  },
  {
    id: 'breaths', name: 'Soften breaths & clicks', role: 'dialogue', hint: 'Quieter breaths between phrases, no mouth clicks',
    fx: [['declick', { amount: 60 }], ['gate', { threshold: -40, reduction: 14, attack: 2, release: 140 }]],
    normalize: -16,
  },
  {
    id: 'echo', name: 'Echo', role: 'sfx', hint: 'Repeats that trail off',
    fx: [['delay', { time: 380, feedback: 45, mix: 35 }]],
    normalize: null,
  },
  {
    id: 'underwater', name: 'Underwater', role: 'sfx', hint: 'Muffled and far away',
    fx: [['cut', { hp: 0, lp: 600, slope: 24 }], ['reverb', { size: 1.6, mix: 30, tone: 15 }]],
    normalize: null,
  },
  {
    id: 'ambience', name: 'Background ambience', role: 'ambience', hint: 'Wide, low and out of the way',
    fx: [['cut', { hp: 60 }], ['stereo', { width: 140 }]],
    normalize: -28, duck: { on: true, amount: 6 },
  },
];
