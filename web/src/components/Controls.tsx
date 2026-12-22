import { ReactNode, useState } from 'react';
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
}

/** Minimal slider. Bipolar ranges fill from the center. Double-click resets. */
export function Slider({ label, value, onChange, min = -100, max = 100, step = 1, defaultValue = 0, format }: SliderProps) {
  const pct = ((value - min) / (max - min)) * 100;
  const origin = ((Math.min(Math.max(defaultValue, min), max) - min) / (max - min)) * 100;
  const changed = value !== defaultValue;
  return (
    <div className={'slider' + (changed ? ' changed' : '')} onDoubleClick={() => onChange(defaultValue)} title="Double-click to reset">
      <div className="slider-head">
        <span>{label}</span>
        <span className="num">{format ? format(value) : Math.round(value)}</span>
      </div>
      <input
        type="range"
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

export function Section({ title, children, onReset, dirty, right }: { title: string; children: ReactNode; onReset?: () => void; dirty?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="section">
      <header>
        <button className="section-title" onClick={() => setOpen(!open)}>
          <span className={'chev' + (open ? ' open' : '')}>›</span>
          {title}
        </button>
        <div className="section-actions">
          {right}
          {onReset && dirty && (
            <button className="icon-btn sm" onClick={onReset} title="Reset section"><Reset width={13} height={13} /></button>
          )}
        </div>
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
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

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: { value: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <nav className="tabs">
      {tabs.map((t) => (
        <button key={t.value} className={t.value === value ? 'on' : ''} onClick={() => onChange(t.value)}>
          {t.icon}
          <span>{t.label}</span>
        </button>
      ))}
    </nav>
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
