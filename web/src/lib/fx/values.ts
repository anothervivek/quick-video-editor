// Params and inputs of a custom shader as people and assistants write them
// (a color as #hex or [r, g, b], a choice by name...) turned into what a clip
// stores: one number per value.

import type { Project } from '../project';
import { InputRef, ShaderDef, ShaderParam, paramKeys } from '../shaders';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function one(p: ShaderParam, v: unknown): number[] | string {
  const want = paramKeys(p).length;
  if (want > 1) {
    if (p.type === 'color' && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
    return Array.isArray(v) && v.length === want && v.every(finite) ? v : `${p.key} takes ${p.type === 'color' ? '#rrggbb or [r, g, b] from 0 to 1' : '[x, y]'}`;
  }
  if (p.type === 'bool' && typeof v === 'boolean') return [v ? 1 : 0];
  if (p.type === 'choice') {
    const i = typeof v === 'string' ? p.options!.findIndex((o) => o.toLowerCase() === v.toLowerCase()) : v;
    return finite(i) && p.options![i] !== undefined ? [i] : `${p.key} must be one of ${p.options!.join(', ')}`;
  }
  if (!finite(v)) return `${p.key} must be a number`;
  if ((p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max)) return `${p.key} must be ${p.min ?? '…'} to ${p.max ?? '…'}`;
  return [v];
}

/** Values by param key, or by stored key (tint_r), as stored numbers. */
export function readParams(def: ShaderDef, raw: Record<string, unknown> = {}): { values: Record<string, number>; errors: string[] } {
  const values: Record<string, number> = {}, errors: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const p = def.params.find((x) => x.key === k);
    if (p) {
      const r = one(p, v);
      if (typeof r === 'string') errors.push(r); else paramKeys(p).forEach((key, i) => { values[key] = r[i]; });
    } else if (def.params.some((x) => paramKeys(x).includes(k))) {
      if (finite(v)) values[k] = v; else errors.push(`${k} must be a number`);
    } else errors.push(`${def.name} has no param "${k}" (it has: ${def.params.map((x) => x.key).join(', ') || 'none'})`);
  }
  return { values, errors };
}

/** Inputs by key: { clip }, { clip, part: 'cutout' } or { media, time }. An empty object takes an input off again (`off`). */
export function readInputs(p: Project, media: { name: string }[], def: ShaderDef, raw: Record<string, unknown> = {}): { inputs: Record<string, InputRef>; off: string[]; errors: string[] } {
  const inputs: Record<string, InputRef> = {}, off: string[] = [], errors: string[] = [];
  const own = (def.inputs ?? []).filter((x) => x.from === 'clip');
  for (const [k, v] of Object.entries(raw)) {
    if (!own.some((x) => x.key === k)) { errors.push(`${def.name} has no input "${k}" to connect (it has: ${own.map((x) => x.key).join(', ') || 'none'})`); continue; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { errors.push(`${k} must be { clip } or { media, time }`); continue; }
    const r = v as InputRef, extra = Object.keys(r).filter((x) => !['clip', 'media', 'time', 'part'].includes(x));
    if (extra.length) errors.push(`${k}: ${extra.join(', ')} is not a field of an input (clip, part, media, time)`);
    else if (r.part !== undefined && (r.part !== 'cutout' || !r.clip)) errors.push(`${k}: part can only be "cutout", of a clip`);
    else if (r.clip !== undefined && r.media !== undefined) errors.push(`${k} takes a clip or a media file, not both`);
    else if (r.clip !== undefined) { if (p.clips.some((c) => c.id === r.clip)) inputs[k] = { clip: r.clip, ...(r.part ? { part: r.part } : {}) }; else errors.push(`${k}: no clip "${r.clip}"`); }
    else if (r.media !== undefined) {
      if (!media.some((m) => m.name === r.media)) errors.push(`${k}: no media named "${r.media}"`);
      else if (r.time !== undefined && !(finite(r.time) && r.time >= 0)) errors.push(`${k}: time must be seconds from 0`);
      else inputs[k] = { media: r.media, ...(r.time ? { time: r.time } : {}) };
    } else off.push(k);
  }
  return { inputs, off, errors };
}
