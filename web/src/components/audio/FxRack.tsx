import { ReactNode, useState } from 'react';
import { ChevronDown, ChevronUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import { AudioFx, Clip } from '../../lib/project';
import {
  EQ_BANDS, EQ_PRESETS, FX_LIST, FxDef, FxParam, addFx, audioOf, defaultFxParams, fxDef, moveFx, removeFx, resetFx, updateFx,
} from '../../lib/audio/fx';
import { useEditor } from '../../lib/editor';
import { Segmented, Slider, Switch } from '../Controls';
import { KeyframeButton, KeyframeStrip, localTime, setValuesNow, useKeyframed, valueAt } from '../inspector/keyframes';
import { Reset } from '../Icons';
import { Popover, anchorOf, Anchor } from '../timeline/Popover';
import { BAND_COLORS, EqCurve, fmtHz } from './EqCurve';

const SHORT = ['Low', 'Low mid', 'Mid', 'High mid', 'Air', 'High'];
import './audio.css';
import { thisComputer } from '../../lib/platform';

const isFreq = (p: FxParam) => p.unit === 'Hz' && p.max >= 1000;
const fmt = (p: FxParam, v: number) => {
  if (isFreq(p)) return v <= 0 && p.min === 0 ? 'Off' : fmtHz(v);
  if (p.unit === '%' || p.unit === 'dB' || p.unit === 'ms' || p.unit === 's' || p.unit === 'st' || p.unit === ':1' || p.unit === 'Hz') {
    const n = Math.abs(v) >= 100 || p.step === undefined || p.step >= 1 ? Math.round(v) : +v.toFixed(p.step < 0.1 ? 2 : 1);
    const sign = (p.unit === 'dB' || p.unit === 'st') && v > 0 ? '+' : '';
    return `${sign}${n}${p.unit === '%' ? '%' : p.unit === ':1' ? ':1' : ' ' + p.unit}`;
  }
  return String(+v.toFixed(2));
};

/** Frequency slider on a log scale (0 = off when the range starts at 0). */
interface Keying { extra?: ReactNode; keyed?: boolean }
function FreqSlider({ p, value, onChange, ...k }: { p: FxParam; value: number; onChange: (v: number) => void } & Keying) {
  const lo = Math.max(20, p.min), hi = p.max;
  const off = p.min === 0;
  const toPos = (v: number) => (off && v <= 0 ? 0 : (off ? 40 : 0) + ((Math.log(Math.max(lo, v)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (off ? 960 : 1000));
  const fromPos = (x: number) => (off && x < 40 ? 0 : Math.round(Math.exp(Math.log(lo) + ((x - (off ? 40 : 0)) / (off ? 960 : 1000)) * (Math.log(hi) - Math.log(lo)))));
  return (
    <Slider label={p.label} value={toPos(value)} min={0} max={1000} step={1} defaultValue={toPos(p.def)}
      onChange={(x) => onChange(fromPos(x))} format={() => fmt(p, value)} display={[() => value, (n) => toPos(n)]} {...k} />
  );
}

export function ParamControl({ p, value, onChange, ...k }: { p: FxParam; value: number; onChange: (v: number) => void } & Keying) {
  if (p.options) return (
    <div className="ax-param-seg"><span>{p.label}</span><Segmented value={value} options={p.options} onChange={onChange} /></div>
  );
  if (p.min === 0 && p.max === 1 && !p.unit) return (
    <label className="switch-row"><span>{p.label}</span><Switch checked={value >= 0.5} onChange={(v) => onChange(v ? 1 : 0)} label={p.label} /></label>
  );
  if (isFreq(p)) return <FreqSlider p={p} value={value} onChange={onChange} {...k} />;
  return <Slider label={p.label} value={value} min={p.min} max={p.max} step={p.step ?? 1} defaultValue={p.def} onChange={onChange} format={(v) => fmt(p, v)} {...k} />;
}

const pathOf = (index: number, key: string) => `audio.fx.${index}.params.${key}`;

/** A param keyframes can move: its slider with the keyframe diamond. */
function KeyedParam({ clip, index, p }: { clip: Clip; index: number; p: FxParam }) {
  const k = useKeyframed(clip, pathOf(index, p.key));
  return <ParamControl p={p} value={k.value} onChange={k.set} keyed={k.keyed} extra={<KeyframeButton k={k} label={p.label.toLowerCase()} />} />;
}

/** An effect's params at the playhead. */
function useParams(clip: Clip, index: number, fx: AudioFx): Record<string, number> {
  const moving = Object.keys(clip.kf ?? {}).filter((path) => path.startsWith(`audio.fx.${index}.params.`));
  const time = useEditor((s) => (moving.length ? s.time : 0));
  const params = { ...defaultFxParams(fx.id), ...fx.params };
  for (const path of moving) params[path.slice(path.lastIndexOf('.') + 1)] = valueAt(clip, path, localTime(clip, time));
  return params;
}

function EqBody({ clip, index, fx }: { clip: Clip; index: number; fx: AudioFx }) {
  const [band, setBand] = useState(4);
  const params = useParams(clip, index, fx);
  const cut = audioOf(clip).fx.find((e) => e.id === 'cut' && e.on)?.params ?? null;
  const set = (patch: Record<string, number>) => setValuesNow(clip.id, Object.fromEntries(Object.entries(patch).map(([k, v]) => [pathOf(index, k), v])), `fx:${clip.id}:${index}`);
  const b = EQ_BANDS.find((x: { n: number }) => x.n === band);
  const def = fxDef('eq')!;
  const preset = EQ_PRESETS.find((pr: { params: Record<string, number> }) => EQ_BANDS.every((bb: { n: number }) => Math.abs((params[`g${bb.n}`] ?? 0) - (pr.params[`g${bb.n}`] ?? 0)) < 0.05));
  return (
    <>
      <EqCurve params={params} onChange={set} selected={band} onSelect={(n) => n && setBand(n)} cut={cut} />
      <div className="chips ax-eq-presets">
        {EQ_PRESETS.map((pr: { id: string; name: string; params: Record<string, number> }) => (
          <button key={pr.id} className={preset?.id === pr.id ? 'on' : ''} onClick={() => set({ ...defaultFxParams('eq'), ...pr.params })}>{pr.name}</button>
        ))}
      </div>
      {b && (
        <div className="ax-band">
          <div className="ax-band-tabs">
            {EQ_BANDS.map((x) => (
              <button key={x.n} className={band === x.n ? 'on' : ''} onClick={() => setBand(x.n)} title={x.label}>
                <i className="ax-band-dot" style={{ background: BAND_COLORS[x.n - 1] }} />{SHORT[x.n - 1]}
              </button>
            ))}
          </div>
          {def.params.filter((p) => p.key.slice(1) === String(band)).map((p) => (
            <KeyedParam key={p.key} clip={clip} index={index} p={p} />
          ))}
        </div>
      )}
    </>
  );
}

function FxCard({ clip, index, fx, count, onDragStart, onDropAt }: {
  clip: Clip; index: number; fx: AudioFx; count: number; onDragStart: (i: number) => void; onDropAt: (i: number) => void;
}) {
  const def = fxDef(fx.id);
  const [open, setOpen] = useState(true);
  const [over, setOver] = useState(false);
  if (!def) return null;
  const params = { ...defaultFxParams(fx.id), ...fx.params };
  const moving = Object.keys(clip.kf ?? {}).filter((path) => path.startsWith(`audio.fx.${index}.params.`) && clip.kf[path].length);
  const isDefault = !moving.length && def.params.every((p) => params[p.key] === p.def);
  const set = (key: string, v: number) => updateFx(clip.id, index, { params: { [key]: v } }, `fx:${clip.id}:${index}:${key}`);
  const visible = def.params.filter((p) => !(fx.id === 'denoise' && p.key === 'floor' && params.auto >= 0.5));
  return (
    <div
      className={'ax-fx' + (fx.on ? '' : ' off') + (over ? ' drop' : '')}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onDropAt(index); }}
    >
      <header className="ax-fx-head">
        <span className="ax-grip" draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; onDragStart(index); }} title="Drag to reorder"><GripVertical size={13} /></span>
        <Switch checked={fx.on} onChange={(on) => updateFx(clip.id, index, { on })} label={fx.on ? `Turn ${def.name} off` : `Turn ${def.name} on`} />
        <button className="ax-fx-title" onClick={() => setOpen(!open)} title={def.hint}>
          <span>{def.name}</span>
          <span className={'chev' + (open ? ' open' : '')}>›</span>
        </button>
        <span className="ax-fx-actions">
          <button className="icon-btn xs" onClick={() => moveFx(clip.id, index, index - 1)} disabled={index === 0} title="Move up (earlier in the chain)"><ChevronUp size={13} /></button>
          <button className="icon-btn xs" onClick={() => moveFx(clip.id, index, index + 1)} disabled={index === count - 1} title="Move down (later in the chain)"><ChevronDown size={13} /></button>
          {!isDefault && <button className="icon-btn xs" onClick={() => resetFx(clip.id, index)} title="Reset this effect"><Reset width={12} height={12} /></button>}
          <button className="icon-btn xs" onClick={() => removeFx(clip.id, index)} title="Remove"><Trash2 size={12} /></button>
        </span>
      </header>
      {open && (
        <div className="ax-fx-body">
          {fx.id === 'eq' ? <EqBody clip={clip} index={index} fx={fx} /> : visible.map((p) => (p.anim ? <KeyedParam key={p.key} clip={clip} index={index} p={p} />
            : <ParamControl key={p.key} p={p} value={params[p.key]} onChange={(v) => set(p.key, v)} />))}
          {moving.length > 0 && <KeyframeStrip clip={clip} paths={moving} title={`${def.name} keyframes`} />}
          {fx.id === 'isolate' && <p className="hint inline">Runs a small neural network on {thisComputer} (downloaded once, about 300 KB).</p>}
        </div>
      )}
    </div>
  );
}

/** The add-effect picker, grouped. */
function AddFx({ anchor, onPick, onClose }: { anchor: Anchor; onPick: (id: string) => void; onClose: () => void }) {
  const groups = [...new Set(FX_LIST.map((f) => f.group))];
  return (
    <Popover anchor={anchor} onClose={onClose} className="ax-add-pop">
      {groups.map((g) => (
        <div key={g} className="ax-add-group">
          <h4>{g}</h4>
          {FX_LIST.filter((f: FxDef) => f.group === g).map((f) => (
            <button key={f.id} className="ax-add-item" onClick={() => { onPick(f.id); onClose(); }}>
              <b>{f.name}</b><span>{f.hint}</span>
            </button>
          ))}
        </div>
      ))}
    </Popover>
  );
}

/** A clip's effect rack: effects run top to bottom; each can be switched off, reordered, reset or removed. */
export function FxRack({ clip }: { clip: Clip }) {
  const a = audioOf(clip);
  const [adding, setAdding] = useState<Anchor | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const rack = a.fx;
  return (
    <div className="ax-rack">
      {a.denoise && !rack.some((e) => e.id === 'denoise') && (
        <p className="hint inline">Classic noise reduction is on. Editing the rack turns it into a Noise reduction effect you can adjust.</p>
      )}
      {rack.length === 0 && <p className="hint inline ax-rack-empty">No effects yet. Add an equalizer, compressor, reverb and more; they stack in order.</p>}
      {rack.map((fx, i) => (
        <FxCard key={i + fx.id} clip={clip} index={i} fx={fx} count={rack.length}
          onDragStart={setDragFrom}
          onDropAt={(to) => { if (dragFrom !== null) moveFx(clip.id, dragFrom, to); setDragFrom(null); }} />
      ))}
      <button className="btn sm ax-add" onClick={(e) => setAdding(adding ? null : anchorOf(e.currentTarget))}><Plus size={13} /> Add effect</button>
      {adding && <AddFx anchor={adding} onPick={(id) => addFx([clip.id], id)} onClose={() => setAdding(null)} />}
    </div>
  );
}
