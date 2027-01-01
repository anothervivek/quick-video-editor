// Custom shaders as cards in the Effects and Transitions libraries: the ones of
// this project, then the ones kept in "My shaders".

import { useEffect } from 'react';
import { FlaskConical, Pencil } from 'lucide-react';
import { toast, useEditor } from '../../lib/editor';
import { useStore } from '../../lib/store';
import type { ShaderDef } from '../../lib/shaders';
import { openLab, placeShader } from '../../lib/fx/lab';
import { drawShaderCard, stillOf } from '../../lib/fx/lab-preview';
import { filmLooks, isLook, loadLooks, loadMyShaders, myShaders } from '../../lib/fx/library';
import { dnd } from '../Timeline';
import { PreviewCard } from '../library/PreviewCard';
import './fx.css';

export function useMine(kinds: ShaderDef['kind'][]): ShaderDef[] {
  const here = useEditor((s) => s.project.shaders), mine = useStore(myShaders, (s) => s.map);
  useEffect(() => { loadMyShaders().catch(() => {}); }, []);
  return [...Object.values(here ?? {}), ...Object.values(mine).filter((d) => !here?.[d.id])].filter((d) => kinds.includes(d.kind) && !isLook(d.id));
}
/** The built-in film looks; one that this project changed shows its own version. */
export function useLooks(kinds: ShaderDef['kind'][]): ShaderDef[] {
  const here = useEditor((s) => s.project.shaders), looks = useStore(filmLooks, (s) => s.map);
  useEffect(() => { loadLooks().catch(() => {}); }, []);
  return Object.values(looks).map((d) => here?.[d.id] ?? d).filter((d) => kinds.includes(d.kind));
}

/** A changed shader is a new object: its card draws itself again. */
const versions = new WeakMap<ShaderDef, number>();
let count = 0;
const version = (d: ShaderDef) => { let v = versions.get(d); if (!v) versions.set(d, (v = ++count)); return v; };

export const LabButton = () => (
  <button className="icon-btn" onClick={() => openLab()} title="Shader Lab: make your own effects, transitions and scenes" aria-label="Shader Lab"><FlaskConical size={16} strokeWidth={1.7} /></button>
);

export function MineCards({ list, on, onUse }: { list: ShaderDef[]; on?: string | null; onUse?: (d: ShaderDef, e: React.MouseEvent) => void }) {
  const here = useEditor((s) => s.project.shaders);
  return (
    <div className="lib-grid">
      {list.map((d) => (
        <PreviewCard
          key={d.id + version(d)} name={d.name} on={on === d.id}
          title={d.kind === 'transition' ? `Put ${d.name} on the cut` : `Add ${d.name} at the playhead`}
          still={(out) => drawShaderCard(d, stillOf(d), out)} frame={(t, out) => drawShaderCard(d, t, out)}
          onClick={(e) => (onUse ? onUse(d, e) : placeShader(d).catch((err) => toast((err as Error).message)))}
          onDragStart={(e) => { dnd.item = { type: 'shader', def: d }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', d.name); }}
          action={isLook(d.id) && !here?.[d.id] ? undefined : <span className="mine-edit" role="button" title={`Edit ${d.name} in the Shader Lab`} onClick={(e) => { e.stopPropagation(); openLab(d.id, here?.[d.id] ? 'project' : 'mine'); }}><Pencil size={12} /></span>}
        />
      ))}
    </div>
  );
}
