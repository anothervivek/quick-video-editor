import { useRef, useState } from 'react';
import { useEditor } from '../../lib/editor';
import { updateClip } from '../../lib/actions';
import { sourceTimeAt } from '../../lib/anim';
import { revOf } from '../../lib/reverse';
import { SmoothSlowMoSection } from './SmoothSlowMo';
import { Clip, SpeedPoint, avgSpeed, clipDur } from '../../lib/project';
import { Section, Segmented, Slider, Switch } from '../Controls';
import { retime } from './retime';

const RIPPLE_KEY = 'qve.speed.ripple';
const fmtX = (s: number) => (s >= 10 ? s.toFixed(0) : s >= 1 ? s.toFixed(s % 1 ? 2 : 1).replace(/0$/, '') : s.toFixed(2)) + '×';
const fmtS = (s: number) => `${s.toFixed(s < 10 ? 2 : 1)} s`;

/** Our own speed curve presets (y = speed multiplier at x = position through the source). */
export const SPEED_CURVES: { id: string; name: string; pts: SpeedPoint[] }[] = [
  { id: 'speed-up', name: 'Speed up', pts: [{ x: 0, y: 0.4 }, { x: 0.5, y: 1 }, { x: 1, y: 3 }] },
  { id: 'slow-down', name: 'Slow down', pts: [{ x: 0, y: 3 }, { x: 0.5, y: 1 }, { x: 1, y: 0.4 }] },
  { id: 'pulse', name: 'Pulse', pts: [{ x: 0, y: 1 }, { x: 0.25, y: 3 }, { x: 0.5, y: 0.6 }, { x: 0.75, y: 3 }, { x: 1, y: 1 }] },
  { id: 'hero', name: 'Hero', pts: [{ x: 0, y: 2.5 }, { x: 0.38, y: 2.5 }, { x: 0.46, y: 0.3 }, { x: 0.58, y: 0.3 }, { x: 0.66, y: 2.5 }, { x: 1, y: 2.5 }] },
  { id: 'burst-in', name: 'Burst in', pts: [{ x: 0, y: 6 }, { x: 0.25, y: 1 }, { x: 1, y: 1 }] },
  { id: 'burst-out', name: 'Burst out', pts: [{ x: 0, y: 1 }, { x: 0.75, y: 1 }, { x: 1, y: 6 }] },
  { id: 'drift', name: 'Drift', pts: [{ x: 0, y: 0.5 }, { x: 0.5, y: 1.6 }, { x: 1, y: 0.5 }] },
];

const sameCurve = (a: SpeedPoint[] | null, b: SpeedPoint[]) => !!a && a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i].x) < 1e-4 && Math.abs(p.y - b[i].y) < 1e-4);

export function SpeedTab({ clip, hasAudio }: { clip: Clip; hasAudio: boolean }) {
  const [mode, setMode] = useState<'normal' | 'curve'>(clip.curve ? 'curve' : 'normal');
  const [ripple, setRippleState] = useState(() => localStorage.getItem(RIPPLE_KEY) !== '0');
  const [limited, setLimited] = useState<number | null>(null);
  const setRipple = (v: boolean) => { setRippleState(v); localStorage.setItem(RIPPLE_KEY, v ? '1' : '0'); };
  const apply = (patch: Partial<Clip>, key?: string) => {
    const r = retime(clip.id, patch, ripple, key);
    setLimited(r.limited ? r.room : null);
  };
  const span = clip.out - clip.in;
  const dur = clipDur(clip);
  const sound = clip.kind === 'audio' || hasAudio;

  return (
    <>
      {!clip.freeze && (
        <Segmented value={mode} onChange={(m) => { setMode(m); if (m === 'normal' && clip.curve) apply({ curve: null }); }} options={[{ value: 'normal', label: 'Constant' }, { value: 'curve', label: 'Curve' }]} />
      )}
      <div className="speed-readout">
        <div><span className="dim small">Source</span><b className="num">{fmtS(span)}</b></div>
        <span className="speed-arrow">→</span>
        <div><span className="dim small">On timeline</span><b className="num">{fmtS(dur)}</b></div>
        <div className="speed-avg"><span className="dim small">{clip.curve ? 'Average' : 'Speed'}</span><b className="num">{clip.freeze ? '—' : fmtX(avgSpeed(clip))}</b></div>
      </div>
      {limited !== null && (
        <p className="hint warn-hint">Stopped at the next clip ({fmtS(limited)} of room). Turn on “Move later clips” to slow it down further.</p>
      )}

      {clip.freeze ? (
        <Section id="speed-freeze" title="Freeze frame">
          <p className="hint">This clip shows a single still frame of the source. Change its length by trimming it on the timeline.</p>
        </Section>
      ) : mode === 'normal' ? (
        <Section id="speed-normal" title="Speed" dirty={clip.speed !== 1} onReset={() => apply({ speed: 1 })}>
          <Slider
            label="Speed"
            value={Math.log10(clip.speed || 1)}
            min={-1}
            max={1}
            step={0.005}
            defaultValue={0}
            onChange={(v) => apply({ speed: Math.round(Math.pow(10, v) * 100) / 100 })}
            format={(v) => fmtX(Math.pow(10, v))}
            display={[(v) => Math.round(Math.pow(10, v) * 100) / 100, (n) => Math.log10(Math.max(0.1, n))]}
          />
          <div className="chips speed-chips">
            {[0.25, 0.5, 1, 1.5, 2, 4, 8].map((s) => (
              <button key={s} className={Math.abs((clip.speed || 1) - s) < 1e-3 ? 'on' : ''} onClick={() => apply({ speed: s }, `speed-chip:${clip.id}`)}>{fmtX(s)}</button>
            ))}
          </div>
        </Section>
      ) : (
        <CurveSection clip={clip} apply={apply} />
      )}

      <SmoothSlowMoSection clip={clip} />

      <Section id="speed-options" title="Options">
        <label className="switch-row" title="Shift the clips after this one when its length changes">
          <span>Move later clips<span className="dim small sub">Keeps the cuts after this clip together</span></span>
          <Switch checked={ripple} onChange={setRipple} label="Move later clips" />
        </label>
        {sound && (
          <label className="switch-row">
            <span>Keep voice pitch<span className="dim small sub">Sped-up voices don't sound squeaky</span></span>
            <Switch checked={clip.preservePitch} onChange={(preservePitch) => updateClip(clip.id, { preservePitch })} label="Keep voice pitch" />
          </label>
        )}
        <ReverseRow clip={clip} />
        {clip.kind === 'video' && (
          <label className="switch-row">
            <span>Freeze frame<span className="dim small sub">Hold the first frame as a still</span></span>
            <Switch checked={clip.freeze} onChange={(freeze) => apply(freeze ? { freeze, curve: null } : { freeze })} label="Freeze frame" />
          </label>
        )}
      </Section>
    </>
  );
}

function ReverseRow({ clip }: { clip: Clip }) {
  const rev = useEditor((s) => s.rev);
  const st = revOf(clip, rev);
  const pct = Math.round((st?.progress ?? 0) * 100);
  return (
    <div className="switch-row col">
      <label className="row space">
        <span>Reverse<span className="dim small sub">Play the clip backwards</span></span>
        <Switch checked={clip.reverse} onChange={(reverse) => updateClip(clip.id, { reverse })} label="Reverse" />
      </label>
      {st?.state === 'running' && (
        <div className="stab-status">
          <div className="row space"><span className="dim small">Preparing the reversed copy…</span><span className="num small">{pct}%</span></div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
        </div>
      )}
      {st?.state === 'error' && <p className="error">{st.error || 'Could not reverse this clip'}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- curve

function CurveSection({ clip, apply }: { clip: Clip; apply: (p: Partial<Clip>, key?: string) => void }) {
  const preset = SPEED_CURVES.find((c) => sameCurve(clip.curve, c.pts))?.id ?? (clip.curve ? 'custom' : null);
  return (
    <Section id="speed-curve" title="Speed curve" dirty={!!clip.curve} onReset={() => apply({ curve: null })}>
      <div className="curve-presets">
        <button className={!clip.curve ? 'on' : ''} onClick={() => apply({ curve: null })}>
          <CurveThumb pts={[{ x: 0, y: 1 }, { x: 1, y: 1 }]} />
          <span>None</span>
        </button>
        {SPEED_CURVES.map((c) => (
          <button key={c.id} className={preset === c.id ? 'on' : ''} onClick={() => apply({ curve: c.pts.map((p) => ({ ...p })) })}>
            <CurveThumb pts={c.pts} />
            <span>{c.name}</span>
          </button>
        ))}
        {preset === 'custom' && (
          <button className="on"><CurveThumb pts={clip.curve!} /><span>Custom</span></button>
        )}
      </div>
      <SpeedCurveEditor clip={clip} onChange={(curve) => apply({ curve }, `curve:${clip.id}`)} />
      <span className="hint inline">Drag a point to change the speed there · double-click the line to add a point · double-click a point to remove it</span>
    </Section>
  );
}

const W = 280, H = 140;
const yPix = (y: number) => H * (1 - (Math.log10(Math.min(10, Math.max(0.1, y))) + 1) / 2);
const yVal = (py: number) => Math.pow(10, (1 - py / H) * 2 - 1);

function curvePath(pts: SpeedPoint[], w = W, h = H) {
  return pts.map((p, i) => `${i ? 'L' : 'M'}${(p.x * w).toFixed(1)},${((yPix(p.y) / H) * h).toFixed(1)}`).join('');
}

function CurveThumb({ pts }: { pts: SpeedPoint[] }) {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="curve-thumb">
      <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="var(--line-2)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={curvePath(pts)} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function SpeedCurveEditor({ clip, onChange }: { clip: Clip; onChange: (pts: SpeedPoint[]) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const time = useEditor((s) => s.time);
  const pts = clip.curve && clip.curve.length >= 2 ? clip.curve : [{ x: 0, y: clip.speed || 1 }, { x: 1, y: clip.speed || 1 }];
  const span = clip.out - clip.in;
  const local = time - clip.start;
  const dur = clipDur(clip);
  const head = local >= 0 && local <= dur && span > 0 ? Math.abs(sourceTimeAt(clip, local) - (clip.reverse ? clip.out : clip.in)) / span : null;

  const toPt = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: yVal(Math.min(H, Math.max(0, ((e.clientY - r.top) / r.height) * H))) };
  };
  const round = (y: number) => Math.round(y * 100) / 100;

  const drag = (i: number, start: SpeedPoint[]) => {
    const end = i === 0 || i === start.length - 1;
    const move = (ev: PointerEvent) => {
      const q = toPt(ev);
      const lo = i > 0 ? start[i - 1].x + 0.02 : 0;
      const hi = i < start.length - 1 ? start[i + 1].x - 0.02 : 1;
      const next = start.map((p) => ({ ...p }));
      next[i] = { x: end ? next[i].x : Math.min(hi, Math.max(lo, q.x)), y: round(q.y) };
      onChange(next);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const add = (e: React.MouseEvent) => {
    if ((e.target as Element).tagName === 'circle' || pts.length >= 12) return;
    const q = toPt(e);
    let i = 1;
    while (i < pts.length - 1 && pts[i].x < q.x) i++;
    if (pts.some((p) => Math.abs(p.x - q.x) < 0.03)) return;
    const a = pts[i - 1], b = pts[i];
    const k = b.x > a.x ? (q.x - a.x) / (b.x - a.x) : 0;
    const y = round(a.y + (b.y - a.y) * k);
    onChange([...pts.slice(0, i), { x: q.x, y }, ...pts.slice(i)]);
  };

  return (
    <div className="speed-graph">
      <div className="speed-axis"><span>10×</span><span>1×</span><span>0.1×</span></div>
      <div className="speed-plot">
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="speed-curve" onDoubleClick={add}>
        {[0.25, 0.5, 0.75].map((x) => <line key={x} x1={x * W} x2={x * W} y1={0} y2={H} stroke="var(--line)" />)}
        <line x1={0} x2={W} y1={yPix(1)} y2={yPix(1)} stroke="var(--line-2)" strokeDasharray="4 4" />
        <path d={`${curvePath(pts)}L${W},${H}L0,${H}Z`} fill="var(--accent-soft)" />
        <path d={curvePath(pts)} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {head !== null && <line x1={head * W} x2={head * W} y1={0} y2={H} stroke="#fff" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="speed-points">
        {pts.map((p, i) => (
          <i
            key={i}
            className="speed-pt"
            style={{ left: `${p.x * 100}%`, top: `${(yPix(p.y) / H) * 100}%` }}
            title={`${fmtX(p.y)} · double-click to remove`}
            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); drag(i, pts); }}
            onDoubleClick={(e) => { e.stopPropagation(); if (i > 0 && i < pts.length - 1) onChange(pts.filter((_, j) => j !== i)); }}
          />
        ))}
      </div>
      </div>
    </div>
  );
}
