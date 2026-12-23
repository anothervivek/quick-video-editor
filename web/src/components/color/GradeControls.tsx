// Curves, color wheels and HSL: the same controls for the whole-edit look
// (Color tab) and for one clip (Adjust tab). Each takes a value and onChange.

import { useRef, useState } from 'react';
import { DEFAULT_PARAMS, GradeParams, HSL_BANDS, HslBand, HslShift, Wheel, isDefaultHsl } from '../../lib/grade';
import { Pt, curveFn, isIdentityCurve, IDENTITY_CURVE } from '../../lib/curves';
import { Section, Slider } from '../Controls';
import './Color.css';

type Curves = GradeParams['curves'];
type Wheels = GradeParams['wheels'];
type Hsl = GradeParams['hsl'];

// ---------------------------------------------------------------- curves

type Channel = 'rgb' | 'r' | 'g' | 'b';
const CH_COLOR: Record<Channel, string> = { rgb: '#ffffff', r: '#ff5a5a', g: '#5aff8c', b: '#5a9cff' };
const CHANNELS: Channel[] = ['rgb', 'r', 'g', 'b'];

export const curvesDirty = (c: Curves | undefined) => !!c && CHANNELS.some((k) => !isIdentityCurve(c[k]));

export function CurvesSection({ id, value, onChange }: { id: string; value: Curves | undefined; onChange: (c: Curves) => void }) {
  const curves = value ?? DEFAULT_PARAMS.curves;
  const [ch, setCh] = useState<Channel>('rgb');
  const setCurve = (pts: Pt[]) => onChange({ ...curves, [ch]: pts });
  return (
    <Section
      id={id}
      title="Curves"
      dirty={curvesDirty(curves)}
      onReset={() => onChange(DEFAULT_PARAMS.curves)}
      right={
        <div className="channel-pick">
          {CHANNELS.map((c) => (
            <button key={c} className={ch === c ? 'on' : ''} onClick={() => setCh(c)} style={{ ['--c' as string]: CH_COLOR[c] }} title={c === 'rgb' ? 'All channels (brightness)' : `${c.toUpperCase()} channel`}>
              {c === 'rgb' ? 'RGB' : c.toUpperCase()}
              {c !== ch && !isIdentityCurve(curves[c]) && <i className="ch-dot" />}
            </button>
          ))}
        </div>
      }
    >
      <CurveEditor
        key={ch}
        points={curves[ch]}
        color={CH_COLOR[ch]}
        ghosts={CHANNELS.filter((c) => c !== ch && !isIdentityCurve(curves[c])).map((c) => ({ pts: curves[c], color: CH_COLOR[c] }))}
        onChange={setCurve}
      />
      <div className="row space">
        <span className="hint inline">Click to add · drag · double-click a point to remove</span>
        <button className="btn ghost sm" onClick={() => setCurve(IDENTITY_CURVE)} disabled={isIdentityCurve(curves[ch])}>Reset {ch === 'rgb' ? 'RGB' : ch.toUpperCase()}</button>
      </div>
    </Section>
  );
}

const S = 256;

function curvePath(pts: Pt[]) {
  const f = curveFn(pts);
  let d = '';
  for (let i = 0; i <= 64; i++) {
    const x = i / 64;
    d += `${i ? 'L' : 'M'}${(x * S).toFixed(1)},${((1 - Math.min(1, Math.max(0, f(x)))) * S).toFixed(1)}`;
  }
  return d;
}

export function CurveEditor({ points, color, ghosts, onChange }: { points: Pt[]; color: string; ghosts: { pts: Pt[]; color: string }[]; onChange: (p: Pt[]) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const [active, setActive] = useState<number | null>(null);

  const toPt = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };

  const drag = (index: number, start: Pt[]) => {
    const isEnd = index === 0 || index === start.length - 1;
    setActive(index);
    const move = (ev: PointerEvent) => {
      const [x, y] = toPt(ev);
      const next = start.map((p) => [...p] as Pt);
      const lo = index > 0 ? next[index - 1][0] + 0.01 : 0;
      const hi = index < next.length - 1 ? next[index + 1][0] - 0.01 : 1;
      next[index] = [isEnd ? next[index][0] : Math.min(hi, Math.max(lo, x)), y];
      onChange(next);
    };
    const up = () => { setActive(null); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onDown = (e: React.PointerEvent) => {
    if ((e.target as Element).tagName === 'circle') return;
    const [x] = toPt(e);
    const y = curveFn(pts)(x);
    const next = [...pts, [x, y] as Pt].sort((a, b) => a[0] - b[0]);
    if (next.some((p, i) => i > 0 && p[0] - next[i - 1][0] < 0.02)) return;
    onChange(next);
    drag(next.findIndex((p) => p[0] === x), next);
  };

  const a = active !== null ? pts[active] : null;
  return (
    <div className="curve-wrap">
      <svg ref={svg} className="curve" viewBox={`0 0 ${S} ${S}`} onPointerDown={onDown}>
        <defs>
          <linearGradient id="curve-ramp" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stopColor="#000" /><stop offset="1" stopColor={color} stopOpacity={0.55} /></linearGradient>
        </defs>
        {[1, 2, 3].map((i) => (
          <g key={i} stroke="var(--line-2)" strokeWidth={1}>
            <line x1={(i * S) / 4} y1={0} x2={(i * S) / 4} y2={S} />
            <line x1={0} y1={(i * S) / 4} x2={S} y2={(i * S) / 4} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} stroke="var(--line-2)" strokeDasharray="3 4" />
        {ghosts.map((g, i) => <path key={i} d={curvePath(g.pts)} stroke={g.color} strokeOpacity={0.35} fill="none" strokeWidth={1.2} />)}
        <path d={curvePath(pts)} stroke={color} fill="none" strokeWidth={1.8} />
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={p[0] * S}
            cy={(1 - p[1]) * S}
            r={5.5}
            fill={active === i ? color : '#000'}
            stroke={color}
            strokeWidth={1.6}
            onPointerDown={(e) => { e.stopPropagation(); drag(i, pts); }}
            onDoubleClick={() => i > 0 && i < pts.length - 1 && onChange(pts.filter((_, j) => j !== i))}
          />
        ))}
      </svg>
      <div className="curve-ramp" style={{ background: `linear-gradient(90deg, #000, ${color === '#ffffff' ? '#fff' : color})` }} />
      {a && <span className="curve-readout num">{Math.round(a[0] * 100)} → {Math.round(a[1] * 100)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- wheels

type WheelKey = 'shadows' | 'midtones' | 'highlights';
const WHEELS: { key: WheelKey; label: string; hint: string }[] = [
  { key: 'shadows', label: 'Lift', hint: 'Shadows' },
  { key: 'midtones', label: 'Gamma', hint: 'Midtones' },
  { key: 'highlights', label: 'Gain', hint: 'Highlights' },
];

export const wheelsDirty = (w: Wheels | undefined) => !!w && JSON.stringify(w) !== JSON.stringify(DEFAULT_PARAMS.wheels);

export function WheelsSection({ id, value, onChange }: { id: string; value: Wheels | undefined; onChange: (w: Wheels) => void }) {
  const wheels = value ?? DEFAULT_PARAMS.wheels;
  const set = (k: WheelKey) => (w: Wheel) => onChange({ ...wheels, [k]: w });
  return (
    <Section id={id} title="Color wheels" dirty={wheelsDirty(wheels)} onReset={() => onChange(DEFAULT_PARAMS.wheels)}>
      <div className="wheels">
        {WHEELS.map((w) => <ColorWheel key={w.key} label={w.label} hint={w.hint} value={wheels[w.key]} onChange={set(w.key)} />)}
      </div>
      <p className="hint">Drag a dot to tint shadows, midtones or highlights; the slider under each wheel makes that range darker or brighter. Double-click to reset.</p>
    </Section>
  );
}

export function ColorWheel({ label, hint, value, onChange }: { label: string; hint?: string; value: Wheel; onChange: (w: Wheel) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const down = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    // Hold Shift for fine control.
    const start = { x: e.clientX, y: e.clientY, vx: value.x, vy: value.y };
    const move = (ev: { clientX: number; clientY: number; shiftKey?: boolean }) => {
      let x: number, y: number;
      if (ev.shiftKey) {
        x = start.vx + ((ev.clientX - start.x) / r.width) * 0.5;
        y = start.vy + ((ev.clientY - start.y) / r.height) * 0.5;
      } else {
        x = ((ev.clientX - r.left) / r.width) * 2 - 1;
        y = ((ev.clientY - r.top) / r.height) * 2 - 1;
      }
      const len = Math.hypot(x, y);
      if (len > 1) { x /= len; y /= len; }
      onChange({ ...value, x, y });
    };
    if (!e.shiftKey) move(e);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const changed = value.x !== 0 || value.y !== 0 || value.l !== 0;
  return (
    <div className={'wheel' + (changed ? ' changed' : '')}>
      <div ref={ref} className="wheel-disc" onPointerDown={down} onDoubleClick={() => onChange({ x: 0, y: 0, l: 0 })} title={`${label} (${hint ?? ''}) · Shift-drag for fine control`}>
        <div className="wheel-puck" style={{ left: `${(value.x + 1) * 50}%`, top: `${(value.y + 1) * 50}%` }} />
      </div>
      <span className="wheel-label">{label}{hint && <span className="dim"> · {hint}</span>}</span>
      <input
        type="range"
        className="mini"
        min={-100}
        max={100}
        value={value.l}
        onChange={(e) => onChange({ ...value, l: Number(e.target.value) })}
        onDoubleClick={() => onChange({ ...value, l: 0 })}
        title={`${hint ?? label} brightness: ${Math.round(value.l)}`}
        style={{ ['--from' as string]: `${Math.min(50, (value.l + 100) / 2)}%`, ['--to' as string]: `${Math.max(50, (value.l + 100) / 2)}%` }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- HSL

export const hslDirty = (h: Hsl | undefined) => !isDefaultHsl(h);

export function HslSection({ id, value, onChange }: { id: string; value: Hsl | undefined; onChange: (h: Hsl) => void }) {
  const hsl = value ?? DEFAULT_PARAMS.hsl;
  const [band, setBand] = useState<HslBand>('orange');
  const cur: HslShift = hsl[band] ?? { h: 0, s: 0, l: 0 };
  const set = (patch: Partial<HslShift>) => onChange({ ...hsl, [band]: { ...cur, ...patch } });
  const info = HSL_BANDS.find((b) => b.id === band)!;
  return (
    <Section id={id} title="HSL" dirty={hslDirty(hsl)} onReset={() => onChange(DEFAULT_PARAMS.hsl)}>
      <div className="hsl-bands" role="tablist">
        {HSL_BANDS.map((b) => {
          const x = hsl[b.id];
          const used = !!x && (x.h || x.s || x.l);
          return (
            <button key={b.id} className={'hsl-band' + (band === b.id ? ' on' : '') + (used ? ' used' : '')} style={{ ['--c' as string]: b.color }} onClick={() => setBand(b.id)} title={b.label} />
          );
        })}
      </div>
      <div className="hsl-title"><i style={{ background: info.color }} /> {info.label}</div>
      <Slider label="Hue" value={cur.h} onChange={(h) => set({ h })} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 0.3)}°`} />
      <Slider label="Saturation" value={cur.s} onChange={(s) => set({ s })} />
      <Slider label="Luminance" value={cur.l} onChange={(l) => set({ l })} />
      <p className="hint">Change one range of colors only, like making skies bluer or skin warmer. Grays are never affected.</p>
    </Section>
  );
}
