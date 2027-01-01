// What the tools take for a 3D clip's look, checked.

import { DEFAULT_MODEL, type Clip, type ModelLook } from '../project';
import { MOST_SEEDS, readPieces } from '../model/chunks';
import { arr, color, fail, int, must, num, obj, str } from './registry';

const place = obj({ x: num(''), y: num(''), z: num('') });
const LOOK = obj({
  yaw: num(''), pitch: num(''), roll: num(''), dist: num('', { min: 0.1, max: 100 }), fov: num('', { min: 1, max: 160 }), material: str('', ['original', 'chrome', 'xray', 'clay', 'wire']),
  break: num('', { min: 0, max: 4 }), spin: num('', { min: -20, max: 20 }), seed: int('', { min: 0, max: 9999 }), light: num('', { min: 0, max: 1000 }), env: obj({ clip: str(''), media: str(''), time: num('') }),
  shiftX: num('', { min: -3, max: 3 }), shiftY: num('', { min: -3, max: 3 }), studio: str('', ['soft', 'dark']), envTurn: num(''), clayColor: color(''), key: num('', { min: 0, max: 20 }), keyColor: color(''), keyAt: place,
  bend: num(''), bendAt: place, bendAxis: place,
  part: obj({ names: arr(str(''), '', { max: 50 }), boxes: arr(obj({ x0: num(''), x1: num(''), y0: num(''), y1: num(''), z0: num(''), z1: num(''), tilt: num('') }), '', { max: 20 }) }),
  cracks: num('', { min: 0, max: 2 }), crackWidth: num('', { min: 0, max: 20 }), crackColor: color(''), inner: num('', { min: 0, max: 20 }), innerColor: color(''), innerAt: place,
  pieces: obj({ seeds: arr(arr(num(''), ''), '', { max: MOST_SEEDS }) }, [], '', true),
});

/** For the descriptions. */
export const MODEL_FIELDS = `yaw, pitch, roll (degrees), dist (camera distance in model radii, ${DEFAULT_MODEL.dist}), fov (degrees), shiftX, shiftY (parts of the canvas, + right and down: like x and y, but nothing is cut at the clip\'s edge), material (original|chrome|xray|clay|wire), light (0..1000 %, over 100 for light above white in hdr), `
  + 'env ({clip} or {media, time}: what chrome reflects), studio (soft | dark = hard contrast), envTurn (degrees the reflections turn), clayColor, key (0..: a colored light on clay/original) with keyColor and keyAt {x,y,z}; '
  + 'break (0 whole .. 1 flown apart .. 4), spin, seed (another way to break), pieces ({seeds: [[x,y,z]], pieces?: [{seed, part?, center?, rand?, dir?}]} in the file\'s coordinates, instead of seed); '
  + 'cracks (0..1, glowing borders of the pieces) with crackWidth (1) and crackColor, inner (light inside, 0..) with innerColor and innerAt; '
  + 'bend (degrees) turns part ({names: objects of the file} and/or {boxes: [{x0,x1,y0,y1,z0,z1,tilt}]}, sides may be left out) around bendAt {x,y,z} on bendAxis {x,y,z}. '
  + 'Places are in model radii from its middle: x right, y up, z to the viewer. {} takes env, part or pieces away. Every number but those in part and pieces can be keyframed (model.bend, model.cracks, model.innerAt.x)';

/** A look with the changes on top. */
export function modelLook(now: Clip['model'], change: Record<string, unknown>, at: string): ModelLook {
  must(change, LOOK, at);
  const n = { ...DEFAULT_MODEL, ...now, ...change } as ModelLook & Record<string, unknown>;
  for (const k of ['env', 'part', 'pieces']) if (change[k] && !Object.keys(change[k] as object).length) delete n[k];
  for (const k of ['keyAt', 'bendAt', 'bendAxis', 'innerAt'] as const) if (change[k]) n[k] = { ...(now?.[k] ?? { x: 0, y: 0, z: 0 }), ...(change[k] as object) } as ModelLook['bendAt'];
  if (change.pieces && n.pieces) try { n.pieces = readPieces(change.pieces); } catch (e) { fail(`${at}.pieces: ${(e as Error).message}`); }
  return n;
}
