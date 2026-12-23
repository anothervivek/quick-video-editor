// Split screen and picture-in-picture in one click. Shown in the inspector when
// several clips are selected, and on the project tab when two or more pictures
// are under the playhead.

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, LayoutGrid } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';
import { DEFAULT_LAYOUT_OPTIONS, LAYOUTS, LayoutDef, LayoutOptions, applyLayout, layoutTargets } from '../../lib/layouts';
import { Section, Segmented, Slider } from '../Controls';
import './LayoutPanel.css';

const OPTS_KEY = 'qve.layout.opts';
const GAP_COLORS = ['#000000', '#ffffff', '#111827', '#f5efe6', '#20d0da', '#ffd60a', '#ff5f7e', '#7c5cff'];

function loadOpts(): LayoutOptions {
  try { return { ...DEFAULT_LAYOUT_OPTIONS, ...JSON.parse(localStorage.getItem(OPTS_KEY) || '{}') }; }
  catch { return DEFAULT_LAYOUT_OPTIONS; }
}

/** Ids of the clips a layout would use right now, as one string (stable for the store selector). */
const useTargetIds = () => useEditor((s) => layoutTargets(s.project, s.selection, s.time).map((c) => c.id).join(','));

/** Layout picker + options. `compact` hides it entirely when there's nothing to lay out. */
export function LayoutSection({ compact = false }: { compact?: boolean }) {
  const ids = useTargetIds();
  const canvas = useEditor((s) => s.project.canvas);
  const [opts, setOpts] = useState<LayoutOptions>(loadOpts);
  const [applied, setApplied] = useState<{ id: string; ids: string; shift: number } | null>(null);
  useEffect(() => { localStorage.setItem(OPTS_KEY, JSON.stringify(opts)); }, [opts]);
  const count = ids ? ids.split(',').length : 0;
  if (compact && count < 2) return null;

  const targets = () => { const s = editor.get(); return layoutTargets(s.project, s.selection, s.time); };
  const apply = (id: string, o = opts, shift = 0, key?: string) => {
    const n = applyLayout(id, targets(), o, shift, key);
    if (n) setApplied({ id, ids, shift });
  };
  /** Options change: re-apply the layout that was just applied to the same clips. */
  const setOpt = (patch: Partial<LayoutOptions>) => {
    const next = { ...opts, ...patch };
    setOpts(next);
    if (applied && applied.ids === ids) apply(applied.id, next, applied.shift, 'layout:opts');
  };
  const live = applied && applied.ids === ids ? applied : null;
  const group = live ? LAYOUTS.find((l) => l.id === live.id)?.group : null;

  return (
    <Section id="layouts" title={<span className="row" style={{ gap: 6 }}><LayoutGrid size={13} /> Layout</span>}>
      <p className="hint inline">
        {count >= 2
          ? `Arrange ${count} pictures in one click. 1 is the clip on the lowest track.`
          : 'Select two or more videos or photos on different tracks (or put them under the playhead) to arrange them.'}
      </p>
      <div className="layout-grid">
        {LAYOUTS.map((l) => (
          <button
            key={l.id}
            className={'layout-card' + (live?.id === l.id ? ' on' : '')}
            disabled={count < 2}
            onClick={() => apply(l.id, opts, live?.id === l.id ? live.shift : 0)}
            title={`${l.name} · ${l.n} clips`}
          >
            <LayoutIcon def={l} W={canvas.w} H={canvas.h} opts={opts} count={count} />
            <span>{l.name}</span>
          </button>
        ))}
      </div>
      {live && count > 1 && (
        <button className="btn sm full layout-swap" onClick={() => apply(live.id, opts, live.shift + 1, 'layout:swap')} title="Move every clip to the next cell">
          <ArrowLeftRight size={13} /> Swap places
        </button>
      )}
      <div className="field">
        <span>Pictures</span>
        <Segmented value={opts.fit} options={[{ value: 'fill', label: 'Fill the cell' }, { value: 'fit', label: 'Show all' }]} onChange={(fit) => setOpt({ fit })} />
      </div>
      <Slider label="Spacing" value={opts.gap} min={0} max={80} defaultValue={0} onChange={(gap) => setOpt({ gap: Math.round(gap) })} format={(v) => `${Math.round(v)} px`} />
      <Slider label="Rounded corners" value={opts.radius} min={0} max={120} defaultValue={0} onChange={(radius) => setOpt({ radius: Math.round(radius) })} format={(v) => `${Math.round(v)} px`} />
      {(group === 'pip' || !live) && (
        <Slider label="Inset size" value={opts.pipSize} min={15} max={55} defaultValue={DEFAULT_LAYOUT_OPTIONS.pipSize} onChange={(pipSize) => setOpt({ pipSize: Math.round(pipSize) })} format={(v) => `${Math.round(v)}%`} />
      )}
      {group !== 'pip' && (
        <div className="field">
          <span>Border color {opts.gap === 0 && <span className="dim small">· shows with spacing</span>}</span>
          <div className="layout-colors">
            {GAP_COLORS.map((c) => (
              <button key={c} className={'layout-color' + (opts.color === c ? ' on' : '')} style={{ background: c }} onClick={() => setOpt({ color: c })} title={c} />
            ))}
            <label className="layout-color custom" title="Pick a color">
              <input type="color" value={opts.color} onChange={(e) => setOpt({ color: e.target.value })} />
            </label>
          </div>
        </div>
      )}
    </Section>
  );
}

/** A small drawing of the layout in the canvas' shape, cells numbered. */
function LayoutIcon({ def, W, H, opts, count }: { def: LayoutDef; W: number; H: number; opts: LayoutOptions; count: number }) {
  const box = 46;
  const k = box / Math.max(W, H);
  const w = W * k, h = H * k;
  const cells = useMemo(() => def.cells(W, H, { ...opts, gap: Math.max(opts.gap, 22) }), [def, W, H, opts]);
  const rr = Math.max(1.2, opts.radius * (Math.min(W, H) / 1080) * k);
  return (
    <svg className="layout-icon" viewBox={`0 0 ${box} ${box}`} width={box} height={box}>
      <rect x={(box - w) / 2} y={(box - h) / 2} width={w} height={h} rx={2} className="layout-frame" />
      {cells.map((c, i) => (
        <g key={i} opacity={i < Math.max(2, count) ? 1 : 0.35}>
          <rect
            x={(box - w) / 2 + c.x * k}
            y={(box - h) / 2 + c.y * k}
            width={c.w * k}
            height={c.h * k}
            rx={def.group === 'pip' && i === 0 ? 1 : rr}
            className={'layout-cell c' + i}
          />
          <text x={(box - w) / 2 + (c.x + c.w / 2) * k} y={(box - h) / 2 + (c.y + c.h / 2) * k + 2.6} textAnchor="middle">{i + 1}</text>
        </g>
      ))}
    </svg>
  );
}
