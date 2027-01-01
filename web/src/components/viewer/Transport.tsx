import { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Activity, Camera, Maximize, Minimize, Grid3x3, MonitorCog, MoreHorizontal } from 'lucide-react';
import { editor, setProject, toast, useEditor } from '../../lib/editor';
import { SAFE_ZONES, SafePlatform, fitTextToSafeArea } from '../../lib/review/safezones';
import { togglePlay, stepFrames } from '../../lib/actions';
import { ASPECT_PRESETS, aspectOf, canvasFor, projectDuration } from '../../lib/project';
import { AspectShape } from '../Inspector';
import { fmtTime } from '../Controls';
import { useMenu } from '../focus';
import { Play, Pause, StepBack, StepFwd, Loop, Split, Eye, Volume, Mute, ChevDown } from '../Icons';
import { QUALITY, ZOOMS, setOverlay, setQuality, setSafePlatform, setZoom, useView } from './viewState';
import { saveFrame } from './snapshot';
import { ExposureMenu, ExposureOptions, useColorKeys } from '../color/ScopesPanel';
import { toggleScopes, useScopePrefs } from '../../lib/color/scopeState';
import { shortcutLabel } from '../../lib/keymap';
import { useSettings } from '../../lib/settings';
import { playStats, usePlayStats } from '../../lib/playstats';

/** A button with a pop-up menu above it; closes on outside click or after a pick. */
export function Dropdown({ label, title, className, children }: { label: ReactNode; title: string; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useMenu(open, () => setOpen(false));
  return (
    <div className={'ratio-menu ' + (className ?? '')} ref={ref}>
      <button className={'btn ghost sm' + (open ? ' open' : '')} onClick={() => setOpen(!open)} title={title} aria-expanded={open}>{label}</button>
      {open && <div className="menu">{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** The running time, on its own so a playing edit redraws only these digits. */
function Timecode({ tight }: { tight: boolean }) {
  const fps = useEditor((s) => s.project.canvas.fps);
  const time = useEditor((s) => fmtTime(s.time, s.project.canvas.fps));
  const duration = useEditor((s) => projectDuration(s.project));
  return (
    <>
      <span className="timecode" title={tight ? `of ${fmtTime(duration, fps)}` : undefined}>{time}</span>
      {!tight && <span className="timecode dim">/ {fmtTime(duration, fps)}</span>}
    </>
  );
}

const tip = (text: string, action: string) => { const k = shortcutLabel(action); return k ? `${text} (${k})` : text; };
const TOOL_W = 32;
/** What moves into the More menu first when the player is narrow. */
const LAST_IN = ['exposure', 'scopes', 'split', 'original', 'loop', 'grid', 'frame', 'mute'];

export function Transport({ fullscreen, onFullscreen }: { fullscreen: boolean; onFullscreen: () => void }) {
  const playing = useEditor((s) => s.playing);
  const looping = useEditor((s) => s.loop);
  const split = useEditor((s) => s.split);
  const bypass = useEditor((s) => s.bypass);
  const muted = useEditor((s) => s.previewMuted);
  const empty = useEditor((s) => s.project.clips.length === 0);
  const grid = useView((s) => s.grid);
  const safe = useView((s) => s.safe);
  const scopes = useScopePrefs((s) => s.open);
  useSettings((s) => s.keymap); // the tooltips show the current keys
  useColorKeys();

  // Show the tools that fit; the rest go into a More menu.
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useLayoutEffect(() => {
    const measure = () => setWidth(bar.current!.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar.current!);
    return () => ro.disconnect();
  }, []);
  const tight = width < 560;
  const room = Math.floor((width - (tight ? 370 : 535)) / TOOL_W); // left over beside the time, play and the two menus
  const hidden = new Set(room >= LAST_IN.length ? [] : LAST_IN.slice(0, LAST_IN.length - Math.max(0, room - 1)));

  const tools = [
    { id: 'scopes', label: 'Video scopes', tip: tip('Video scopes: waveform, parade, vectorscope, histogram', 'scopes'), icon: <Activity size={15} strokeWidth={1.6} />, on: scopes, run: () => toggleScopes() },
    { id: 'grid', label: 'Grid and safe zones', tip: `${tip('Grid and safe zones', 'grid')} · more in the View menu`, icon: <Grid3x3 size={15} strokeWidth={1.6} />, on: grid || safe, run: () => setOverlay('grid', !(grid || safe)) },
    { id: 'frame', label: 'Save this frame', tip: tip('Save this frame as a PNG', 'saveFrame'), icon: <Camera size={15} strokeWidth={1.6} />, off: empty, run: () => { saveFrame(); } },
    { id: 'loop', label: 'Loop', tip: tip('Loop', 'loop'), icon: <Loop />, on: looping, run: () => editor.set({ loop: !looping }) },
    { id: 'mute', label: 'Mute the preview', tip: tip('Mute the preview', 'mutePreview'), icon: muted ? <Mute /> : <Volume />, on: muted, run: () => editor.set({ previewMuted: !muted }) },
    { id: 'split', label: 'Before / after', tip: tip('Before / after split', 'compare'), icon: <Split />, on: split !== null, run: () => editor.set({ split: split === null ? 0.5 : null }) },
    { id: 'original', label: 'Show the original', tip: tip('Hold to see the original', 'bypass'), icon: <Eye />, on: bypass, run: () => editor.set({ bypass: !bypass }) },
  ];

  return (
    <div className={'transport' + (tight ? ' tight' : '')} ref={bar}>
      <div className="transport-side"><Timecode tight={tight} /></div>
      <div className="transport-center">
        <button className="icon-btn" onClick={() => stepFrames(-1)} title={`${tip('Previous frame', 'frameBack')} · ${shortcutLabel('shuttleBack')} plays backwards`}><StepBack /></button>
        <button className="icon-btn play" onClick={togglePlay} title={`${tip(playing ? 'Pause' : 'Play', 'playPause')} · ${shortcutLabel('shuttleStop')} stops, ${shortcutLabel('shuttleFwd')} plays`} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause /> : <Play />}</button>
        <button className="icon-btn" onClick={() => stepFrames(1)} title={tip('Next frame', 'frameFwd')}><StepFwd /></button>
      </div>
      <div className="transport-side right">
        <RatioMenu />
        <ViewMenu />
        <span className="tl-sep" />
        {!hidden.has('exposure') && <ExposureMenu />}
        {tools.filter((t) => !hidden.has(t.id)).map((t) => (t.id === 'original' ? (
          <button
            key={t.id}
            className={'icon-btn' + (bypass ? ' on' : '')}
            onPointerDown={() => editor.set({ bypass: true })}
            onPointerUp={() => editor.set({ bypass: false })}
            onPointerLeave={() => bypass && editor.set({ bypass: false })}
            title={t.tip}
          >{t.icon}</button>
        ) : (
          <button key={t.id} className={'icon-btn' + (t.on ? ' on' : '')} onClick={t.run} disabled={t.off} aria-pressed={t.id === 'frame' ? undefined : !!t.on} title={t.tip}>{t.icon}</button>
        )))}
        {hidden.size > 0 && (
          <Dropdown className="more-menu" title="More player tools" label={<MoreHorizontal size={15} strokeWidth={1.8} />}>
            {(close) => (
              <>
                {tools.filter((t) => hidden.has(t.id)).map((t) => (
                  <button key={t.id} className={'file-item' + (t.on ? ' on' : '')} onClick={() => { t.run(); close(); }} disabled={t.off} aria-pressed={!!t.on}>{t.icon}<span>{t.label}</span><i /></button>
                ))}
                {hidden.has('exposure') && <><div className="menu-sep" /><ExposureOptions /></>}
              </>
            )}
          </Dropdown>
        )}
        <button className={'icon-btn' + (fullscreen ? ' on' : '')} onClick={onFullscreen} title={tip(fullscreen ? 'Exit full screen' : 'Full screen', 'fullscreen')}>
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
  const numbers = usePlayStats((s) => s.on);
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
          <div className="menu-hint">Auto draws what your screen can show. Export is always full quality.</div>
          <label className="menu-check"><input type="checkbox" checked={numbers} onChange={(e) => playStats.set({ on: e.target.checked, live: null })} /> Show what slows it down</label>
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
    <Dropdown title="Canvas aspect ratio" label={<>{aspect ?? `${canvas.w}×${canvas.h}`}{canvas.auto && <span className="ratio-auto"> · auto</span>} <ChevDown width={12} height={12} /></>}>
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
          <button className="menu-item foot" onClick={() => { editor.set({ selection: [], selectedTransition: null, rightTab: 'clip' }); close(); }}>
            <span />
            <span className="dim" style={{ gridColumn: 'span 2' }}>Size, frame rate, background…</span>
          </button>
        </>
      )}
    </Dropdown>
  );
}
