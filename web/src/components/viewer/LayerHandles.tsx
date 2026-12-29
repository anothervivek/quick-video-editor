import { useState } from 'react';
import { editor, updateProject, useEditor } from '../../lib/editor';
import { select } from '../../lib/actions';
import { Clip, DEFAULT_MODEL, hitBox } from '../../lib/project';
import { anyKeyframed, boxAt, grabBoxAt, layersAt, snapBox, snapTargets, valuesAt, writeProps } from './geometry';
import { canvasPoint, dragGesture } from './gesture';
import { MaskHandles } from './MaskHandles';
import { modHeld } from '../../lib/keymap';

const patchClip = (id: string, fn: (c: Clip) => Clip) =>
  updateProject((q) => ({ ...q, clips: q.clips.map((c) => (c.id === id ? fn(c) : c)) }));

/** Selection box with move / scale / rotate handles that follows the drawn layer. Snaps while moving (hold ⌘ to move freely). */
export function LayerHandles({ scale }: { scale: number }) {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const selection = useEditor((s) => s.selection);
  const time = useEditor((s) => (s.selection.length ? s.time : 0)); // the box follows the layer; with nothing selected there is none
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [hud, setHud] = useState<string | null>(null);

  const { canvas } = project;
  const fps = canvas.fps || 30;
  const selected = selection.length ? layersAt(project, time).filter((c) => selection.includes(c.id)) : [];

  const startMove = (e: React.PointerEvent, clip: Clip, el: Element) => {
    const t = editor.get().time;
    const p0 = canvasPoint(e, el, scale);
    const rc = valuesAt(clip, t);
    const b0 = boxAt(clip, t, canvas, media);
    const targets = snapTargets(project, t, media, new Set([clip.id]));
    const thr = 7 / scale;
    dragGesture((ev) => {
      const p = canvasPoint(ev, el, scale);
      let dx = p.x - p0.x, dy = p.y - p0.y;
      if (!modHeld(ev)) {
        const s = snapBox({ ...b0, cx: b0.cx + dx, cy: b0.cy + dy }, targets.xs, targets.ys, thr);
        dx += s.dx;
        dy += s.dy;
        setGuides({ x: s.gx, y: s.gy });
      } else setGuides({ x: [], y: [] });
      const x = rc.x + dx / canvas.w, y = rc.y + dy / canvas.h;
      patchClip(clip.id, () => writeProps(clip, t, fps, { x, y }));
      setHud(`X ${Math.round(x * canvas.w)}  Y ${Math.round(y * canvas.h)}`);
    }, () => { setGuides({ x: [], y: [] }); setHud(null); });
  };

  /** Dragging a 3D model turns it: half a turn over the canvas' shorter side. */
  const startTurn = (e: React.PointerEvent, clip: Clip, el: Element) => {
    const t = editor.get().time, p0 = canvasPoint(e, el, scale), m = { ...DEFAULT_MODEL, ...valuesAt(clip, t).model };
    const k = 180 / Math.min(canvas.w, canvas.h), round = (v: number) => Math.round(v * 10) / 10;
    dragGesture((ev) => {
      const p = canvasPoint(ev, el, scale);
      let dx = p.x - p0.x, dy = p.y - p0.y;
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      const yaw = round(m.yaw + dx * k), pitch = round(m.pitch + dy * k);
      patchClip(clip.id, (c) => writeProps(c, t, fps, { 'model.yaw': yaw, 'model.pitch': pitch }));
      setHud(`Turn ${Math.round(yaw)}°  Tilt ${Math.round(pitch)}°`);
    }, () => setHud(null));
  };

  const onFrameDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const p = canvasPoint(e, el, scale);
    const now = editor.get().time;
    const inside = (c: Clip) => hitBox(grabBoxAt(c, now, canvas, media), p.x, p.y);
    // Keep dragging the selected layer even when another one is on top of it.
    const hit = selected.find(inside) ?? [...layersAt(project, now)].reverse().find(inside);
    if (!hit) { editor.set({ selection: [] }); return; }
    if (!selection.includes(hit.id)) select([hit.id]);
    if (hit.kind === 'model' && !e.altKey) startTurn(e, hit, el);
    else startMove(e, hit, el);
  };

  const startHandle = (e: React.PointerEvent, clip: Clip, mode: 'scale' | 'rotate') => {
    e.stopPropagation();
    const el = (e.currentTarget as HTMLElement).closest('.handles')!;
    const t = editor.get().time;
    const b = boxAt(clip, t, canvas, media);
    const rc = valuesAt(clip, t);
    const p0 = canvasPoint(e, el, scale);
    const d0 = Math.hypot(p0.x - b.cx, p0.y - b.cy) || 1;
    const a0 = Math.atan2(p0.y - b.cy, p0.x - b.cx);
    dragGesture((ev) => {
      const p = canvasPoint(ev, el, scale);
      if (mode === 'scale') {
        let s = Math.max(1, Math.min(1000, rc.scale * (Math.hypot(p.x - b.cx, p.y - b.cy) / d0)));
        if (!modHeld(ev) && Math.abs(s - 100) < 2) s = 100;
        s = Math.round(s * 10) / 10;
        patchClip(clip.id, () => writeProps(clip, t, fps, { scale: s }));
        setHud(`${Math.round(s)}%`);
      } else {
        let r = rc.rotation + ((Math.atan2(p.y - b.cy, p.x - b.cx) - a0) * 180) / Math.PI;
        r = ((r + 540) % 360) - 180;
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        else if (!modHeld(ev)) for (const k of [-180, -90, 0, 90, 180]) if (Math.abs(r - k) < 3) r = k;
        r = Math.round(r * 10) / 10;
        patchClip(clip.id, () => writeProps(clip, t, fps, { rotation: r }));
        setHud(`${Math.round(r)}°`);
      }
    }, () => setHud(null));
  };

  const openText = (c: Clip) => {
    if (c.kind !== 'text') return;
    select([c.id], true);
    setTimeout(() => (document.getElementById('text-content') as HTMLTextAreaElement | null)?.select(), 30);
  };

  const single = selected.length === 1 ? selected[0] : null;
  const maskOn = single && single.mask?.shape && single.mask.shape !== 'none';

  return (
    <div className="handles" onPointerDown={onFrameDown}>
      {guides.x.map((x) => <i key={'x' + x} className="guide v" style={{ left: x * scale }} />)}
      {guides.y.map((y) => <i key={'y' + y} className="guide h" style={{ top: y * scale }} />)}
      {selected.map((c) => {
        const b = boxAt(c, time, canvas, media);
        const keyed = anyKeyframed(c, ['x', 'y', 'scale', 'rotation']);
        return (
          <div
            key={c.id}
            className={'sel-box' + (maskOn ? ' quiet' : '')}
            style={{ left: (b.cx - b.w / 2) * scale, top: (b.cy - b.h / 2) * scale, width: b.w * scale, height: b.h * scale, transform: `rotate(${b.rot}deg)` }}
            onDoubleClick={() => openText(c)}
          >
            {keyed && <span className="sel-kf" title="This layer is animated with keyframes: moving it adds a keyframe at the playhead">◆</span>}
            {(['nw', 'ne', 'sw', 'se'] as const).map((k) => (
              <span key={k} className={'h-scale ' + k} onPointerDown={(e) => startHandle(e, c, 'scale')} />
            ))}
            <span className="h-rotate" onPointerDown={(e) => startHandle(e, c, 'rotate')} title="Rotate (Shift snaps to 15°)" />
          </div>
        );
      })}
      {maskOn && <MaskHandles clip={single} scale={scale} />}
      {hud && <div className="canvas-hud">{hud}</div>}
    </div>
  );
}
