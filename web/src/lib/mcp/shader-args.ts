// Custom shaders as tool arguments: find one (in the project, else in the
// person's own library, which copies it in) and read its params and inputs.

import { editor, setProject } from '../editor';
import { EffectRef } from '../project';
import { ShaderDef } from '../shaders';
import { filmLooks, isLook, loadLooks, loadMyShaders, myShaders } from '../fx/library';
import { putShader } from '../fx/ops';
import { readInputs, readParams } from '../fx/values';
import { Args, fail } from './registry';

export function projectShader(id: string): ShaderDef {
  const s = editor.get().project.shaders ?? {};
  if (!s[id]) fail(`No shader "${id}" in this project (list_shaders)`);
  return s[id];
}

/** The shader, copied into the project when it is only in the library. */
export async function useShader(id: string, kind?: ShaderDef['kind']): Promise<ShaderDef> {
  let def = editor.get().project.shaders?.[id];
  if (!def) {
    await (isLook(id) ? loadLooks() : loadMyShaders());
    def = filmLooks.get().map[id] ?? myShaders.get().map[id];
    if (!def) return fail(`No shader "${id}" (list_shaders shows them, create_shader makes one)`);
  }
  if (kind && def.kind !== kind) fail(`${id} is ${def.kind === 'effect' ? 'an effect: use apply_effect' : def.kind === 'transition' ? 'a transition: use apply_transition' : 'a generator: use add_generator'}`);
  if (editor.get().project.shaders?.[id] !== def) { const d = def; setProject((p) => putShader(p, d)); }
  return def;
}

/** What a clip stores for this shader: `base` (what it has now, or the defaults), then the given values. */
export function shaderValues(def: ShaderDef, a: { params?: Args; inputs?: Args; render_scale?: number }, base: Omit<EffectRef, 'id'>): Omit<EffectRef, 'id'> {
  const s = editor.get();
  const v = readParams(def, a.params), i = readInputs(s.project, s.media, def, a.inputs);
  const errors = [...v.errors, ...i.errors];
  if (errors.length) fail(errors.join('; '));
  const inputs = { ...base.inputs, ...i.inputs };
  for (const k of i.off) delete inputs[k];
  const res = a.render_scale ?? base.res;
  return { ...(res && res < 1 ? { res } : {}), params: { ...base.params, ...v.values }, ...(Object.keys(inputs).length ? { inputs } : {}) };
}
