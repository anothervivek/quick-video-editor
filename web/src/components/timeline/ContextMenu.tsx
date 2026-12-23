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
import { AudioSubmenu, GainPopover } from './AudioMenu';
import { hasSound } from '../../lib/audio/mix';
import './Timeline.css';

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
  if (gain) return <GainPopover anchor={anchor} clips={sel.filter(hasSound)} onClose={onClose} />;

  if (!menu.clip || !sel.length) {
    return (
      <Popover anchor={anchor} onClose={onClose} className="tlx-menu" placement="point">
        <Item icon={<ClipboardPaste size={14} />} label="Paste here" keys="⌘V" onClick={run(() => pasteClips(menu.t))} disabled={!canPaste()} />
        <Item icon={<Flag size={14} />} label="Add a marker here" onClick={run(() => addMarker(menu.t))} />
      </Popover>
    );
  }
  const speed = timed.length && !(timed[0].curve && timed[0].curve.length >= 2) ? timed[0].speed : null;
  return (
    <Popover anchor={anchor} onClose={onClose} className="tlx-menu" placement="point">
      <Item icon={<Scissors size={14} />} label="Split at the playhead" keys="⌘B" onClick={run(splitAtPlayhead)} />
      <Item icon={<Copy size={14} />} label="Copy" keys="⌘C" onClick={run(() => copyClips())} />
      <Item icon={<ClipboardPaste size={14} />} label="Paste at the playhead" keys="⌘V" onClick={run(() => pasteClips())} disabled={!canPaste()} />
      <Item icon={<CopyPlus size={14} />} label="Duplicate" keys="⌘D" onClick={run(() => duplicateClips())} />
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
      <Item icon={<Trash2 size={14} />} label="Delete" keys="⌫" onClick={run(() => removeClips())} danger />
      <Item icon={<BetweenHorizontalStart size={14} />} label="Delete and close the gap" keys="⌘⇧D" onClick={run(() => removeClips(undefined, true))} danger />
    </Popover>
  );
}
