import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editor, useEditor, getLut, toast } from '../lib/editor';
import { importFiles, togglePlay } from '../lib/actions';
import * as engine from '../lib/engine';
import { bakeGrade, finishUniforms } from '../lib/grade';
import { Renderer } from '../lib/renderer';
import { Plus } from './Icons';
import { LayerHandles } from './viewer/LayerHandles';
import { CropBar, CropOverlay, useCropMode } from './viewer/CropOverlay';
import { GuideOverlay } from './viewer/Overlays';
import { VisionOverlay } from './viewer/VisionOverlay';
import { Transport } from './viewer/Transport';
import { useViewerKeys } from './viewer/keys';
import { setQuality, setShownSize, useView, view } from './viewer/viewState';
import { LoweredSign, PlayStats } from './viewer/PlayStats';
import { renderFrame, saveFrame } from './viewer/snapshot';
import { startCrop } from './viewer/CropOverlay';
import './viewer/Viewer.css';
import { ExposureBadge, ViewerScopesDock } from './color/ScopesPanel';

// Player handles for automated checks (Electron snapshot runs) and the console.
(window as unknown as { __qveViewer: unknown }).__qveViewer = { view, setQuality, saveFrame, renderFrame, startCrop };

export function Viewer() {
  const params = useEditor((s) => s.params);
  const lutsVersion = useEditor((s) => s.lutsVersion);
  const split = useEditor((s) => s.split);
  const bypass = useEditor((s) => s.bypass);
  const canvas = useEditor((s) => s.project.canvas);
  const empty = useEditor((s) => s.project.clips.length === 0);
  const preparing = useEditor((s) => s.preparing);
  const cropping = useEditor((s) => s.cropping);
  const zoom = useView((s) => s.zoom);
  const pan = useView((s) => s.pan);

  const viewerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  const [panning, setPanning] = useState<'ready' | 'drag' | null>(null);
  const hover = useRef(false);
  const space = useRef({ down: false, panned: false });

  useCropMode();

  useEffect(() => {
    try {
      const r = new Renderer(canvasRef.current!);
      rendererRef.current = r;
      engine.attach(r);
    } catch (err) {
      toast((err as Error).message);
    }
    return () => { engine.detach(); rendererRef.current = null; };
  }, []);

  // Re-bake the grade LUT when the look or the LUT library changes.
  // A quick 33³ bake keeps sliders smooth, then a 64³ bake follows when idle.
  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    const creative = getLut(params.lut.id);
    r.setLut(bakeGrade(params, creative, 33));
    r.setFinish(finishUniforms(params.finish));
    engine.invalidate();
    const t = setTimeout(() => { r.setLut(bakeGrade(params, creative, 64)); engine.invalidate(); }, 200);
    return () => clearTimeout(t);
  }, [params, lutsVersion]);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.split = split ?? -1;
    r.bypass = bypass;
    engine.invalidate();
  }, [split, bypass]);

  // Track the stage size.
  useLayoutEffect(() => {
    const el = stageRef.current!;
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Full screen.
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else viewerRef.current?.requestFullscreen().catch((err) => toast(`Full screen is not available: ${(err as Error).message}`));
  }, []);
  useEffect(() => {
    const on = () => setFullscreen(document.fullscreenElement === viewerRef.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useViewerKeys(toggleFullscreen);

  // Display scale (CSS px per canvas px). Fit leaves a margin; percentages are actual pixels.
  const margin = fullscreen ? 0 : 32;
  const fit = Math.max(0, Math.min((stage.w - margin) / canvas.w, (stage.h - margin) / canvas.h));
  const scale = zoom === 'fit' ? fit : zoom / (window.devicePixelRatio || 1);
  const fw = canvas.w * scale, fh = canvas.h * scale;
  useEffect(() => { if (!empty) setShownSize(Math.max(fw, fh) * (window.devicePixelRatio || 1)); }, [fw, fh, empty]);
  const panX = zoom === 'fit' ? 0 : pan.x, panY = zoom === 'fit' ? 0 : pan.y;
  const zoomed = zoom !== 'fit';

  // Space + drag (or middle-drag, or two-finger scroll) moves the zoomed picture.
  // A quick tap of Space still plays / pauses.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ' || view.get().zoom === 'fit' || !hover.current) return;
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) { space.current = { down: true, panned: false }; setPanning('ready'); }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ' || !space.current.down) return;
      e.stopImmediatePropagation();
      space.current.down = false;
      setPanning(null);
      if (!space.current.panned) togglePlay();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); };
  }, []);

  const onStagePointerDown = (e: React.PointerEvent) => {
    if (!zoomed || !(space.current.down || e.button === 1)) return;
    e.preventDefault();
    e.stopPropagation();
    space.current.panned = true;
    setPanning('drag');
    const x0 = e.clientX, y0 = e.clientY, p0 = view.get().pan;
    const move = (ev: PointerEvent) => view.set({ pan: { x: p0.x + ev.clientX - x0, y: p0.y + ev.clientY - y0 } });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setPanning(space.current.down ? 'ready' : null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const onWheel = (e: React.WheelEvent) => {
    if (!zoomed || e.ctrlKey) return;
    const p = view.get().pan;
    view.set({ pan: { x: p.x - e.deltaX, y: p.y - e.deltaY } });
  };

  const dragSplit = (e: React.PointerEvent) => {
    e.stopPropagation();
    const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
    const move = (ev: PointerEvent) => editor.set({ split: Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className={'viewer' + (fullscreen ? ' is-fullscreen' : '')} ref={viewerRef}>
      <div className="viewer-main">
      <div
        className={'stage' + (panning ? ' pan-' + panning : '') + (cropping ? ' cropping' : '')}
        ref={stageRef}
        onPointerDownCapture={onStagePointerDown}
        onPointerEnter={() => { hover.current = true; }}
        onPointerLeave={() => { hover.current = false; }}
        onWheel={onWheel}
      >
        <div
          className={'frame' + (canvas.bgMode === 'transparent' ? ' transparent' : '')}
          style={{ width: fw, height: fh, left: (stage.w - fw) / 2 + panX, top: (stage.h - fh) / 2 + panY, visibility: empty ? 'hidden' : 'visible' }}
        >
          <canvas ref={canvasRef} />
          <GuideOverlay />
          {cropping ? <CropOverlay scale={scale} /> : <LayerHandles scale={scale} />}
          {!cropping && <VisionOverlay scale={scale} />}
          {split !== null && !cropping && (
            <>
              <div className="split-line" style={{ left: `${split * 100}%` }} onPointerDown={dragSplit}><span /></div>
              <div className="split-tag left">Before</div>
              <div className="split-tag right">After</div>
            </>
          )}
          {bypass && <div className="split-tag center">Original</div>}
        </div>
        {empty && <EmptyState />}
        {!empty && preparing > 0 && <div className="stage-badge">Preparing preview…</div>}
        {cropping && <CropBar />}
        <ExposureBadge />
        <LoweredSign />
        <PlayStats />
        {zoomed && !cropping && (
          <button className="stage-zoom" onClick={() => view.set({ zoom: 'fit', pan: { x: 0, y: 0 } })} title="Back to fit">
            {Math.round((zoom as number) * 100)}% · Fit
          </button>
        )}
      </div>
      {!fullscreen && <ViewerScopesDock />}
      </div>
      <Transport fullscreen={fullscreen} onFullscreen={toggleFullscreen} />
    </div>
  );
}

function EmptyState() {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="empty">
      <button className="btn primary lg" onClick={() => input.current?.click()}><Plus /> Import media</button>
      <p>or drop videos, photos, music and LUTs anywhere</p>
      <input ref={input} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.glb,.cube" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </div>
  );
}
