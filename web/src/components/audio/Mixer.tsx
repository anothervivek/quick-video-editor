import { useLayoutEffect, useRef, useState } from 'react';
import { Film, Music, X } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { Track } from '../../lib/project';
import { setMaster, setSoftClip, setTrack, trackHasSound } from '../../lib/audio/fx';
import { soloActive } from '../../lib/audio/mix';
import { toggleMixer } from '../../lib/audio/actions';
import { Slider } from '../Controls';
import { Meter } from './Meter';
import './audio.css';
import { keys } from '../../lib/platform';

export const FADER_MIN = -60; // dB; the bottom of the fader is silence

const fmtDb = (db: number) => (db <= FADER_MIN + 0.05 ? '−∞' : `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)}`);
// Fader travel: 0 dB at 75%, +12 at the top, -48 at 4%, then silence.
const toPos = (db: number) => (db <= FADER_MIN ? 0 : db >= 0 ? 0.75 + (db / 12) * 0.25 : Math.max(0.02, 0.75 * Math.pow((db + 60) / 60, 2)));
const fromPos = (p: number) => (p <= 0.01 ? FADER_MIN : p >= 0.75 ? ((p - 0.75) / 0.25) * 12 : -60 + 60 * Math.sqrt(p / 0.75));

/** Vertical fader in dB: drag, double-click for 0 dB, click the number to type. */
export function Fader({ value, onChange, height, label }: { value: number; onChange: (db: number) => void; height: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const pos = toPos(value);
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    const y0 = e.clientY, p0 = pos;
    const fine = e.altKey || e.shiftKey;
    const set = (ev: PointerEvent) => {
      const p = Math.min(1, Math.max(0, p0 - ((ev.clientY - y0) / r.height) * (fine ? 0.2 : 1)));
      onChange(Math.round(fromPos(p) * 10) / 10);
    };
    // A press on the track (not the knob) jumps there first.
    if (!(e.target as HTMLElement).classList.contains('ax-knob')) {
      const p = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
      onChange(Math.round(fromPos(p) * 10) / 10);
      const pj = p;
      const move = (ev: PointerEvent) => onChange(Math.round(fromPos(Math.min(1, Math.max(0, pj - (ev.clientY - y0) / r.height))) * 10) / 10);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }
    const up = () => { window.removeEventListener('pointermove', set); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', set);
    window.addEventListener('pointerup', up);
  };
  const commit = () => {
    const n = parseFloat(String(typing).replace(',', '.').replace('−', '-'));
    if (Number.isFinite(n)) onChange(Math.max(FADER_MIN, Math.min(12, n)));
    setTyping(null);
  };
  return (
    <div className="ax-fader-wrap">
      <div
        ref={ref}
        className="ax-fader"
        style={{ height }}
        onPointerDown={drag}
        onDoubleClick={() => onChange(0)}
        role="slider"
        aria-label={label}
        aria-valuemin={FADER_MIN}
        aria-valuemax={12}
        aria-valuenow={value}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); onChange(Math.min(12, Math.round((value + 0.5) * 10) / 10)); }
          if (e.key === 'ArrowDown') { e.preventDefault(); onChange(Math.max(FADER_MIN, Math.round((value - 0.5) * 10) / 10)); }
        }}
        title={keys('Drag to set the level · double-click for 0 dB · ⌥ for fine steps')}
      >
        <i className="ax-fader-zero" style={{ bottom: `${75}%` }} />
        <i className="ax-fader-fill" style={{ height: `${pos * 100}%` }} />
        <span className="ax-knob" style={{ bottom: `calc(${pos * 100}% - 6px)` }} />
      </div>
      {typing === null ? (
        <button className="ax-db num" onClick={() => setTyping(value <= FADER_MIN ? '-60' : String(value))} title="Click to type a level in dB">{fmtDb(value)}</button>
      ) : (
        <input
          className="ax-db-input num"
          autoFocus
          value={typing}
          onChange={(e) => setTyping(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setTyping(null); }}
        />
      )}
    </div>
  );
}

/** Small horizontal pan control: -100 (left) .. 100 (right). */
export function PanKnob({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const label = value === 0 ? 'C' : value < 0 ? `L${Math.round(-value)}` : `R${Math.round(value)}`;
  return (
    <label className="ax-pan" title="Pan · double-click to center" onDoubleClick={() => onChange(0)}>
      <input type="range" min={-100} max={100} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label="Pan"
        style={{ ['--from' as string]: `${Math.min(50, 50 + value / 2)}%`, ['--to' as string]: `${Math.max(50, 50 + value / 2)}%` }} />
      <span className="num">{label}</span>
    </label>
  );
}

function Strip({ track, height, soloing }: { track: Track; height: number; soloing: boolean }) {
  const Icon = track.type === 'audio' ? Music : Film;
  const silent = track.muted || (soloing && !track.solo);
  return (
    <div className={'ax-strip' + (silent ? ' silent' : '')}>
      <div className="ax-strip-name" title={track.name}><Icon size={11} />{track.name}</div>
      <div className="ax-ms">
        <button className={'ax-m' + (track.muted ? ' on' : '')} onClick={() => setTrack(track.id, { muted: !track.muted })} title={track.muted ? 'Unmute track' : 'Mute track'}>M</button>
        <button className={'ax-s' + (track.solo ? ' on' : '')} onClick={() => setTrack(track.id, { solo: !track.solo })} title={track.solo ? 'Stop soloing' : 'Solo: hear only soloed tracks (preview and export)'}>S</button>
      </div>
      <div className="ax-strip-body">
        <Meter id={track.id} height={height} />
        <Fader value={track.volume ?? 0} onChange={(volume) => setTrack(track.id, { volume }, `track-vol:${track.id}`)} height={height} label={`${track.name} level`} />
      </div>
      <PanKnob value={track.pan ?? 0} onChange={(pan) => setTrack(track.id, { pan }, `track-pan:${track.id}`)} />
    </div>
  );
}

/** Track faders, pan, mute / solo and meters, plus the master. Docked beside the timeline tracks. */
export function MixerPanel() {
  const tracks = useEditor((s) => s.project.tracks);
  const clips = useEditor((s) => s.project.clips);
  const masterDb = useEditor((s) => s.project.masterVolume ?? 0);
  const project = useEditor((s) => s.project);
  const soft = project.softClip;
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(120);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setH(Math.max(50, el.clientHeight - 150)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  void clips;
  const strips = tracks.filter((t) => trackHasSound(project, t));
  const soloing = soloActive(project);
  return (
    <aside className="ax-mixer" ref={ref} aria-label="Mixer">
      <header className="ax-mixer-head">
        <b>Mixer</b>
        {soloing && <span className="ax-solo-note">Solo on</span>}
        <button className="icon-btn xs" onClick={toggleMixer} title="Close the mixer"><X size={13} /></button>
      </header>
      <div className="ax-strips">
        {strips.length === 0 && <p className="hint inline ax-empty">Tracks with sound show up here.</p>}
        {strips.map((t) => <Strip key={t.id} track={t} height={h} soloing={soloing} />)}
        <div className="ax-strip master">
          <div className="ax-strip-name">Master</div>
          <div className="ax-ms" />
          <div className="ax-strip-body">
            <Meter id="master" height={h} />
            <Fader value={masterDb} onChange={(db) => setMaster(db)} height={h} label="Master level" />
          </div>
          <button className={'ax-soft' + (soft?.on ? ' on' : '')} aria-pressed={!!soft?.on} onClick={() => setSoftClip({ on: !soft?.on })}
            title="Soft clip: rounds off the peaks of the whole mix instead of cutting them hard">Soft</button>
        </div>
        {soft?.on && (
          <div className="ax-soft-set">
            <Slider label="Drive" value={soft.drive} min={0} max={24} step={0.5} defaultValue={0} onChange={(drive) => setSoftClip({ drive })} format={(v) => `+${v.toFixed(1)} dB`} />
            <Slider label="Ceiling" value={soft.ceiling} min={-24} max={0} step={0.1} defaultValue={-1} onChange={(ceiling) => setSoftClip({ ceiling })} format={(v) => `${v.toFixed(1)} dB`} />
          </div>
        )}
      </div>
    </aside>
  );
}
