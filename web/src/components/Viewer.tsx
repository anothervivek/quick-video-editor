import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editor, useEditor, getLut, toast, pushHistory, dropHistory, updateProject, setProject } from '../lib/editor';
import { togglePlay, stepFrames, importFiles, select } from '../lib/actions';
import * as engine from '../lib/engine';
import { bakeGrade, finishUniforms } from '../lib/grade';
import { Renderer } from '../lib/renderer';
import { ASPECT_PRESETS, Clip, aspectOf, canvasFor, hitBox, visibleAt, projectDuration } from '../lib/project';
import { AspectShape } from './Inspector';
import { clipBox } from '../lib/layout';
import { fmtTime } from './Controls';
import { Play, Pause, StepBack, StepFwd, Loop, Split, Eye, Volume, Mute, Plus, ChevDown } from './Icons';

export function Viewer() {
  const params = useEditor((s) => s.params);
  const lutsVersion = useEditor((s) => s.lutsVersion);
  const split = useEditor((s) => s.split);
  const bypass = useEditor((s) => s.bypass);
  const canvas = useEditor((s) => s.project.canvas);
  const empty = useEditor((s) => s.project.clips.length === 0);
  const preparing = useEditor((s) => s.preparing);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const aspect = canvas.w / canvas.h;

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

  // Fit the frame into the stage at the canvas aspect ratio.
  useLayoutEffect(() => {
    const el = stageRef.current!;
    const fit = () => {
      const W = el.clientWidth - 32, H = el.clientHeight - 32;
      const w = Math.min(W, H * aspect);
      setBox({ w: Math.max(0, w), h: Math.max(0, w / aspect) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect]);

  const dragSplit = (e: React.PointerEvent) => {
    e.stopPropagation();
    const rect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
    const move = (ev: PointerEvent) => editor.set({ split: Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className="viewer">
      <div className="stage" ref={stageRef}>
        <div className="frame" style={{ width: box.w, height: box.h, visibility: empty ? 'hidden' : 'visible' }}>
          <canvas ref={canvasRef} />
          <LayerHandles scale={box.w / canvas.w} />
          {split !== null && (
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
      </div>
      <Transport />
    </div>
  );
}

/** Selection box with move / scale / rotate handles for the selected layer. */
function LayerHandles({ scale }: { scale: number }) {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const selection = useEditor((s) => s.selection);
  const time = useEditor((s) => s.time);
  const [guides, setGuides] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });

  const visible = visibleAt(project, time);
  const selected = visible.filter((c) => selection.includes(c.id));
  const toCanvas = (e: { clientX: number; clientY: number }, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };

  const startMove = (e: React.PointerEvent, clip: Clip, frame: HTMLElement) => {
    const start = toCanvas(e, frame);
    const orig = { x: clip.x, y: clip.y };
    const { w, h } = project.canvas;
    let moved = false;
    pushHistory();
    const move = (ev: PointerEvent) => {
      const p = toCanvas(ev, frame);
      let x = orig.x + (p.x - start.x) / w;
      let y = orig.y + (p.y - start.y) / h;
      const snapX = Math.abs(x - 0.5) < 8 / scale / w, snapY = Math.abs(y - 0.5) < 8 / scale / h;
      if (snapX) x = 0.5;
      if (snapY) y = 0.5;
      setGuides({ x: snapX, y: snapY });
      moved = true;
      updateProject((q) => ({ ...q, clips: q.clips.map((c) => (c.id === clip.id ? { ...c, x, y } : c)) }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuides({ x: false, y: false });
      if (!moved) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onFrameDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const frame = e.currentTarget as HTMLElement;
    const p = toCanvas(e, frame);
    const hit = [...visible].reverse().find((c) => hitBox(clipBox(c, project.canvas, media), p.x, p.y));
    if (!hit) { editor.set({ selection: [] }); return; }
    if (!selection.includes(hit.id)) select([hit.id]);
    startMove(e, hit, frame);
  };

  const startHandle = (e: React.PointerEvent, clip: Clip, mode: 'scale' | 'rotate') => {
    e.stopPropagation();
    const frame = (e.currentTarget as HTMLElement).closest('.handles') as HTMLElement;
    const b = clipBox(clip, project.canvas, media);
    const p0 = toCanvas(e, frame);
    const d0 = Math.hypot(p0.x - b.cx, p0.y - b.cy) || 1;
    const a0 = Math.atan2(p0.y - b.cy, p0.x - b.cx);
    const orig = { scale: clip.scale, rotation: clip.rotation };
    pushHistory();
    let moved = false;
    const move = (ev: PointerEvent) => {
      const p = toCanvas(ev, frame);
      moved = true;
      let patch: Partial<Clip>;
      if (mode === 'scale') {
        const s = Math.max(1, Math.min(1000, orig.scale * (Math.hypot(p.x - b.cx, p.y - b.cy) / d0)));
        patch = { scale: Math.round(s * 10) / 10 };
      } else {
        let r = orig.rotation + ((Math.atan2(p.y - b.cy, p.x - b.cx) - a0) * 180) / Math.PI;
        r = ((r + 540) % 360) - 180;
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        else if (Math.abs(r) < 3) r = 0;
        patch = { rotation: Math.round(r * 10) / 10 };
      }
      updateProject((q) => ({ ...q, clips: q.clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c)) }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!moved) dropHistory();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const openText = (c: Clip) => {
    if (c.kind !== 'text') return;
    select([c.id], true);
    setTimeout(() => (document.getElementById('text-content') as HTMLTextAreaElement | null)?.select(), 30);
  };

  return (
    <div className="handles" onPointerDown={onFrameDown}>
      {guides.x && <i className="guide v" />}
      {guides.y && <i className="guide h" />}
      {selected.map((c) => {
        const b = clipBox(c, project.canvas, media);
        return (
          <div
            key={c.id}
            className="sel-box"
            style={{ left: (b.cx - b.w / 2) * scale, top: (b.cy - b.h / 2) * scale, width: b.w * scale, height: b.h * scale, transform: `rotate(${b.rot}deg)` }}
            onDoubleClick={() => openText(c)}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((k) => (
              <span key={k} className={'h-scale ' + k} onPointerDown={(e) => startHandle(e, c, 'scale')} />
            ))}
            <span className="h-rotate" onPointerDown={(e) => startHandle(e, c, 'rotate')} title="Rotate (Shift snaps to 15°)" />
          </div>
        );
      })}
    </div>
  );
}

function EmptyState() {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="empty">
      <button className="btn primary lg" onClick={() => input.current?.click()}><Plus /> Import media</button>
      <p>or drop videos, photos, music and LUTs anywhere</p>
      <input ref={input} type="file" multiple accept="video/*,image/*,audio/*,.mov,.mkv,.cube" hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </div>
  );
}

function Transport() {
  const time = useEditor((s) => s.time);
  const playing = useEditor((s) => s.playing);
  const looping = useEditor((s) => s.loop);
  const split = useEditor((s) => s.split);
  const bypass = useEditor((s) => s.bypass);
  const muted = useEditor((s) => s.previewMuted);
  const fps = useEditor((s) => s.project.canvas.fps);
  const duration = useEditor((s) => projectDuration(s.project));

  return (
    <div className="transport">
      <div className="transport-side">
        <span className="timecode">{fmtTime(time, fps)}</span>
        <span className="timecode dim">/ {fmtTime(duration, fps)}</span>
      </div>
      <div className="transport-center">
        <button className="icon-btn" onClick={() => stepFrames(-1)} title="Previous frame (←)"><StepBack /></button>
        <button className="icon-btn play" onClick={togglePlay} title="Play / Pause (Space)">{playing ? <Pause /> : <Play />}</button>
        <button className="icon-btn" onClick={() => stepFrames(1)} title="Next frame (→)"><StepFwd /></button>
      </div>
      <div className="transport-side right">
        <RatioMenu />
        <span className="tl-sep" />
        <button className={'icon-btn' + (looping ? ' on' : '')} onClick={() => editor.set({ loop: !looping })} title="Loop (L)"><Loop /></button>
        <button className={'icon-btn' + (muted ? ' on' : '')} onClick={() => editor.set({ previewMuted: !muted })} title="Mute preview (M)">{muted ? <Mute /> : <Volume />}</button>
        <button className={'icon-btn' + (split !== null ? ' on' : '')} onClick={() => editor.set({ split: split === null ? 0.5 : null })} title="Before / After split (C)"><Split /></button>
        <button
          className={'icon-btn' + (bypass ? ' on' : '')}
          onPointerDown={() => editor.set({ bypass: true })}
          onPointerUp={() => editor.set({ bypass: false })}
          onPointerLeave={() => bypass && editor.set({ bypass: false })}
          title="Hold to see original (\)"
        ><Eye /></button>
      </div>
    </div>
  );
}

/** Quick canvas aspect ratio picker under the player. */
function RatioMenu() {
  const canvas = useEditor((s) => s.project.canvas);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const aspect = aspectOf(canvas);
  const pick = (a: string) => {
    setProject((p) => ({ ...p, canvas: { ...p.canvas, ...canvasFor(a, Math.min(p.canvas.w, p.canvas.h)), auto: false } }), 'canvas');
    setOpen(false);
  };
  return (
    <div className="ratio-menu" ref={ref}>
      <button className="btn ghost sm" onClick={() => setOpen(!open)} title="Canvas aspect ratio">
        {aspect ?? `${canvas.w}×${canvas.h}`}{canvas.auto ? ' · auto' : ''} <ChevDown width={12} height={12} />
      </button>
      {open && (
        <div className="menu">
          <div className="menu-title">Aspect ratio</div>
          {ASPECT_PRESETS.map((a) => (
            <button key={a.value} className={'menu-item' + (aspect === a.value ? ' on' : '')} onClick={() => pick(a.value)}>
              <span className="menu-shape"><AspectShape value={a.value} /></span>
              <span>{a.label}</span>
              <span className="dim">{a.hint}</span>
            </button>
          ))}
          <button className="menu-item foot" onClick={() => { editor.set({ selection: [], rightTab: 'clip' }); setOpen(false); }}>
            <span />
            <span className="dim" style={{ gridColumn: 'span 2' }}>Size, frame rate, background…</span>
          </button>
        </div>
      )}
    </div>
  );
}
