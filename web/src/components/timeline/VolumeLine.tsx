import { useRef, useState } from 'react';
import { dropHistory, labelNext, pushHistory, updateProject } from '../../lib/editor';
import { keyframeValue } from '../../lib/anim';
import { Clip, Keyframe, clipDur } from '../../lib/project';

// The volume line drawn on the selected clip (rubber band): drag the line to
// change the level, ⌥-click or double-click it to add a point, drag points to
// shape it, double-click a point to remove it. Writes the clip's volume
// keyframes (kf.volume), which the preview and the export already follow.

const MAX = 200; // % (same range as the Volume slider)
const TOP = 5, BOTTOM = 3; // px kept clear above and below the line
const clampV = (v: number) => Math.max(0, Math.min(MAX, v));
const fmt = (v: number) => (v <= 0.5 ? 'Muted' : `${Math.round(v)}%`);

function write(id: string, f: (c: Clip) => Partial<Clip>) {
  updateProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...f(c) } : c)) }));
}
const withKeys = (c: Clip, keys: Keyframe[] | null): Partial<Clip> => {
  const kf = { ...c.kf };
  if (keys && keys.length) kf.volume = keys; else delete kf.volume;
  return { kf };
};

export function VolumeLine({ clip, pps, height }: { clip: Clip; pps: number; height: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [live, setLive] = useState<{ x: number; y: number; v: number } | null>(null);
  const dur = clipDur(clip);
  const w = dur * pps;
  const H = Math.max(8, height - TOP - BOTTOM);
  const keys = clip.kf?.volume ?? [];
  const y = (v: number) => TOP + (1 - clampV(v) / MAX) * H;
  const vAt = (py: number) => clampV((1 - (py - TOP) / H) * MAX);
  const valueAt = (t: number) => (keys.length ? keyframeValue(keys, t) : clip.volume);

  // The path: flat before the first point and after the last, eased between (sampled).
  let d = '';
  if (!keys.length) d = `M0 ${y(clip.volume)} H${w}`;
  else {
    const pts: [number, number][] = [[0, keys[0].v]];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i], nx = keys[i + 1];
      pts.push([k.t, k.v]);
      if (nx && k.ease !== 'linear') for (let s = 1; s < 8; s++) { const t = k.t + ((nx.t - k.t) * s) / 8; pts.push([t, keyframeValue(keys, t)]); }
    }
    pts.push([dur, keys[keys.length - 1].v]);
    d = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${(t * pps).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  }

  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { t: Math.max(0, Math.min(dur, (e.clientX - r.left) / pps)), py: e.clientY - r.top, px: e.clientX - r.left };
  };

  const drag = (e: React.PointerEvent, label: string, onMove: (dx: number, dy: number, ev: PointerEvent) => number) => {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    labelNext(label);
    pushHistory();
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 2) return;
      moved = true;
      const v = onMove(ev.clientX - x0, ev.clientY - y0, ev);
      const l = local(ev);
      setLive({ x: l.px, y: y(v), v });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!moved) dropHistory();
      setLive(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const addPoint = (e: React.MouseEvent) => {
    e.stopPropagation();
    const { t } = local(e);
    const base: Keyframe[] = keys.length ? keys : [];
    const k: Keyframe = { t: +t.toFixed(3), v: Math.round(valueAt(t)), ease: 'linear' };
    labelNext('Add volume point');
    pushHistory();
    write(clip.id, (c) => withKeys(c, [...base.filter((x) => Math.abs(x.t - k.t) > 0.01), k].sort((a, b) => a.t - b.t)));
  };

  const onLine = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (e.altKey) { addPoint(e); e.preventDefault(); return; }
    const v0 = clip.volume, k0 = keys;
    drag(e, 'Volume', (_dx, dy) => {
      const dv = (-dy / H) * MAX;
      if (!k0.length) { const v = Math.round(clampV(v0 + dv)); write(clip.id, () => ({ volume: v })); return v; }
      write(clip.id, (c) => withKeys(c, k0.map((k) => ({ ...k, v: Math.round(clampV(k.v + dv)) }))));
      return clampV(k0[0].v + dv);
    });
  };

  const onPoint = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0) return;
    const k0 = keys, start = k0[i];
    const lo = i > 0 ? k0[i - 1].t + 0.02 : 0, hi = i < k0.length - 1 ? k0[i + 1].t - 0.02 : dur;
    drag(e, 'Move volume point', (dx, dy, ev) => {
      const t = ev.shiftKey ? start.t : Math.max(lo, Math.min(hi, start.t + dx / pps));
      const v = Math.round(clampV(start.v + (-dy / H) * MAX));
      write(clip.id, (c) => withKeys(c, k0.map((k, j) => (j === i ? { ...k, t: +t.toFixed(3), v } : k))));
      return v;
    });
  };

  const removePoint = (e: React.MouseEvent, i: number) => {
    e.stopPropagation();
    const k = keys[i];
    labelNext('Remove volume point');
    pushHistory();
    // The last point goes: its level becomes the clip's volume.
    write(clip.id, (c) => (keys.length === 1 ? { ...withKeys(c, null), volume: k.v } : withKeys(c, keys.filter((_, j) => j !== i))));
  };

  return (
    <svg ref={ref} className="tlx-vol" width={w} height={height}>
      <line className="tlx-vol-ref" x1={0} x2={w} y1={y(100)} y2={y(100)} />
      <path className="tlx-vol-line" d={d} />
      <path className="tlx-vol-hit" d={d} onPointerDown={onLine} onDoubleClick={addPoint}>
        <title>{`Volume ${fmt(valueAt(0))} · drag to change · ⌥-click or double-click to add a point`}</title>
      </path>
      {keys.map((k, i) => (
        <circle key={i} className="tlx-vol-pt" cx={k.t * pps} cy={y(k.v)} r={4} onPointerDown={(e) => onPoint(e, i)} onDoubleClick={(e) => removePoint(e, i)}>
          <title>{`${fmt(k.v)} · drag to move (⇧ keeps the time) · double-click to remove`}</title>
        </circle>
      ))}
      {live && <text className="tlx-vol-val" x={Math.min(w - 4, Math.max(4, live.x))} y={Math.max(11, live.y - 7)}>{fmt(live.v)}</text>}
    </svg>
  );
}
