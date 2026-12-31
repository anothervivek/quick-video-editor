// Shared by the features-*.test.mjs files: the app with models switched off,
// a runTool shortcut, WAV exports read back as samples, and extra test sounds.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FFMPEG } from '../../server/bin.js';
import { launch, SLOW } from './app.mjs';
import { MEDIA } from './media.mjs';

/** A plain file where the models folder goes: every model download fails before it starts, so tests never fetch one. */
const noModels = (data) => { fs.mkdirSync(path.join(data, '.cache'), { recursive: true }); fs.writeFileSync(path.join(data, '.cache', 'models'), 'off in tests'); };

/** Start the app. `make`: { name: ffmpeg arguments } for test files of its own. Returns launch()'s result plus tool() and reset(). */
export async function start({ make = {}, media = [], seed, ...o } = {}) {
  const a = await launch({
    ...o, media,
    seed: (data) => {
      noModels(data);
      for (const [name, args] of Object.entries(make)) {
        // Kept under what they are made of: two tests may use one name for different files, and a changed recipe makes a new file.
        const file = path.join(MEDIA, `made-${createHash('sha1').update(JSON.stringify(args)).digest('hex').slice(0, 12)}-${name}`);
        if (!fs.existsSync(file)) {
          const tmp = path.join(MEDIA, `tmp-${process.pid}-${name}`);
          execFileSync(FFMPEG, ['-y', '-v', 'error', ...args, tmp]);
          fs.renameSync(tmp, file);
        }
        fs.copyFileSync(file, path.join(data, 'media', name));
      }
      seed?.(data);
    },
  });
  const { page } = a;
  page.setDefaultTimeout(60_000);
  await page.waitForFunction((n) => window.__qveDebug.editor.get().media.length >= n, media.length + Object.keys(make).length);
  await page.evaluate(() => { window.__qveDebug.appState.app.set({ homeOpen: false, tourOpen: false }); });
  /** Call an assistant tool: { err, text, data } (data = the JSON after the summary line). */
  const call = (name, args = {}) => page.evaluate(async ([name, args]) => {
    const r = await window.__qveDebug.mcp.runTool(name, args);
    const text = r.content.map((c) => c.text ?? '').join('\n'), i = text.indexOf('\n');
    let data; try { data = JSON.parse(i < 0 ? text : text.slice(i + 1)); } catch { /* words only */ }
    return { err: !!r.isError, text, data };
  }, [name, args]);
  const tool = async (name, args) => { const r = await call(name, args); assert.ok(!r.err, `${name} ${JSON.stringify(args)}: ${r.text}`); return r; };
  const project = () => page.evaluate(() => window.__qveDebug.editor.get().project);
  const reset = () => page.evaluate(() => {
    const q = window.__qveDebug;
    q.engine.pause(); q.actions.seek(0);
    q.setProject((p) => ({ ...q.project.EMPTY_PROJECT, media: p.media, canvas: { ...q.project.DEFAULT_CANVAS, auto: false } }));
    q.editor.set({ past: [], future: [], selection: [] });
  });
  /** Add media; returns the new clip's id. */
  const add = async (media, x = {}) => (await tool('add_to_timeline', { media, ...x })).data.id;
  /** Export with the export queue and wait; returns the file's path. */
  const exportFile = async (args) => {
    const { data } = await tool('export', { name: 'test', ...args });
    const s = await tool('get_export_status', { job_id: data.job_id, wait_seconds: 90 * SLOW });
    const it = JSON.parse(s.text.slice(s.text.indexOf('{')));
    assert.equal(it.status, 'done', s.text);
    return path.join(a.data, 'exports', path.basename(it.file));
  };
  const wav = async (args = {}) => { const f = await exportFile({ format: 'wav', ...args }); const s = samples(f); fs.rmSync(f, { force: true }); return s; };
  return { ...a, call, tool, project, reset, add, exportFile, wav };
}

export const RATE = 48000;
/** Any sound file as { l, r } samples at 48 kHz. */
export function samples(file) {
  const b = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', String(RATE), '-'], { maxBuffer: 1 << 29 });
  const f = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const l = new Float32Array(f.length / 2), r = new Float32Array(f.length / 2);
  for (let i = 0; i < l.length; i++) { l[i] = f[2 * i]; r[i] = f[2 * i + 1]; }
  return { l, r, dur: l.length / RATE };
}
const db = (x) => 20 * Math.log10(Math.max(1e-7, x));
const part = (x, a, b) => x.subarray(Math.round(a * RATE), Math.round(b * RATE));
/** Level (dBFS, RMS) between a and b seconds. */
export const level = (x, a = 0, b = x.length / RATE) => { const s = part(x, a, b); let e = 0; for (const v of s) e += v * v; return db(Math.sqrt(e / Math.max(1, s.length))); };
/** Strength (dBFS) of one frequency between a and b seconds. */
export function tone(x, f, a, b) {
  const s = part(x, a, b); let re = 0, im = 0, w = 0;
  for (let i = 0; i < s.length; i++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / s.length); re += s[i] * h * Math.cos((2 * Math.PI * f * i) / RATE); im += s[i] * h * Math.sin((2 * Math.PI * f * i) / RATE); w += h; }
  return db((2 * Math.hypot(re, im)) / w);
}
