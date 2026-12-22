// Generates the built-in sound effects library in assets/sfx: every sound is
// synthesized by ffmpeg (aevalsrc expressions + filters), so it is our own.
//   node scripts/make-sfx.mjs           (skips sounds that already exist)
//   node scripts/make-sfx.mjs --force   (rebuilds all)
// The server also calls ensureSfx() on start, so a missing file is rebuilt.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SFX_DIR = path.join(ROOT, 'assets', 'sfx');

const PI = 'PI';
/** Noise in -1..1 (aevalsrc keeps the random() state between samples). */
const N = '(random(0)*2-1)';
/** Phase of an exponential sweep from f0 to f1 over d seconds. */
const sweep = (f0, f1, d) => {
  const k = Math.log(f1 / f0) / d;
  return `2*${PI}*${f0}*(exp(${k.toFixed(5)}*t)-1)/${k.toFixed(5)}`;
};
/** Gate + decay starting at t0. */
const hit = (t0, decay) => `gte(t,${t0})*exp(-${decay}*(t-${t0}))`;

/**
 * id, name, category, duration (s), aevalsrc expression, extra filters.
 * Keep each one short and quiet enough to sit under music (peaks ~ -3 dB).
 */
export const SFX = [
  { id: 'whoosh', name: 'Whoosh', category: 'Transitions', dur: 0.9,
    expr: `${N}*pow(sin(${PI}*t/0.9),2)*(0.6+0.4*sin(2*${PI}*3*t))`, af: 'lowpass=f=1800,highpass=f=180,volume=2.2' },
  { id: 'swoosh', name: 'Swoosh', category: 'Transitions', dur: 0.5,
    expr: `${N}*pow(t/0.12,2)*lt(t,0.12)+${N}*gte(t,0.12)*exp(-9*(t-0.12))`, af: 'bandpass=f=2600:t=h:w=2200,volume=2.4' },
  { id: 'riser', name: 'Riser', category: 'Transitions', dur: 3,
    expr: `(0.45*${N}+0.5*sin(${sweep(180, 1600, 3)}))*pow(t/3,2.2)`, af: 'highpass=f=150,lowpass=f=6000,volume=1.3' },
  { id: 'rise', name: 'Rise', category: 'Transitions', dur: 1.6,
    expr: `sin(${sweep(220, 880, 1.6)}+0.6*sin(2*${PI}*7*t))*min(1,t/0.2)*min(1,(1.6-t)/0.15)*0.6` },
  { id: 'impact', name: 'Impact', category: 'Hits', dur: 1.4,
    expr: `0.9*sin(${sweep(110, 38, 1.4)})*exp(-3.2*t)+0.7*${N}*exp(-28*t)`, af: 'lowpass=f=2500,volume=1.4' },
  { id: 'bass-drop', name: 'Bass drop', category: 'Hits', dur: 2,
    expr: `tanh(2.2*sin(${sweep(140, 32, 2)}))*min(1,t/0.03)*exp(-1.1*t)*0.8`, af: 'lowpass=f=900' },
  { id: 'pop', name: 'Pop', category: 'UI', dur: 0.18,
    expr: `sin(${sweep(900, 260, 0.18)})*min(1,t/0.004)*exp(-26*t)*0.9` },
  { id: 'click', name: 'Click', category: 'UI', dur: 0.06,
    expr: `(0.6*${N}+0.6*sin(2*${PI}*2200*t))*exp(-140*t)`, af: 'highpass=f=600' },
  { id: 'tick', name: 'Tick', category: 'UI', dur: 0.05,
    expr: `sin(2*${PI}*4200*t)*exp(-180*t)*0.8` },
  { id: 'ding', name: 'Ding', category: 'UI', dur: 1.6,
    expr: `(sin(2*${PI}*1320*t)+0.35*sin(2*${PI}*2640*t)+0.12*sin(2*${PI}*3960*t))*min(1,t/0.004)*exp(-3.2*t)*0.55` },
  { id: 'chime', name: 'Chime', category: 'UI', dur: 2.2,
    expr: `0.45*(sin(2*${PI}*1046.5*t)*${hit(0, 2.6)}+sin(2*${PI}*1318.5*t)*${hit(0.12, 2.6)}+sin(2*${PI}*1568*t)*${hit(0.24, 2.4)}+0.5*sin(2*${PI}*2093*t)*${hit(0.36, 2.2)})`,
    af: 'aecho=0.8:0.5:60:0.25' },
  { id: 'notification', name: 'Notification', category: 'UI', dur: 0.7,
    expr: `0.55*(sin(2*${PI}*880*t)*lt(t,0.14)*min(1,t/0.01)+sin(2*${PI}*1175*t)*${hit(0.16, 7)}*min(1,(t-0.16)/0.01))` },
  { id: 'shutter', name: 'Camera shutter', category: 'Foley', dur: 0.4,
    expr: `${N}*(${hit(0, 70)}+0.8*${hit(0.11, 45)})+0.4*sin(2*${PI}*180*t)*${hit(0.11, 40)}`, af: 'bandpass=f=3200:t=h:w=3800,volume=2' },
  { id: 'typing', name: 'Typing', category: 'Foley', dur: 1.8,
    expr: `${N}*(${[0, 0.13, 0.29, 0.38, 0.55, 0.71, 0.8, 0.97, 1.12, 1.24, 1.41, 1.58].map((t0, i) => `${(0.6 + 0.4 * ((i * 7) % 5) / 4).toFixed(2)}*${hit(t0, 160)}`).join('+')})`,
    af: 'bandpass=f=2800:t=h:w=3000,volume=2.2' },
  { id: 'glitch', name: 'Glitch', category: 'Hits', dur: 0.6,
    expr: `sgn(sin(2*${PI}*(200+1400*abs(sin(floor(t*28)*12.9898)))*t))*0.35*gt(sin(floor(t*28)*78.233),-0.4)+0.25*${N}*gt(sin(floor(t*41)*4.1),0.3)`,
    af: 'acrusher=bits=6:mode=lin:aa=0,lowpass=f=7000' },
  { id: 'boing', name: 'Boing', category: 'Cartoon', dur: 0.7,
    expr: `sin(2*${PI}*(220*t+40*sin(2*${PI}*9*t)*t*3))*exp(-4*t)*0.7` },
  { id: 'slide-whistle', name: 'Slide up', category: 'Cartoon', dur: 0.8,
    expr: `sin(${sweep(500, 1800, 0.8)})*min(1,t/0.05)*min(1,(0.8-t)/0.1)*0.5` },
  { id: 'heartbeat', name: 'Heartbeat', category: 'Hits', dur: 1.6,
    expr: `sin(2*${PI}*55*t)*(${hit(0, 14)}+0.7*${hit(0.22, 16)}+${hit(0.9, 14)}+0.7*${hit(1.12, 16)})`, af: 'lowpass=f=300,volume=1.6' },
];

const PEAK_DB = -3;

/** Render one sound, peak-normalized to PEAK_DB. */
function render(ffmpeg, s, out) {
  const src = `aevalsrc=exprs='${s.expr}':s=44100:d=${s.dur}`;
  const base = ['aformat=channel_layouts=mono', s.af, `afade=t=out:st=${Math.max(0, s.dur - 0.02)}:d=0.02`].filter(Boolean).join(',');
  // Pass 1: measure the peak.
  const probe = spawnSync(ffmpeg, ['-v', 'info', '-hide_banner', '-f', 'lavfi', '-i', src, '-af', base + ',volumedetect', '-f', 'null', '-']);
  const max = Number(/max_volume:\s*(-?[\d.]+) dB/.exec(probe.stderr?.toString() ?? '')?.[1]);
  const gain = Number.isFinite(max) ? Math.min(30, PEAK_DB - max) : 0;
  // Pass 2: encode at the target peak.
  const af = `${base},volume=${gain.toFixed(2)}dB,alimiter=limit=0.89:level=false`;
  const r = spawnSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', src, '-af', af, '-ac', '2', '-c:a', 'aac', '-b:a', '96k', out]);
  if (r.status !== 0) throw new Error(`${s.id}: ${r.stderr?.toString().trim()}`);
}

/** Make any missing sound files (all with force). Returns the index. */
export function ensureSfx({ force = false, ffmpeg } = {}) {
  fs.mkdirSync(SFX_DIR, { recursive: true });
  const bin = ffmpeg || process.env.FFMPEG_PATH || require('ffmpeg-static');
  const index = [];
  for (const s of SFX) {
    const file = path.join(SFX_DIR, `${s.id}.m4a`);
    if (force || !fs.existsSync(file)) render(bin, s, file);
    index.push({ id: s.id, name: s.name, category: s.category, duration: s.dur, file: `${s.id}.m4a` });
  }
  fs.writeFileSync(path.join(SFX_DIR, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  return index;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = ensureSfx({ force: process.argv.includes('--force') });
  const total = index.reduce((n, s) => n + fs.statSync(path.join(SFX_DIR, s.file)).size, 0);
  console.log(`Wrote ${index.length} sounds to ${path.relative(ROOT, SFX_DIR)} (${(total / 1024).toFixed(0)} KB)`);
}
