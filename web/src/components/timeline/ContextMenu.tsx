import { ReactNode, useState } from 'react';
import {
  BetweenHorizontalStart, ClipboardPaste, Copy, CopyPlus, Crop, FlipHorizontal2, Flag, Repeat, RotateCw, Scissors, Snowflake, Trash2,
} from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { duplicateClips, splitAtPlayhead } from '../../lib/actions';
import {
  SPEED_PRESETS, addMarker, canPaste, copyClips, freezeFrame, openCrop, pasteClips, removeClips, rotate90, setSpeed, timedSource,
  toggleMirror, toggleReverse,
} from '../../lib/timeline-actions';
import { Popover } from './Popover';
import { askRender } from '../../lib/prerender';
import { useRendering } from './Rendered';
import { AudioSubmenu, GainPopover } from './AudioMenu';
import { hasSound } from '../../lib/audio/mix';
import { Eye, EyeOff, Gauge, FolderOpen, Group, Layers, Link2Off, Ungroup } from 'lucide-react';
import { groupClips, ungroupClips } from '../../lib/groups';
import { breakCompound, makeCompound, openCompound } from '../../lib/compound';
import { CLIP_COLORS, setClipColor, setClipsEnabled } from '../../lib/track-tools';
import { shortcutLabel } from '../../lib/keymap';
import './editing.css';
import './Timeline.css';
import { keys as keyLabel } from '../../lib/platform';

export interface MenuState { x: number; y: number; t: number; clip: string | null }

function Item({ icon, label, keys, onClick, disabled, danger }: { icon: ReactNode; label: string; keys?: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button className={'tlx-menu-item' + (danger ? ' danger' : '')} onClick={onClick} disabled={disabled}>
      <span className="tlx-menu-icon">{icon}</span>
      <span>{label}</span>
      {keys && <kbd>{keys}</kbd>}
    </button>
  );
}

/** Right-click menu on a clip (or on an empty part of a track). */
export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const sel = clips.filter((c) => selection.includes(c.id));
  const timed = sel.filter(timedSource);
  const visual = sel.filter((c) => c.kind !== 'audio' && c.kind !== 'effect');
  const run = (fn: () => void) => () => { fn(); onClose(); };
  const anchor = { x: menu.x, y: menu.y };
  const [gain, setGain] = useState(false);
  const rendering = useRendering();
  if (gain) return <GainPopover anchor={anchor} clips={sel.filter(hasSound)} onClose={onClose} />;

  if (!menu.clip || !sel.length) {
    return (
      <Popover anchor={anchor} onClose={onClose} className="tlx-menu" placement="point">
        <Item icon={<ClipboardPaste size={14} />} label="Paste here" keys={shortcutLabel('paste')} onClick={run(() => pasteClips(menu.t))} disabled={!canPaste()} />
        <Item icon={<Flag size={14} />} label="Add a marker here" onClick={run(() => addMarker(menu.t))} />
        <Item icon={<Gauge size={14} />} label={rendering ? 'Stop rendering the preview' : 'Render preview of everything'} onClick={run(askRender)} disabled={!clips.length} />
      </Popover>
    );
  }
  const speed = timed.length && !(timed[0].curve && timed[0].curve.length >= 2) ? timed[0].speed : null;
  return (
    <Popover anchor={anchor} onClose={onClose} className="tlx-menu" placement="point">
      <Item icon={<Scissors size={14} />} label="Split at the playhead" keys={shortcutLabel('split')} onClick={run(splitAtPlayhead)} />
      <Item icon={<Copy size={14} />} label="Copy" keys={shortcutLabel('copy')} onClick={run(() => copyClips())} />
      <Item icon={<ClipboardPaste size={14} />} label="Paste at the playhead" keys={shortcutLabel('paste')} onClick={run(() => pasteClips())} disabled={!canPaste()} />
      <Item icon={<CopyPlus size={14} />} label="Duplicate" keys={shortcutLabel('duplicate')} onClick={run(() => duplicateClips())} />
      <hr />
      {sel.length > 1 && !(sel.every((c) => c.group && c.group === sel[0].group)) && <Item icon={<Group size={14} />} label="Group" keys={shortcutLabel('group')} onClick={run(() => groupClips())} />}
      {sel.some((c) => c.group) && <Item icon={<Ungroup size={14} />} label="Ungroup" keys={shortcutLabel('ungroup')} onClick={run(() => ungroupClips())} />}
      {sel.length === 1 && sel[0].kind === 'compound' ? (
        <>
          <Item icon={<FolderOpen size={14} />} label="Open compound clip" keys={shortcutLabel('openCompound')} onClick={run(() => openCompound(sel[0].id))} />
          <Item icon={<Link2Off size={14} />} label="Break apart" onClick={run(() => breakCompound(sel[0].id))} />
        </>
      ) : (
        <Item icon={<Layers size={14} />} label="Make compound clip" keys={shortcutLabel('compound')} onClick={run(() => makeCompound())} />
      )}
      <Item
        icon={sel.every((c) => c.disabled) ? <Eye size={14} /> : <EyeOff size={14} />}
        label={sel.every((c) => c.disabled) ? 'Enable' : 'Disable (skip in preview and export)'}
        keys={shortcutLabel('toggleEnabled')}
        onClick={run(() => setClipsEnabled())}
      />
      {visual.length + sel.filter((c) => c.kind === 'effect').length > 0 && <Item icon={<Gauge size={14} />} label={rendering ? 'Stop rendering the preview' : 'Render preview (plays smoothly)'} onClick={run(askRender)} />}
      <div className="tlx-menu-speed ed-colors">
        <span>Label</span>
        <button className={'ed-swatch none' + (sel.every((c) => !c.color) ? ' on' : '')} title="No label" onClick={run(() => setClipColor(selection, null))} />
        {CLIP_COLORS.map((col) => (
          <button key={col.id} className={'ed-swatch' + (sel.every((c) => c.color === col.id) ? ' on' : '')} style={{ background: col.hex }} title={col.name} onClick={run(() => setClipColor(selection, col.id))} />
        ))}
      </div>
      <hr />
      <AudioSubmenu sel={sel} run={run} onGain={() => setGain(true)} />
      <hr />
      {timed.length > 0 && (
        <div className="tlx-menu-speed">
          <span>Speed</span>
          {SPEED_PRESETS.map((v) => (
            <button key={v} className={'tlx-chip sm num' + (speed !== null && Math.abs(speed - v) < 1e-3 ? ' on' : '')} onClick={run(() => setSpeed(v))}>{v}×</button>
          ))}
        </div>
      )}
      <Item icon={<Repeat size={14} />} label={timed.length && timed.every((c) => c.reverse) ? 'Play forward' : 'Reverse'} onClick={run(() => toggleReverse())} disabled={!timed.length} />
      <Item icon={<Snowflake size={14} />} label="Freeze frame" onClick={run(freezeFrame)} disabled={!sel.some((c) => c.kind === 'video')} />
      <Item icon={<FlipHorizontal2 size={14} />} label="Mirror" onClick={run(() => toggleMirror())} disabled={!visual.length} />
      <Item icon={<RotateCw size={14} />} label="Rotate 90°" onClick={run(() => rotate90())} disabled={!visual.length} />
      <Item icon={<Crop size={14} />} label="Crop…" onClick={run(() => openCrop(visual[0]?.id))} disabled={visual.length !== 1 || visual[0].kind === 'text'} />
      <hr />
      <Item icon={<Trash2 size={14} />} label="Delete" keys={keyLabel('⌫')} onClick={run(() => removeClips())} danger />
      <Item icon={<BetweenHorizontalStart size={14} />} label="Delete and close the gap" keys={shortcutLabel('rippleDelete')} onClick={run(() => removeClips(undefined, true))} danger />
    </Popover>
  );
}
