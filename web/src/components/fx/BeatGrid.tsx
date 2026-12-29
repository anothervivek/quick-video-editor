// The song's tempo on the timeline: beat and bar lines in the ruler, and the
// button beside it that sets tempo, first beat and snapping.

import { useState } from 'react';
import { Music2 } from 'lucide-react';
import { editor, toast, useEditor } from '../../lib/editor';
import { useStore } from '../../lib/store';
import { BAR, Beat, MAX_BPM, MIN_BPM, beatStep, beatsIn } from '../../lib/fx/beats';
import { beatFromSong, beatView, setBeatGrid, setBeatSnap } from '../../lib/fx/beat-view';
import { Switch } from '../Controls';
import { Anchor, Popover, anchorOf } from '../timeline/Popover';
import './fx.css';

/** Lines for the part of the ruler in view: every beat when there is room, else bars. */
export function BeatLines({ beat, pps, from, to }: { beat: Beat; pps: number; from: number; to: number }) {
  const step = beatStep(beat, pps, 7), named = beatStep(beat, pps, 46);
  return (
    <div className="bt-lines" aria-hidden>
      {beatsIn(beat, from / pps, to / pps, step).map(({ n, t }) => (
        <i key={n} className={n % BAR === 0 ? 'major' : ''} style={{ left: t * pps }}>
          {n >= 0 && n % BAR === 0 && n % named === 0 && <b>{n / BAR + 1}</b>}
        </i>
      ))}
    </div>
  );
}

export function BeatButton() {
  const beat = useEditor((s) => s.project.canvas.beat);
  const [at, setAt] = useState<Anchor | null>(null);
  return (
    <>
      <button
        className={'bt-btn' + (beat ? ' on' : '')} aria-expanded={!!at} aria-label="Beat grid"
        title={beat ? `${beat.bpm} beats per minute. Click to change the beat grid.` : 'Show the song\'s beats and bars in the ruler'}
        onClick={(e) => setAt(at ? null : anchorOf(e.currentTarget))}
      >
        <Music2 size={11} />{beat ? +beat.bpm.toFixed(1) : 'Beat'}
      </button>
      {at && <BeatPopover anchor={at} onClose={() => setAt(null)} />}
    </>
  );
}

function BeatPopover({ anchor, onClose }: { anchor: Anchor; onClose: () => void }) {
  const beat = useEditor((s) => s.project.canvas.beat);
  const snap = useStore(beatView, (s) => s.snap);
  const [busy, setBusy] = useState(false);
  const now = beat ?? { bpm: 120, offset: 0 };
  const fromSong = async () => {
    setBusy(true);
    try { setBeatGrid(await beatFromSong(editor.get().project, editor.get().selection)); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Popover anchor={anchor} onClose={onClose} className="bt-pop">
      <header className="tlx-pop-head"><b>Beat grid</b><Switch label="Beat grid" checked={!!beat} onChange={(v) => setBeatGrid(v ? now : null)} /></header>
      <button className="btn sm" disabled={busy} onClick={fromSong}><Music2 size={13} /> {busy ? 'Listening...' : 'Find it from the song'}</button>
      <NumberField label="Tempo" unit="bpm" value={now.bpm} min={MIN_BPM} max={MAX_BPM} onSet={(bpm) => setBeatGrid({ ...now, bpm })} />
      <NumberField label="First beat" unit="s" value={now.offset} min={0} max={86400} onSet={(offset) => setBeatGrid({ ...now, offset })}>
        <button className="btn ghost sm" onClick={() => setBeatGrid({ ...now, offset: Math.round(editor.get().time * 1000) / 1000 })}>At playhead</button>
      </NumberField>
      <div className="row space tlx-field"><span>Snap to beats</span><Switch label="Snap to beats" checked={snap} onChange={setBeatSnap} /></div>
      <p className="tlx-note">Clips, trims and keyframes catch the beats while snapping is on.</p>
    </Popover>
  );
}

function NumberField({ label, unit, value, min, max, onSet, children }: { label: string; unit: string; value: number; min: number; max: number; onSet: (v: number) => void; children?: React.ReactNode }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const v = text === null ? NaN : parseFloat(text.replace(',', '.'));
    if (Number.isFinite(v)) onSet(Math.min(max, Math.max(min, v)));
    setText(null);
  };
  return (
    <label className="tlx-field">
      <span>{label}</span>
      <input
        className="tlx-input num" aria-label={label} value={text ?? String(+value.toFixed(3))}
        onFocus={(e) => { setText(e.target.value); e.target.select(); }} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setText(null); }}
      />
      <span className="dim">{unit}</span>
      {children}
    </label>
  );
}
