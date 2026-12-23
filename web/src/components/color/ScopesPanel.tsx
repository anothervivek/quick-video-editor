// Live video scopes: one or two of waveform / RGB parade / vectorscope /
// histogram, docked beside the player or in the right panel.

import { useEffect, useRef } from 'react';
import { Activity, PanelRight, PanelRightClose, X, Sun } from 'lucide-react';
import { registerActions } from '../../lib/keymap';
import { toast } from '../../lib/editor';
import { copyColor, pasteColor, runAutoColor } from '../../lib/color/actions';
import { scopePrefs, subscribeScopeFrame, setScopePrefs, toggleScopeKind, toggleScopes, useScopePrefs, setExposureOverlay, ExposureOverlay } from '../../lib/color/scopeState';
import { Frame, ScopeKind, paintScope } from '../../lib/color/scopes';
import { Dropdown } from '../viewer/Transport';
import './Color.css';

const KINDS: { value: ScopeKind; label: string; short: string; hint: string }[] = [
  { value: 'waveform', label: 'Waveform', short: 'Wave', hint: 'Brightness across the frame, left to right (0 = black, 100 = white)' },
  { value: 'parade', label: 'RGB parade', short: 'Parade', hint: 'Red, green and blue side by side: equal heights on white or gray means no color cast' },
  { value: 'vectorscope', label: 'Vectorscope', short: 'Vector', hint: 'Hue (angle) and saturation (distance from the center); the orange line is the skin tone line' },
  { value: 'histogram', label: 'Histogram', short: 'Histo', hint: 'How many pixels sit at each brightness, per channel' },
];

function ScopeView({ kind }: { kind: ScopeKind }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const waveMode = useScopePrefs((s) => s.waveMode);
  const vecZoom = useScopePrefs((s) => s.vecZoom);
  const last = useRef<Frame | null>(null);
  useEffect(() => {
    const paint = (f: Frame) => { last.current = f; if (ref.current) paintScope(ref.current, kind, f, { waveMode, vecZoom }); };
    const off = subscribeScopeFrame(paint);
    const ro = new ResizeObserver(() => last.current && paint(last.current));
    if (ref.current) ro.observe(ref.current);
    return () => { off(); ro.disconnect(); };
  }, [kind, waveMode, vecZoom]);
  const info = KINDS.find((k) => k.value === kind)!;
  return (
    <div className={'scope-view kind-' + kind} title={info.hint}>
      <canvas ref={ref} />
      <span className="scope-name">{info.label}{kind === 'waveform' ? (waveMode === 'rgb' ? ' · RGB' : ' · Luma') : ''}</span>
    </div>
  );
}

export function ScopesPanel({ where }: { where: 'viewer' | 'panel' }) {
  const kinds = useScopePrefs((s) => s.kinds);
  const waveMode = useScopePrefs((s) => s.waveMode);
  const vecZoom = useScopePrefs((s) => s.vecZoom);
  return (
    <div className={'scopes-panel at-' + where}>
      <div className="scopes-head">
        <div className="scope-chips" role="group" aria-label="Scopes (pick one or two)">
          {KINDS.map((k) => (
            <button key={k.value} className={kinds.includes(k.value) ? 'on' : ''} onClick={() => toggleScopeKind(k.value)} title={`${k.label}: ${k.hint}. Show up to two at once.`}>{k.short}</button>
          ))}
        </div>
        <span className="grow" />
        {kinds.includes('waveform') && (
          <button className="scope-mini" onClick={() => setScopePrefs({ waveMode: waveMode === 'luma' ? 'rgb' : 'luma' })} title="Waveform: brightness only, or red, green and blue overlaid">{waveMode === 'luma' ? 'Luma' : 'RGB'}</button>
        )}
        {kinds.includes('vectorscope') && (
          <button className="scope-mini" onClick={() => setScopePrefs({ vecZoom: vecZoom === 1 ? 2 : 1 })} title="Magnify the vectorscope for low-saturation footage">{vecZoom}×</button>
        )}
        <button className="scope-icon" onClick={() => setScopePrefs({ dock: where === 'viewer' ? 'panel' : 'viewer', open: true })} title={where === 'viewer' ? 'Move the scopes into the Color panel' : 'Move the scopes beside the player'}>
          {where === 'viewer' ? <PanelRightClose size={13} /> : <PanelRight size={13} />}
        </button>
        <button className="scope-icon" onClick={() => toggleScopes(false)} title="Hide scopes"><X size={13} /></button>
      </div>
      <div className={'scopes-body n' + kinds.length}>
        {kinds.map((k) => <ScopeView key={k} kind={k} />)}
      </div>
    </div>
  );
}

/** Viewer toolbar: scopes on/off. Also owns the color shortcuts (it is always mounted with the player). */
export function ScopesButton() {
  const open = useScopePrefs((s) => s.open);
  useEffect(() => registerActions({
    scopes: () => toggleScopes(),
    falseColor: () => setExposureOverlay(scopePrefs.get().overlay === 'falsecolor' ? 'none' : 'falsecolor'),
    autoColor: () => { void runAutoColor(); },
    copyColor: () => { try { copyColor(); toast('Color copied'); } catch (e) { toast((e as Error).message); } },
    pasteColor: () => { try { const n = pasteColor(); toast(`Color pasted onto ${n} clip${n > 1 ? 's' : ''}`); } catch (e) { toast((e as Error).message); } },
  }), []);
  return (
    <button className={'icon-btn' + (open ? ' on' : '')} onClick={() => toggleScopes()} title="Video scopes: waveform, parade, vectorscope, histogram">
      <Activity size={15} strokeWidth={1.6} />
    </button>
  );
}

const OVERLAYS: { value: ExposureOverlay; label: string; hint: string }[] = [
  { value: 'none', label: 'Off', hint: 'Normal picture' },
  { value: 'falsecolor', label: 'False color', hint: 'Paints brightness levels: blue = deep shadows, green = middle gray, pink = skin, yellow/orange = bright, red = clipped' },
  { value: 'zebra', label: 'Zebra', hint: 'Stripes over everything brighter than the level you set' },
];

/** Viewer toolbar: false color / zebra exposure check (player only, never exported). */
export function ExposureMenu() {
  const overlay = useScopePrefs((s) => s.overlay);
  const zebra = useScopePrefs((s) => s.zebra);
  return (
    <Dropdown
      className={'exposure-menu' + (overlay !== 'none' ? ' active' : '')}
      title="Exposure check: false color or zebra stripes (only in the player)"
      label={<><Sun size={13} strokeWidth={1.7} />{overlay !== 'none' && <span className="exp-on">{overlay === 'zebra' ? `${zebra}%` : 'FC'}</span>}</>}
    >
      {() => (
        <>
          <div className="menu-title">Exposure check</div>
          <div className="menu-seg">
            {OVERLAYS.map((o) => <button key={o.value} className={overlay === o.value ? 'on' : ''} onClick={() => setExposureOverlay(o.value)} title={o.hint}>{o.label}</button>)}
          </div>
          {overlay === 'zebra' && (
            <label className="menu-range">
              <span>Stripes above</span>
              <input type="range" min={70} max={100} value={zebra} onChange={(e) => setExposureOverlay('zebra', Number(e.target.value))} />
              <b className="num">{zebra}%</b>
            </label>
          )}
          {overlay === 'falsecolor' && <FalseColorLegend />}
          <div className="menu-hint">Only shown in the player; exports are never affected.</div>
        </>
      )}
    </Dropdown>
  );
}

export const FALSE_COLOR_KEY: { color: string; label: string }[] = [
  { color: '#7319a6', label: 'Crushed' },
  { color: '#1a59f2', label: 'Shadows' },
  { color: '#40cc4d', label: 'Mid gray' },
  { color: '#f299b3', label: 'Skin' },
  { color: '#fae033', label: 'Bright' },
  { color: '#ff8c1a', label: 'Near clip' },
  { color: '#ff1a1a', label: 'Clipped' },
];

export function FalseColorLegend() {
  return (
    <div className="fc-legend">
      {FALSE_COLOR_KEY.map((k) => <span key={k.label}><i style={{ background: k.color }} />{k.label}</span>)}
    </div>
  );
}

/** Legend over the player while false color is on. */
export function ExposureBadge() {
  const overlay = useScopePrefs((s) => s.overlay);
  const zebra = useScopePrefs((s) => s.zebra);
  if (overlay === 'none') return null;
  return (
    <div className="exposure-badge">
      {overlay === 'falsecolor' ? <FalseColorLegend /> : <span>Zebra above {zebra}%</span>}
      <button onClick={() => setExposureOverlay('none')} title="Turn off"><X size={11} /></button>
    </div>
  );
}

/** Scopes beside the player when docked there. */
export function ViewerScopesDock() {
  const open = useScopePrefs((s) => s.open);
  const dock = useScopePrefs((s) => s.dock);
  if (!open || dock !== 'viewer') return null;
  return <ScopesPanel where="viewer" />;
}

/** Scopes at the top of the Color / Adjust panels when docked there. */
export function PanelScopes() {
  const open = useScopePrefs((s) => s.open);
  const dock = useScopePrefs((s) => s.dock);
  if (!open || dock !== 'panel') return null;
  return <ScopesPanel where="panel" />;
}
