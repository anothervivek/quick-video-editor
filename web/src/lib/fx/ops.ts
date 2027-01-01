// Custom shaders in a project: who uses one, adding, changing and removing
// them. Pure functions on the project; callers wrap them in one undo step.

import { Clip, EffectRef, Keyframe, Project } from '../project';
import { ShaderDef, shaderDefaults } from '../shaders';

const uses = (c: Clip, id: string) => c.effect?.id === id || c.transition?.id === id || c.effects.some((e) => e.id === id);

/** Ids of the clips that use a shader, the ones inside compounds and offline ones included. */
export function usersOf(p: Project, id: string): string[] {
  return [...p.clips, ...Object.values(p.compounds ?? {}).flatMap((s) => s.clips), ...(p.offline ?? [])].filter((c) => uses(c, id)).map((c) => c.id);
}

export const putShader = (p: Project, def: ShaderDef): Project => ({ ...p, shaders: { ...p.shaders, [def.id]: def } });

/** Keyframes of a clip after its effects were removed or put in another order: `order` lists the old index of each effect kept. */
export function moveEffectKeys(kf: Record<string, Keyframe[]>, order: number[]): Record<string, Keyframe[]> {
  const out: Record<string, Keyframe[]> = {};
  for (const [path, keys] of Object.entries(kf)) {
    const m = /^effects\.(\d+)\.(.+)$/.exec(path);
    if (!m) { out[path] = keys; continue; }
    const at = order.indexOf(Number(m[1]));
    if (at >= 0) out[`effects.${at}.${m[2]}`] = keys;
  }
  return out;
}

/** Take a shader out of the project with everything that uses it: its effects, transitions, layers and generated clips. */
export function dropShader(p: Project, id: string): Project {
  const clean = (list: Clip[]) => list.filter((c) => c.effect?.id !== id).map((c) => {
    if (!uses(c, id)) return c;
    const order = c.effects.map((_, i) => i).filter((i) => c.effects[i].id !== id);
    const kf = moveEffectKeys(c.kf, order);
    const gone = c.transition?.id === id;
    if (gone) for (const k of Object.keys(kf)) if (k.startsWith('transition.')) delete kf[k];
    return { ...c, effects: order.map((i) => c.effects[i]), kf, transition: gone ? null : c.transition };
  });
  const { [id]: _, ...shaders } = p.shaders ?? {};
  return {
    ...p, shaders, clips: clean(p.clips), ...(p.offline ? { offline: clean(p.offline) } : {}),
    ...(p.compounds ? { compounds: Object.fromEntries(Object.entries(p.compounds).map(([k, s]) => [k, { ...s, clips: clean(s.clips) }])) } : {}),
  };
}

/** A shader as a clip stores it: every param at its default, then the given values. */
export const shaderRef = (def: ShaderDef, params?: Record<string, number>, inputs?: EffectRef['inputs']): EffectRef =>
  ({ id: def.id, params: { ...shaderDefaults(def), ...params }, ...(inputs && Object.keys(inputs).length ? { inputs } : {}) });
