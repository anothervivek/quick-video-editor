import { editor, updateProject, useEditor } from '../../lib/editor';
import type { Clip, Mask } from '../../lib/project';
import { Pt, boxAt, fromLocal, rotate, toLocal, valuesAt, writeProps } from './geometry';
import { canvasPoint, dragGesture } from './gesture';
import { keys } from '../../lib/platform';
import { modHeld } from '../../lib/keymap';

type Mode = 'move' | 'w' | 'h' | 'wh' | 'rot' | 'feather';

/** Gap between the mask's bottom edge and the feather arrow at feather 0, screen px. */
const FEATHER_GAP = 16;

/**
 * Mask outline with handles: drag the center to move it, the edge/corner dots
 * to size it, the top knob to rotate it and the arrow below to feather it.
 * Mask values are layer-local (fractions of the layer box), so everything goes
 * through the layer box at the playhead.
 */
export function MaskHandles({ clip, scale }: { clip: Clip; scale: number }) {
  const canvas = useEditor((s) => s.project.canvas);
  const media = useEditor((s) => s.media);
  const time = useEditor((s) => s.time);

  const B = boxAt(clip, time, canvas, media);
  const m = valuesAt(clip, time).mask;
  const shape = m.shape;
  const C = fromLocal(B, { x: m.cx, y: m.cy });
  // The shader turns the layer-local offset by +rot into mask space, so on screen the mask turns by -rot.
  const angle = B.rot - m.rot;
  const line = shape === 'linear';
  const band = shape === 'mirror';
  const hx = line || band ? Math.hypot(B.w, B.h) / 2 : (m.w * B.w) / 2;
  const hy = line ? 0 : (m.h * B.h) / 2;
  const featherPx = (m.feather / 100) * Math.min(B.w, B.h) * 0.25;
  const sized = !line && !band;

  const start = (e: React.PointerEvent, mode: Mode) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const el = (e.currentTarget as HTMLElement).closest('.handles')!;
    const t = editor.get().time;
    const fps = canvas.fps || 30;
    const p0 = canvasPoint(e, el, scale);
    const grab = { x: C.x - p0.x, y: C.y - p0.y };
    const write = (vals: Record<string, number>) =>
      updateProject((q) => ({ ...q, clips: q.clips.map((c) => (c.id === clip.id ? writeProps(clip, t, fps, vals) : c)) }));
    const local = (p: Pt) => rotate(p.x - C.x, p.y - C.y, -angle); // pointer in mask space, canvas px
    dragGesture((ev) => {
      const p = canvasPoint(ev, el, scale);
      const v = local(p);
      const vals: Record<string, number> = {};
      if (mode === 'move') {
        const q = toLocal(B, { x: p.x + grab.x, y: p.y + grab.y });
        vals['mask.cx'] = q.x;
        vals['mask.cy'] = q.y;
        // Snap the mask's center to the layer's center lines.
        if (!modHeld(ev)) {
          if (Math.abs(q.x - 0.5) * B.w < 6 / scale) vals['mask.cx'] = 0.5;
          if (Math.abs(q.y - 0.5) * B.h < 6 / scale) vals['mask.cy'] = 0.5;
        }
      }
      if (mode === 'w' || mode === 'wh') vals['mask.w'] = clamp((2 * Math.abs(v.x)) / B.w, 0.02, 4);
      if (mode === 'h' || mode === 'wh') vals['mask.h'] = clamp((2 * Math.abs(v.y)) / B.h, 0.02, 4);
      if (mode === 'wh' && ev.shiftKey) {
        // Shift keeps the mask's proportions.
        const k = Math.max((2 * Math.abs(v.x)) / (m.w * B.w), (2 * Math.abs(v.y)) / (m.h * B.h));
        vals['mask.w'] = clamp(m.w * k, 0.02, 4);
        vals['mask.h'] = clamp(m.h * k, 0.02, 4);
      }
      if (mode === 'rot') {
        // The knob sits straight "up" in mask space.
        const theta = (Math.atan2(p.y - C.y, p.x - C.x) * 180) / Math.PI;
        let r = B.rot - (theta + 90);
        r = ((r + 540) % 360) - 180;
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        else for (const k of [-180, -90, 0, 90, 180]) if (Math.abs(r - k) < 3) r = k;
        vals['mask.rot'] = Math.round(r * 10) / 10;
      }
      if (mode === 'feather') {
        const px = v.y - hy - FEATHER_GAP / scale;
        vals['mask.feather'] = Math.round(clamp((px / (Math.min(B.w, B.h) * 0.25)) * 100, 0, 100));
      }
      write(vals);
    });
  };

  const W = hx * 2 * scale, H = hy * 2 * scale;
  const fy = H + FEATHER_GAP + featherPx * scale; // feather arrow, px below the mask's top edge
  return (
    <div
      className={'mask-frame ' + shape}
      style={{ left: C.x * scale - W / 2, top: C.y * scale - H / 2, width: W, height: H, transform: `rotate(${angle}deg)` }}
    >
      <MaskOutline shape={shape} w={W} h={H} round={m.round} feather={featherPx * scale} />
      <span className="mh-center" onPointerDown={(e) => start(e, 'move')} title={keys('Drag to move the mask (⌘ turns off snapping)')} />
      {sized && <span className="mh-dot e" onPointerDown={(e) => start(e, 'w')} title="Width" />}
      {(sized || band) && <span className="mh-dot s" onPointerDown={(e) => start(e, 'h')} title={band ? 'Band height' : 'Height'} />}
      {sized && <span className="mh-dot se" onPointerDown={(e) => start(e, 'wh')} title="Size (Shift keeps proportions)" />}
      <span className="mh-rot" style={{ top: -26 }} onPointerDown={(e) => start(e, 'rot')} title="Rotate the mask (Shift snaps to 15°)" />
      <span className="mh-feather" style={{ top: fy }} onPointerDown={(e) => start(e, 'feather')} title={`Feather ${Math.round(m.feather)}: drag down to soften the edge`}>
        <svg width="12" height="14" viewBox="0 0 12 14"><path d="M6 1v10M2 7l4 5 4-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
    </div>
  );
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Dashed outline of the mask shape, in a w×h box (screen px). */
function MaskOutline({ shape, w, h, round, feather }: { shape: Mask['shape']; w: number; h: number; round: number; feather: number }) {
  const s = Math.min(w, h) / 2;
  const cx = w / 2, cy = h / 2;
  let d = '';
  if (shape === 'linear') d = `M0 ${cy}H${w}`;
  else if (shape === 'mirror') d = `M0 0H${w}M0 ${h}H${w}`;
  else if (shape === 'star') {
    const pts: string[] = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? s * 0.45 : s;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      pts.push(`${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`);
    }
    d = `M${pts.join('L')}Z`;
  } else if (shape === 'heart') {
    // Matches the shader's heart: tip ~0.6 s below the center, lobes ~0.55 s above.
    const k = s * 1.1;
    const X = (x: number) => cx + x * k, Y = (y: number) => cy - (y - 0.55) * k;
    d = `M${X(0)} ${Y(0)}C${X(-0.25)} ${Y(0.25)} ${X(-0.72)} ${Y(0.55)} ${X(-0.6)} ${Y(0.85)}`
      + `C${X(-0.5)} ${Y(1.12)} ${X(-0.1)} ${Y(1.15)} ${X(0)} ${Y(0.86)}`
      + `C${X(0.1)} ${Y(1.15)} ${X(0.5)} ${Y(1.12)} ${X(0.6)} ${Y(0.85)}`
      + `C${X(0.72)} ${Y(0.55)} ${X(0.25)} ${Y(0.25)} ${X(0)} ${Y(0)}Z`;
  }
  const pad = 2;
  return (
    <svg className="mask-outline" width={w + pad * 2} height={h + pad * 2} style={{ left: -pad, top: -pad }}>
      <g transform={`translate(${pad} ${pad})`}>
        {shape === 'circle' && <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2} />}
        {shape === 'rect' && <rect x={0} y={0} width={w} height={h} rx={(round / 100) * s} />}
        {d && <path d={d} />}
        {feather > 2 && shape === 'circle' && <ellipse className="soft" cx={cx} cy={cy} rx={w / 2 + feather} ry={h / 2 + feather} />}
        {feather > 2 && shape === 'rect' && <rect className="soft" x={-feather} y={-feather} width={w + feather * 2} height={h + feather * 2} rx={(round / 100) * s + feather} />}
      </g>
    </svg>
  );
}
