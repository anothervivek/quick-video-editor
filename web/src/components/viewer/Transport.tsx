import { ReactNode, useEffect, useRef, useState } from 'react';
import { Camera, Maximize, Minimize, Grid3x3, MonitorCog } from 'lucide-react';
import { editor, setProject, toast, useEditor } from '../../lib/editor';
import { SAFE_ZONES, SafePlatform, fitTextToSafeArea } from '../../lib/review/safezones';
import { togglePlay, stepFrames } from '../../lib/actions';
import { ASPECT_PRESETS, aspectOf, canvasFor, projectDuration } from '../../lib/project';
import { AspectShape } from '../Inspector';
import { fmtTime } from '../Controls';
import { Play, Pause, StepBack, StepFwd, Loop, Split, Eye, Volume, Mute, ChevDown } from '../Icons';
import { QUALITY, ZOOMS, setOverlay, setQuality, setSafePlatform, setZoom, useView } from './viewState';
import { saveFrame } from './snapshot';
import { ExposureMenu, ScopesButton } from '../color/ScopesPanel';

/** A button with a pop-up menu above it; closes on outside click or after a pick. */
export function Dropdown({ label, title, className, children }: { label: ReactNode; title: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className={'ratio-menu ' + (className ?? '')} ref={ref}>
      <button className={'btn ghost sm' + (open ? ' open' : '')} onClick={() => setOpen(!open)} title={title}>{label}</button>
      {open && <div className="menu">{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function Transport({ fullscreen, onFullscreen }: { fullscreen: boolean; onFullscreen: () => void }) {
  const time = useEditor((s) => s.time);
  const playing = useEditor((s) => s.playing);
  const looping = useEditor((s) => s.loop);
  const split = useEditor((s) => s.split);
  const bypass = useEditor((s) => s.bypass);
  const muted = useEditor((s) => s.previewMuted);
  const fps = useEditor((s) => s.project.canvas.fps);
  const duration = useEditor((s) => projectDuration(s.project));
  const empty = useEditor((s) => s.project.clips.length === 0);
  const grid = useView((s) => s.grid);
  const safe = useView((s) => s.safe);

  return (
    <div className="transport">
      <div className="transport-side">
        <span className="timecode">{fmtTime(time, fps)}</span>
        <span className="timecode dim">/ {fmtTime(duration, fps)}</span>
      </div>
      <div className="transport-center">
        <button className="icon-btn" onClick={() => stepFrames(-1)} title="Previous frame (←) · J plays backwards"><StepBack /></button>
        <button className="icon-btn play" onClick={togglePlay} title="Play / Pause (Space) · K stops, L plays">{playing ? <Pause /> : <Play />}</button>
        <button className="icon-btn" onClick={() => stepFrames(1)} title="Next frame (→)"><StepFwd /></button>
      </div>
      <div className="transport-side right">
        <RatioMenu />
        <ViewMenu />
        <span className="tl-sep" />
        <ExposureMenu />
        <ScopesButton />
        <button className={'icon-btn' + (grid || safe ? ' on' : '')} onClick={() => setOverlay('grid', !(grid || safe))} title="Grid and safe zones (G) · more in the View menu"><Grid3x3 size={15} strokeWidth={1.6} /></button>
        <button className="icon-btn" onClick={() => saveFrame()} disabled={empty} title="Save this frame as a PNG (⇧⌘S)"><Camera size={15} strokeWidth={1.6} /></button>
        <button className={'icon-btn' + (looping ? ' on' : '')} onClick={() => editor.set({ loop: !looping })} title="Loop (⇧L)"><Loop /></button>
        <button className={'icon-btn' + (muted ? ' on' : '')} onClick={() => editor.set({ previewMuted: !muted })} title="Mute preview (M)">{muted ? <Mute /> : <Volume />}</button>
        <button className={'icon-btn' + (split !== null ? ' on' : '')} onClick={() => editor.set({ split: split === null ? 0.5 : null })} title="Before / After split (C)"><Split /></button>
        <button
          className={'icon-btn' + (bypass ? ' on' : '')}
          onPointerDown={() => editor.set({ bypass: true })}
          onPointerUp={() => editor.set({ bypass: false })}
          onPointerLeave={() => bypass && editor.set({ bypass: false })}
          title="Hold to see original (\)"
        ><Eye /></button>
        <button className={'icon-btn' + (fullscreen ? ' on' : '')} onClick={onFullscreen} title={fullscreen ? 'Exit full screen (F)' : 'Full screen (F)'}>
          {fullscreen ? <Minimize size={15} strokeWidth={1.6} /> : <Maximize size={15} strokeWidth={1.6} />}
        </button>
      </div>
    </div>
  );
}

/** Zoom, preview quality and guides. */
function ViewMenu() {
  const zoom = useView((s) => s.zoom);
  const quality = useView((s) => s.quality);
  const grid = useView((s) => s.grid);
  const safe = useView((s) => s.safe);
  const safePlatform = useView((s) => s.safePlatform);
  const vertical = useEditor((s) => s.project.canvas.h > s.project.canvas.w * 1.2);
  const label = ZOOMS.find((z) => z.value === zoom)?.label ?? 'Fit';
  return (
    <Dropdown className="view-menu" title="Zoom, preview quality and guides" label={<><MonitorCog size={13} strokeWidth={1.7} /> {label} <ChevDown width={12} height={12} /></>}>
      {(close) => (
        <>
          <div className="menu-title">Zoom</div>
          <div className="menu-seg">
            {ZOOMS.map((z) => (
              <button key={String(z.value)} className={zoom === z.value ? 'on' : ''} onClick={() => { setZoom(z.value); close(); }}>{z.label}</button>
            ))}
          </div>
          <div className="menu-hint">Hold Space and drag to move around when zoomed in.</div>
          <div className="menu-title">Preview quality</div>
          <div className="menu-seg">
            {QUALITY.map((q) => (
              <button key={q.value} className={quality === q.value ? 'on' : ''} onClick={() => setQuality(q.value)} title={q.hint}>{q.label}</button>
            ))}
          </div>
          <div className="menu-hint">Lower quality plays heavy edits more smoothly. Export is always full quality.</div>
          <div className="menu-title">Guides</div>
          <label className="menu-check"><input type="checkbox" checked={grid} onChange={(e) => setOverlay('grid', e.target.checked)} /> Rule-of-thirds grid</label>
          <label className="menu-check"><input type="checkbox" checked={safe} onChange={(e) => setOverlay('safe', e.target.checked)} /> Safe zones for social apps</label>
          {safe && (
            <>
              <div className="menu-seg">
                {(Object.keys(SAFE_ZONES) as SafePlatform[]).map((k) => (
                  <button key={k} className={safePlatform === k ? 'on' : ''} onClick={() => setSafePlatform(k)}>{k === 'generic' ? 'Any' : SAFE_ZONES[k].label.replace('Instagram ', '').replace('YouTube ', '')}</button>
                ))}
              </div>
              {vertical && (
                <button className="menu-item" onClick={() => {
                  try { const n = fitTextToSafeArea(safePlatform); toast(n ? `Moved ${n} text clip${n > 1 ? 's' : ''} into the safe area` : 'All text is already in the safe area'); } catch (e) { toast((e as Error).message); }
                }}>Move text into the safe area</button>
              )}
            </>
          )}
        </>
      )}
    </Dropdown>
  );
}

/** Quick canvas aspect ratio picker under the player. */
function RatioMenu() {
  const canvas = useEditor((s) => s.project.canvas);
  const aspect = aspectOf(canvas);
  const pick = (a: string) => {
    setProject((p) => ({ ...p, canvas: { ...p.canvas, ...canvasFor(a, Math.min(p.canvas.w, p.canvas.h)), auto: false } }), 'canvas');
  };
  return (
    <Dropdown title="Canvas aspect ratio" label={<>{aspect ?? `${canvas.w}×${canvas.h}`}{canvas.auto ? ' · auto' : ''} <ChevDown width={12} height={12} /></>}>
      {(close) => (
        <>
          <div className="menu-title">Aspect ratio</div>
          {ASPECT_PRESETS.map((a) => (
            <button key={a.value} className={'menu-item' + (aspect === a.value ? ' on' : '')} onClick={() => { pick(a.value); close(); }}>
              <span className="menu-shape"><AspectShape value={a.value} /></span>
              <span>{a.label}</span>
              <span className="dim">{a.hint}</span>
            </button>
          ))}
          <button className="menu-item foot" onClick={() => { editor.set({ selection: [], rightTab: 'clip' }); close(); }}>
            <span />
            <span className="dim" style={{ gridColumn: 'span 2' }}>Size, frame rate, background…</span>
          </button>
        </>
      )}
    </Dropdown>
  );
}
