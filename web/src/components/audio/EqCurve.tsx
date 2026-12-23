import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EQ_BANDS, eqResponse, cutResponse } from '../../lib/audio/fx';
import './audio.css';

const F_MIN = 20, F_MAX = 20000, DB = 18;
const H = 150;
export const BAND_COLORS = ['#ff9f0a', '#ffd60a', '#32d74b', '#20d0da', '#0a84ff', '#bf5af2'];
const lx = (f: number) => (Math.log10(f) - Math.log10(F_MIN)) / (Math.log10(F_MAX) - Math.log10(F_MIN));
const fx = (x: number) => Math.pow(10, Math.log10(F_MIN) + x * (Math.log10(F_MAX) - Math.log10(F_MIN)));
const FREQS = Array.from({ length: 180 }, (_, i) => fx(i / 179));

export const fmtHz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`);

/**
 * The equalizer as a curve you can shape: drag a point to move its band
 * (left/right = frequency, up/down = gain), scroll on it to change its width.
 * `cut` (optional) draws a low / high cut from another rack effect, dimmed.
 */
export function EqCurve({ params, onChange, selected, onSelect, cut }: {
  params: Record<string, number>;
  onChange: (patch: Record<string, number>) => void;
  selected: number;
  onSelect: (band: number) => void;
  cut?: Record<string, number> | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(280);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const yOf = (db: number) => H / 2 - (db / DB) * (H / 2 - 8);
  const total = useMemo(() => eqResponse(params, FREQS) as number[], [params]);
  const cutDb = useMemo(() => (cut ? (cutResponse(cut, FREQS) as number[]) : null), [cut]);
  const path = (dbs: number[]) => dbs.map((d, i) => `${i ? 'L' : 'M'}${(lx(FREQS[i]) * w).toFixed(1)},${yOf(Math.max(-DB - 6, Math.min(DB + 6, d))).toFixed(1)}`).join('');
  const sel = EQ_BANDS.find((b: { n: number }) => b.n === selected);
  const bandDb = useMemo(() => (sel ? (eqResponse(params, FREQS, sel.n) as number[]) : null), [params, sel]);

  const drag = (e: React.PointerEvent, n: number) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(n);
    const r = ref.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
      const y = Math.min(H, Math.max(0, ev.clientY - r.top));
      const g = Math.max(-DB, Math.min(DB, ((H / 2 - y) / (H / 2 - 8)) * DB));
      onChange({ [`f${n}`]: Math.round(fx(x)), [`g${n}`]: Math.round(g * 10) / 10 });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const wheel = (e: React.WheelEvent, n: number) => {
    const q = params[`q${n}`] ?? 1;
    onChange({ [`q${n}`]: Math.round(Math.min(12, Math.max(0.2, q * Math.exp(-e.deltaY * 0.004))) * 100) / 100 });
  };

  return (
    <div className="ax-eq" ref={ref} style={{ height: H }} onPointerDown={() => onSelect(0)}>
      <svg width={w} height={H}>
        {[100, 1000, 10000].map((f) => <line key={f} x1={lx(f) * w} x2={lx(f) * w} y1={0} y2={H} className="ax-eq-grid major" />)}
        {[50, 200, 500, 2000, 5000].map((f) => <line key={f} x1={lx(f) * w} x2={lx(f) * w} y1={0} y2={H} className="ax-eq-grid" />)}
        {[-12, -6, 6, 12].map((d) => <line key={d} x1={0} x2={w} y1={yOf(d)} y2={yOf(d)} className="ax-eq-grid" />)}
        <line x1={0} x2={w} y1={yOf(0)} y2={yOf(0)} className="ax-eq-grid major" />
        {cutDb && <path d={path(cutDb)} className="ax-eq-cut" />}
        {bandDb && <path d={`${path(bandDb)}L${w},${yOf(0)}L0,${yOf(0)}Z`} className="ax-eq-band" style={{ fill: BAND_COLORS[selected - 1] + '26' }} />}
        <path d={`${path(total)}L${w},${yOf(0)}L0,${yOf(0)}Z`} className="ax-eq-area" />
        <path d={path(total)} className="ax-eq-line" />
        {['100', '1k', '10k'].map((t, i) => <text key={t} x={lx([100, 1000, 10000][i]) * w + 3} y={H - 4} className="ax-eq-label">{t}</text>)}
        {['+12', '0', '−12'].map((t, i) => <text key={t} x={3} y={yOf([12, 0, -12][i]) - 3} className="ax-eq-label">{t}</text>)}
        {EQ_BANDS.map((b: { n: number; label: string }) => {
          const f = params[`f${b.n}`], g = params[`g${b.n}`] ?? 0;
          return (
            <g key={b.n} className={'ax-eq-pt' + (selected === b.n ? ' on' : '') + (Math.abs(g) < 0.05 ? ' flat' : '')}
              onPointerDown={(e) => drag(e, b.n)} onWheel={(e) => wheel(e, b.n)}>
              <circle cx={lx(f) * w} cy={yOf(g)} r={11} className="ax-eq-hit" />
              <circle cx={lx(f) * w} cy={yOf(g)} r={selected === b.n ? 6.5 : 5.5} style={{ fill: BAND_COLORS[b.n - 1] }} />
              <text x={lx(f) * w} y={yOf(g) + 3.2} className="ax-eq-num">{b.n}</text>
              <title>{`${b.label}: ${fmtHz(f)}, ${g > 0 ? '+' : ''}${g.toFixed(1)} dB · drag to move, scroll to change the width`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
