// The Lab's right side: a control for every param of a shader (the kind that
// fits it), each with its settings behind the gear.

import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Settings2, Trash2 } from 'lucide-react';
import { ShaderDef, ShaderParam, paramKeys } from '../../lib/shaders';
import { Slider, Switch } from '../Controls';

type Values = Record<string, number>;
const TYPES: { value: ShaderParam['type']; label: string }[] = [
  { value: 'float', label: 'Number' }, { value: 'int', label: 'Whole number' }, { value: 'bool', label: 'On / off' }, { value: 'choice', label: 'Choice' },
  { value: 'color', label: 'Color' }, { value: 'point', label: 'Point' }, { value: 'angle', label: 'Angle' },
];
const FRESH: Record<ShaderParam['type'], Partial<ShaderParam>> = {
  float: { min: 0, max: 1, step: 0.01, def: 0.5 }, int: { min: 0, max: 10, step: 1, def: 3 }, bool: { def: 0 }, choice: { options: ['One', 'Two'], def: 0 },
  color: { def: [1, 1, 1] }, point: { def: [0.5, 0.5] }, angle: { min: -180, max: 180, step: 1, def: 0 },
};

const hex = (v: number[]) => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
const defs = (p: ShaderParam) => (Array.isArray(p.def) ? p.def : [p.def]);

function Control({ p, values, onChange }: { p: ShaderParam; values: Values; onChange: (v: Values) => void }) {
  const keys = paramKeys(p), v = keys.map((k, i) => values[k] ?? defs(p)[i] ?? 0);
  if (p.type === 'bool') return <div className="lab-line"><span>{p.label}</span><Switch label={p.label} checked={v[0] > 0.5} onChange={(on) => onChange({ [keys[0]]: on ? 1 : 0 })} /></div>;
  if (p.type === 'choice') {
    return (
      <label className="lab-line"><span>{p.label}</span>
        <select className="select" value={v[0]} onChange={(e) => onChange({ [keys[0]]: Number(e.target.value) })}>{(p.options ?? []).map((o, i) => <option key={i} value={i}>{o}</option>)}</select>
      </label>
    );
  }
  if (p.type === 'color') {
    return (
      <label className="lab-line"><span>{p.label}</span>
        <span className="lab-color" style={{ background: hex(v) }}><input type="color" aria-label={p.label} value={hex(v)} onChange={(e) => onChange(Object.fromEntries(keys.map((k, i) => [k, parseInt(e.target.value.slice(1 + i * 2, 3 + i * 2), 16) / 255])))} /></span>
      </label>
    );
  }
  const min = p.min ?? (p.type === 'angle' ? -180 : 0), max = p.max ?? (p.type === 'angle' ? 180 : p.type === 'int' ? 10 : 1);
  const step = p.type === 'int' ? 1 : p.step ?? (p.type === 'angle' ? 1 : max - min <= 10 ? 0.01 : 0.1);
  const digits = step < 0.01 ? 3 : step < 1 ? 2 : 0;
  return <>{keys.map((k, i) => (
    <Slider
      key={k} label={p.type === 'point' ? `${p.label} ${'XY'[i]}` : p.label} value={v[i]} min={min} max={max} step={step} defaultValue={defs(p)[i] ?? 0}
      onChange={(x) => onChange({ [k]: x })} format={(x) => x.toFixed(digits) + (p.unit ?? (p.type === 'angle' ? '°' : ''))}
    />
  ))}</>;
}

/** Text that only counts once it is finished (Enter, or leaving the field). */
export function Field({ label, value, onSet, num, wide, disabled }: { label: string; value: string; onSet: (v: string) => void; num?: boolean; wide?: boolean; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className={'lab-field' + (wide ? ' wide' : '')}><span>{label}</span>
      <input
        className={'text-input' + (num ? ' num' : '')} value={text ?? value} disabled={disabled} spellCheck={false} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (text !== null && text !== value) onSet(text); setText(null); }}
        onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
    </label>
  );
}

const number = (s: string) => { const v = parseFloat(s.replace(',', '.')); return Number.isFinite(v) ? v : undefined; };
const show = (v: number | undefined) => (v === undefined ? '' : String(+v.toFixed(4)));

function Settings({ p, taken, onChange }: { p: ShaderParam; taken: string[]; onChange: (p: ShaderParam) => void }) {
  const set = (x: Partial<ShaderParam>) => onChange({ ...p, ...x });
  const ranged = p.type === 'float' || p.type === 'int' || p.type === 'angle' || p.type === 'point';
  const setKey = (s: string) => {
    const key = s.trim().replace(/\W+/g, '_').replace(/^[^a-z]+/i, '');
    if (key && !taken.includes(key)) set({ key: key[0].toLowerCase() + key.slice(1) });
  };
  return (
    <div className="lab-settings">
      <Field label="Name" value={p.label} onSet={(label) => label.trim() && set({ label: label.trim() })} />
      <Field label="In code: u_" value={p.key} onSet={setKey} />
      <label className="lab-field"><span>Type</span>
        <select className="select" value={p.type} onChange={(e) => { const type = e.target.value as ShaderParam['type']; onChange({ key: p.key, label: p.label, type, ...FRESH[type] } as ShaderParam); }}>
          {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      {ranged && <>
        <Field label="Unit" value={p.unit ?? ''} onSet={(unit) => set({ unit: unit.trim() || undefined })} />
        <Field label="Lowest" num value={show(p.min)} onSet={(s) => set({ min: number(s) })} />
        <Field label="Highest" num value={show(p.max)} onSet={(s) => set({ max: number(s) })} />
      </>}
      {p.type === 'choice' && <Field wide label="Choices, with commas" value={(p.options ?? []).join(', ')} onSet={(s) => { const options = s.split(',').map((x) => x.trim()).filter(Boolean); if (options.length) set({ options, def: Math.min(Number(p.def) || 0, options.length - 1) }); }} />}
    </div>
  );
}

export function ParamControls({ def, values, onValues, onDef, readOnly }: { def: ShaderDef; values: Values; onValues: (v: Values) => void; onDef: (d: ShaderDef) => void; readOnly?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const put = (params: ShaderParam[]) => onDef({ ...def, params });
  const add = () => {
    let n = def.params.length + 1;
    while (def.params.some((p) => p.key === 'value' + n)) n++;
    put([...def.params, { key: 'value' + n, label: 'Value ' + n, type: 'float', ...FRESH.float } as ShaderParam]);
    setOpen(def.params.length);
  };
  const move = (i: number, d: number) => { const list = [...def.params], [x] = list.splice(i, 1); list.splice(i + d, 0, x); put(list); setOpen(i + d); };
  return (
    <div className="lab-params">
      {!def.params.length && <p className="hint inline">No controls yet. Add one and read it in the code as u_name.</p>}
      {def.params.map((p, i) => (
        <div key={i} className={'lab-param' + (open === i ? ' open' : '')}>
          <div className="lab-param-row">
            <div className="lab-param-ctl"><Control p={p} values={values} onChange={onValues} /></div>
            {!readOnly && <button className={'icon-btn sm' + (open === i ? ' on' : '')} aria-expanded={open === i} aria-label={`Settings of ${p.label}`} title="Name, type and range" onClick={() => setOpen(open === i ? null : i)}><Settings2 size={13} /></button>}
          </div>
          {open === i && !readOnly && (
            <>
              <Settings p={p} taken={def.params.filter((_, j) => j !== i).map((x) => x.key)} onChange={(n) => put(def.params.map((x, j) => (j === i ? n : x)))} />
              <div className="lab-param-foot">
                <code>u_{p.key}</code>
                <button className="icon-btn sm" disabled={!i} onClick={() => move(i, -1)} title="Move up" aria-label="Move up"><ArrowUp size={13} /></button>
                <button className="icon-btn sm" disabled={i === def.params.length - 1} onClick={() => move(i, 1)} title="Move down" aria-label="Move down"><ArrowDown size={13} /></button>
                <button className="icon-btn sm" onClick={() => { put(def.params.filter((_, j) => j !== i)); setOpen(null); }} title="Remove this control" aria-label="Remove this control"><Trash2 size={13} /></button>
              </div>
            </>
          )}
        </div>
      ))}
      {!readOnly && <button className="btn full dashed sm" onClick={add}><Plus size={13} /> Add a control</button>}
    </div>
  );
}
