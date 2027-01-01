// Shader packs (.qvfx): custom shaders in one JSON file to share or keep.
// { format: 'qvfx', version: 1, name, author?, shaders: ShaderDef[], thumbs?: { id: data URL } }

import type { ShaderDef } from '../shaders';
import { checkDef, freeId } from './check';

export const PACK_EXT = '.qvfx';
export const MAX_PACK = 200;
const MAX_BYTES = 8_000_000, MAX_THUMB = 200_000;

export interface FxPack { name: string; author?: string; shaders: ShaderDef[]; thumbs?: Record<string, string> }

export function writePack(p: FxPack): string {
  return JSON.stringify({ format: 'qvfx', version: 1, name: p.name, ...(p.author ? { author: p.author } : {}), shaders: p.shaders, ...(p.thumbs && Object.keys(p.thumbs).length ? { thumbs: p.thumbs } : {}) }, null, 1);
}

/** Read a pack. Throws when it isn't one; shaders that are not well formed are left out and named in `problems`. */
export function readPack(text: string): { pack: FxPack; problems: string[] } {
  if (text.length > MAX_BYTES) throw new Error('This pack is too big');
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text); } catch { throw new Error('This file is not a shader pack (it is not JSON)'); }
  if (!raw || typeof raw !== 'object' || raw.format !== 'qvfx' || !Array.isArray(raw.shaders)) throw new Error('This file is not a shader pack');
  if (typeof raw.version !== 'number' || raw.version > 1) throw new Error('This pack was made with a newer version of Quick Video Editor');
  if (raw.shaders.length > MAX_PACK) throw new Error(`This pack has more than ${MAX_PACK} shaders`);
  const problems: string[] = [], shaders: ShaderDef[] = [], seen = new Set<string>();
  raw.shaders.forEach((s, i) => {
    const { def, errors } = checkDef(s);
    if (!def) { problems.push(`${(s as ShaderDef)?.name || `shader ${i + 1}`}: ${errors.slice(0, 3).join('; ')}`); return; }
    if (seen.has(def.id)) { problems.push(`${def.name}: its id ${def.id} is in the pack twice`); return; }
    seen.add(def.id); shaders.push(def);
  });
  const thumbs: Record<string, string> = {};
  if (raw.thumbs && typeof raw.thumbs === 'object') for (const [id, v] of Object.entries(raw.thumbs)) if (seen.has(id) && typeof v === 'string' && v.length < MAX_THUMB && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) thumbs[id] = v;
  return {
    pack: { name: String(raw.name || 'Shaders').slice(0, 80), ...(raw.author ? { author: String(raw.author).slice(0, 80) } : {}), shaders, ...(Object.keys(thumbs).length ? { thumbs } : {}) },
    problems,
  };
}

const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && !(Array.isArray(x) && !x.length)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
/** Do two shaders do the same thing (whatever order their fields are in)? */
export const sameShader = (a: ShaderDef, b: ShaderDef) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/**
 * Add shaders to a project's or library's own. One that is there already is left alone; another
 * shader with the same id is replaced (`replace`) or the new one gets a free id.
 */
export function mergeShaders(have: Record<string, ShaderDef>, add: ShaderDef[], replace = false): { shaders: Record<string, ShaderDef>; ids: Record<string, string> } {
  const shaders = { ...have }, ids: Record<string, string> = {};
  for (const d of add) {
    const old = shaders[d.id];
    const id = !old || replace || sameShader(old, d) ? d.id : freeId(d.id.slice(3), shaders);
    if (!old || id !== d.id || replace) shaders[id] = { ...d, id };
    ids[d.id] = id;
  }
  return { shaders, ids };
}
