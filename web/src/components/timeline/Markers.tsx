import { Trash2 } from 'lucide-react';
import { editor, useEditor, pushHistory, dropHistory, updateProject } from '../../lib/editor';
import { seek } from '../../lib/actions';
import { Marker } from '../../lib/project';
import { MARKER_COLORS, deleteMarker, updateMarker } from '../../lib/timeline-actions';
import { fmtTime } from '../Controls';
import { Anchor, Popover, anchorOf } from './Popover';
import './Timeline.css';

/** Marker flags on the ruler: click to jump, drag to move, double-click to edit. */
export function MarkerFlags({ markers, pps, onEdit }: { markers: Marker[]; pps: number; onEdit: (id: string, a: Anchor) => void }) {
  const down = (e: React.PointerEvent, m: Marker) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const x0 = e.clientX;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      if (!moved) { moved = true; pushHistory(); }
      const t = Math.max(0, m.t + (ev.clientX - x0) / pps);
      updateProject((p) => ({ ...p, markers: p.markers.map((x) => (x.id === m.id ? { ...x, t } : x)) }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) {
        updateProject((p) => ({ ...p, markers: [...p.markers].sort((a, b) => a.t - b.t) }));
        if (editor.get().project.markers.find((x) => x.id === m.id)?.t === m.t) dropHistory();
      } else {
        seek(m.t);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <>
      {markers.map((m) => (
        <span
          key={m.id}
          className="tlx-marker"
          style={{ left: m.t * pps, ['--mk' as string]: m.color }}
          title={(m.note ? m.note + ' · ' : '') + fmtTime(m.t) + ' · double-click to edit'}
          onPointerDown={(e) => down(e, m)}
          onDoubleClick={(e) => { e.stopPropagation(); onEdit(m.id, anchorOf(e.currentTarget)); }}
        >
          <svg viewBox="0 0 10 14"><path d="M1 1h8v8l-4 4-4-4z" /></svg>
          {m.note && pps * 2 > 40 && <em>{m.note}</em>}
        </span>
      ))}
    </>
  );
}

/** Lines across the tracks under each marker. */
export function MarkerLines({ markers, pps, head }: { markers: Marker[]; pps: number; head: number }) {
  return <>{markers.map((m) => <i key={m.id} className="tlx-marker-line" style={{ left: head + m.t * pps, ['--mk' as string]: m.color }} />)}</>;
}

export function MarkerEditor({ id, anchor, onClose }: { id: string; anchor: Anchor; onClose: () => void }) {
  const m = useEditor((s) => s.project.markers.find((x) => x.id === id));
  if (!m) return null;
  return (
    <Popover anchor={anchor} onClose={onClose} className="tlx-mk-pop">
      <header className="tlx-pop-head">
        <b>Marker</b>
        <span className="dim num">{fmtTime(m.t, editor.get().project.canvas.fps)}</span>
      </header>
      <input
        className="tlx-input"
        autoFocus
        placeholder="Add a note"
        value={m.note}
        onChange={(e) => updateMarker(id, { note: e.target.value })}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') onClose(); }}
      />
      <div className="row space">
        <div className="tlx-swatches">
          {MARKER_COLORS.map((c) => (
            <button key={c} className={'tlx-swatch' + (m.color === c ? ' on' : '')} style={{ background: c }} onClick={() => updateMarker(id, { color: c })} title="Color" />
          ))}
        </div>
        <button className="tlx-btn danger" onClick={() => { deleteMarker(id); onClose(); }} title="Delete the marker"><Trash2 size={13} /> Delete</button>
      </div>
    </Popover>
  );
}
