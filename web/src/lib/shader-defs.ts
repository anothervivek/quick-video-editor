// One lookup for effects and transitions: the built-in ones and the project's
// own shaders ('sh:...'), in the same shape, so sliders, names and defaults work
// for both. Custom ones carry their ShaderDef in `shader`.

import { EffectDef, EffectParam, EFFECTS } from './effects';
import { TransitionDef, TRANSITIONS } from './transitions';
import type { Clip, Project } from './project';
import { ShaderDef, isShaderId, paramKeys } from './shaders';

type HasShaders = Pick<Project, 'shaders'> | null | undefined;
export interface AnyEffect extends EffectDef { shader?: ShaderDef }
export interface AnyTransition extends TransitionDef { shader?: ShaderDef }

/** The numbers of a shader's params as plain sliders (a color is three, a point two). */
export function shaderSliders(def: ShaderDef): EffectParam[] {
  return def.params.flatMap((p) => {
    const keys = paramKeys(p), unit = p.type === 'color' || p.type === 'point' || p.type === 'bool';
    const min = p.type === 'choice' || unit ? p.min ?? 0 : p.min ?? (p.type === 'angle' ? -180 : 0);
    const max = p.type === 'choice' ? Math.max(1, (p.options?.length ?? 2) - 1) : p.type === 'bool' ? 1 : p.max ?? (p.type === 'angle' ? 180 : 1);
    const whole = p.type === 'int' || p.type === 'bool' || p.type === 'choice';
    return keys.map((key, i) => ({
      key, label: keys.length > 1 ? `${p.label} ${key.slice(-1).toUpperCase()}` : p.label, min, max,
      step: whole ? 1 : p.step ?? (max - min <= 10 ? 0.01 : 1), unit: p.unit ?? (p.type === 'angle' ? '°' : undefined),
      def: Array.isArray(p.def) ? p.def[i] ?? 0 : p.def,
    }));
  });
}

const cache = new WeakMap<ShaderDef, AnyEffect & AnyTransition>();
function shaped(def: ShaderDef): AnyEffect & AnyTransition {
  let hit = cache.get(def);
  if (!hit) {
    hit = { id: def.id, name: def.name, category: (def.category || 'Custom') as never, params: shaderSliders(def), glsl: def.glsl, swatch: ['#14506b', '#6be0c9'], shader: def } as AnyEffect & AnyTransition;
    cache.set(def, hit);
  }
  return hit;
}

export function shaderDef(p: HasShaders, id: string | undefined, kind?: ShaderDef['kind']): ShaderDef | undefined {
  const d = id ? p?.shaders?.[id] : undefined;
  return d && (!kind || d.kind === kind) ? d : undefined;
}

export function effectDef(p: HasShaders, id: string | undefined): AnyEffect | undefined {
  if (!id) return undefined;
  if (!isShaderId(id)) return EFFECTS.find((e) => e.id === id);
  const d = shaderDef(p, id, 'effect');
  return d && shaped(d);
}

export function transitionDef(p: HasShaders, id: string | undefined): AnyTransition | undefined {
  if (!id) return undefined;
  if (!isShaderId(id)) return TRANSITIONS.find((t) => t.id === id);
  const d = shaderDef(p, id, 'transition');
  return d && shaped(d);
}

/** What draws a clip of kind 'shader'. */
export function generatorDef(p: HasShaders, id: string | undefined): AnyEffect | undefined {
  const d = shaderDef(p, id, 'generator');
  return d && shaped(d);
}

const ofKind = (p: HasShaders, kind: ShaderDef['kind']) => Object.values(p?.shaders ?? {}).filter((d) => d.kind === kind).map(shaped);
export const customEffects = (p: HasShaders): AnyEffect[] => ofKind(p, 'effect');
export const customTransitions = (p: HasShaders): AnyTransition[] => ofKind(p, 'transition');
export const customGenerators = (p: HasShaders): AnyEffect[] => ofKind(p, 'generator');

export const defaultsOf = (def: { params?: EffectParam[] }): Record<string, number> => Object.fromEntries((def.params ?? []).map((q) => [q.key, q.def]));

/** Name of a generator clip's shader. */
export const generatorName = (p: HasShaders, c: Pick<Clip, 'effect'>) => generatorDef(p, c.effect?.id)?.name ?? 'Shader';

/** Names of a clip's effects, in order. */
export const effectNames = (p: HasShaders, c: Pick<Clip, 'effects'>) => c.effects.map((e) => effectDef(p, e.id)?.name ?? e.id);
