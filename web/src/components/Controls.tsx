import { ReactNode, useId, useState } from 'react';
import { Reset } from './Icons';

interface SliderProps {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: number;
  format?: (v: number) => string;
  /** The number shown when typing a value, and back (default: the value itself). */
  display?: [(v: number) => number, (n: number) => number];
  /** Extra controls in the header, between the label and the value (e.g. a keyframe button). */
  extra?: ReactNode;
  /** Mark the value as keyframed (accent-colored header). */
  keyed?: boolean;
}

/**
 * Minimal slider. Bipolar ranges fill from the center. Double-click resets;
 * click the number to type an exact value.
 */
export function Slider({ label, value, onChange, min = -100, max = 100, step = 1, defaultValue = 0, format, display, extra, keyed }: SliderProps) {
  const pct = ((value - min) / (max - min)) * 100;
  const origin = ((Math.min(Math.max(defaultValue, min), max) - min) / (max - min)) * 100;
  const changed = value !== defaultValue;
  const [editing, setEditing] = useState<string | null>(null);
  const labelId = useId();
  const [toShown, fromShown] = display ?? [(v: number) => v, (n: number) => n];
  const shown = format ? format(value) : String(Math.round(value));
  const commit = () => {
    const n = parseFloat(String(editing).replace(',', '.'));
    if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, fromShown(n))));
    setEditing(null);
  };
  return (
    <div className={'slider' + (changed ? ' changed' : '') + (keyed ? ' keyed' : '')} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('.slider-num, .slider-input, .slider-extra')) onChange(defaultValue); }} title="Double-click to reset">
      <div className="slider-head">
        <span className="slider-label" id={labelId}>{label}</span>
        {extra && <span className="slider-extra">{extra}</span>}
        {editing === null ? (
          <button className="num slider-num" onClick={() => setEditing(String(Math.round(toShown(value) * 100) / 100))} title="Click to type a value" aria-label={`${label}: ${shown}. Type a value`}>{shown}</button>
        ) : (
          <input
            className="num slider-input"
            data-esc
            autoFocus
            aria-labelledby={labelId}
            inputMode="decimal"
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            onFocus={(e) => e.target.select()}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(null); e.stopPropagation(); }}
          />
        )}
      </div>
      <input
        type="range"
        aria-labelledby={labelId}
        aria-valuetext={shown}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ['--from' as string]: `${Math.min(pct, origin)}%`, ['--to' as string]: `${Math.max(pct, origin)}%` }}
      />
    </div>
  );
}

const SECTION_KEY = 'qve.section.';

/** Collapsible card. With an `id`, its open/closed state is remembered across clips and sessions. */
export function Section({ title, children, onReset, dirty, right, id, defaultOpen = true }: { title: ReactNode; children: ReactNode; onReset?: () => void; dirty?: boolean; right?: ReactNode; id?: string; defaultOpen?: boolean }) {
  const key = id ? SECTION_KEY + id : null;
  const [open, setOpenState] = useState(() => {
    const v = key ? localStorage.getItem(key) : null;
    return v === null ? defaultOpen : v === '1';
  });
  const setOpen = (v: boolean) => { setOpenState(v); if (key) try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* full */ } };
  return (
    <section className="section">
      <header>
        <button className="section-title" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={'chev' + (open ? ' open' : '')} aria-hidden>›</span>
          {title}
        </button>
        <div className="section-actions">
          {right}
          {onReset && dirty && (
            <button className="icon-btn sm" onClick={onReset} title="Reset this section"><Reset width={13} height={13} /></button>
          )}
        </div>
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

/** On/off switch. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={'switch' + (checked ? ' on' : '')}
      onClick={(e) => { e.preventDefault(); onChange(!checked); }}
    ><i /></button>
  );
}

export function fmtTime(t: number, fps?: number): string {
  if (!Number.isFinite(t)) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const base = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  if (!fps) return base;
  const f = Math.floor((t % 1) * fps + 1e-6);
  return `${base}:${String(f).padStart(2, '0')}`;
}

const SWATCH_NAMES = ['White', 'Black', 'Yellow', 'Red', 'Green', 'Blue', 'Purple', 'Orange'];
export const SWATCHES = ['#ffffff', '#000000', '#ffd60a', '#ff453a', '#32d74b', '#0a84ff', '#bf5af2', '#ff9f0a'];

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="color-field">
      <span>{label}</span>
      <div className="swatches">
        {SWATCHES.map((c, i) => (
          <button key={c} className={'swatch' + (c.toLowerCase() === value.toLowerCase() ? ' on' : '')} style={{ background: c }} onClick={() => onChange(c)} title={SWATCH_NAMES[i]} aria-label={`${label}: ${SWATCH_NAMES[i]}`} />
        ))}
        <label className="swatch custom" title="Custom color" style={{ background: SWATCHES.includes(value.toLowerCase()) ? undefined : value }}>
          <input type="color" aria-label={`${label}: custom color`} value={value} onChange={(e) => onChange(e.target.value)} />
        </label>
      </div>
    </div>
  );
}

