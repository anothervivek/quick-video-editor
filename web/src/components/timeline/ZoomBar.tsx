import { useEffect, useRef, useState } from 'react';
import { editor, useEditor } from '../../lib/editor';
import { ClipKind, clipDur } from '../../lib/project';
import { fmtTime } from '../Controls';
import { drag as startDrag } from './gesture';

const COLORS: Record<ClipKind, string> = { video: '#3d8bd9', image: '#3d8bd9', audio: '#2fae74', text: '#a774ff', sticker: '#a774ff', effect: '#d9973d', shader: '#d9973d', model: '#d9973d', compound: '#5a6b80' };

/**
 * The timeline's scrollbar, stretchable: drag its ends to zoom (the other end
 * stays put), the middle to scroll, click the track to jump there, double-click
 * to fit. Behind it, a mini-map of the whole edit with the playhead and markers.
 */
export function ZoomBar({ pps, contentW, laneW, scrollRef, minPps, maxPps, onZoom, onFit }: {
  pps: number; contentW: number; laneW: number; scrollRef: React.RefObject<HTMLDivElement>; minPps: number; maxPps: number;
  onZoom: (pps: number, leftTime: number) => void; onFit: () => void;
}) {
  const project = useEditor((s) => s.project);
  const barRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const [scroll, setScroll] = useState(0);
  const [barW, setBarW] = useState(0);
  const [mode, setMode] = useState<null | 'move' | 'l' | 'r'>(null);
  useEffect(() => {
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar) return;
    let raf = 0;
    const on = () => { raf ||= requestAnimationFrame(() => { raf = 0; setScroll(el.scrollLeft); }); };
    el.addEventListener('scroll', on, { passive: true });
    const ro = new ResizeObserver(() => setBarW(bar.clientWidth));
    ro.observe(bar);
    setScroll(el.scrollLeft);
    return () => { el.removeEventListener('scroll', on); ro.disconnect(); cancelAnimationFrame(raf); };
  }, []);

  const total = Math.max(0.001, contentW / pps); // seconds the scroll area spans
  const t0 = scroll / pps;
  const span = laneW / pps;
  const toX = (t: number) => (t / total) * barW;
  const width = Math.max(28, Math.min(barW, toX(span)));
  const fitsAll = span >= total - 1e-6;

  // One canvas for the mini-map: an edit can have hundreds of clips.
  useEffect(() => {
    const cv = mapRef.current;
    if (!cv || !barW) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), H = 12;
    cv.width = Math.round(barW * dpr);
    cv.height = H * dpr;
    const ctx = cv.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const rows = Math.max(1, Math.min(4, project.tracks.length)), rh = H / rows;
    const rowOf = new Map(project.tracks.map((t, i) => [t.id, Math.min(rows - 1, i)]));
    for (const c of project.clips) {
      ctx.fillStyle = COLORS[c.kind];
      const w = Math.max(1, toX(clipDur(c)));
      ctx.fillRect(toX(c.start), (rowOf.get(c.track) ?? 0) * rh, w > 3 ? w - 1 : w, rh > 4 ? rh - 1 : rh);
    }
    for (const m of project.markers) { ctx.fillStyle = '#ffd23f'; ctx.fillRect(toX(m.t) - 1, 0, 2, H); }
  }, [project.clips, project.tracks, project.markers, barW, total]);

  // The playhead moves many times a second: no React for it.
  useEffect(() => {
    const place = () => { if (headRef.current) headRef.current.style.transform = `translateX(${toX(editor.get().time)}px)`; };
    place();
    return editor.subscribe(place, new Set(['time']));
  }, [barW, total]);

  const begin = (e: React.PointerEvent, how: 'move' | 'l' | 'r') => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar) return;
    const rect = bar.getBoundingClientRect();
    const S0 = total, a0 = el.scrollLeft / pps, b0 = a0 + span, sl0 = el.scrollLeft, x0 = e.clientX, pps0 = editor.get().pps;
    const minSpan = laneW / maxPps, maxSpan = laneW / minPps;
    setMode(how);
    startDrag(e, {
      move: ({ x }) => {
        const t = Math.max(0, Math.min(S0, ((x - rect.left) / rect.width) * S0));
        if (how === 'move') el.scrollLeft = sl0 + (x - x0) * (contentW / rect.width);
        else if (how === 'r') onZoom(laneW / (Math.min(a0 + maxSpan, Math.max(t, a0 + minSpan)) - a0), a0);
        else {
          const a = Math.max(0, Math.max(b0 - maxSpan, Math.min(t, b0 - minSpan)));
          onZoom(laneW / (b0 - a), a);
        }
      },
      end: ({ cancelled }) => {
        setMode(null);
        if (!cancelled) return;
        if (how !== 'move') onZoom(pps, a0);
        if (pps0 === null) onFit();
        el.scrollLeft = sl0;
      },
    });
  };
  const jump = (e: React.PointerEvent) => {
    const el = scrollRef.current, bar = barRef.current;
    if (!el || !bar || e.button !== 0) return;
    const r = bar.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * total;
    el.scrollTo({ left: Math.max(0, (t - span / 2) * pps), behavior: 'smooth' });
  };

  return (
    <div className="tl-zoombar">
      <div className="tl-zoombar-head" title="Drag the ends of the bar to zoom">
        <span className="dim small">{fitsAll ? 'Whole edit' : `${fmtTime(t0)}–${fmtTime(t0 + span)}`}</span>
      </div>
      <div className={'tl-zoombar-track' + (mode ? ' dragging' : '')} ref={barRef} onPointerDown={jump} data-testid="zoombar">
        <div className="tl-zoombar-map">
          <canvas ref={mapRef} className="tlx-minimap" />
          <i ref={headRef} className="zb-playhead" />
        </div>
        <div
          className={'tl-zoombar-thumb' + (mode ? ' on' : '')}
          style={{ left: Math.max(0, Math.min(barW - width, toX(t0))), width }}
          onPointerDown={(e) => begin(e, 'move')}
          onDoubleClick={(e) => { e.stopPropagation(); onFit(); }}
          title="Drag to scroll · drag the ends to zoom · double-click to fit"
        >
          <span className="zb-grip l" onPointerDown={(e) => begin(e, 'l')} />
          <span className="zb-grip r" onPointerDown={(e) => begin(e, 'r')} />
        </div>
      </div>
    </div>
  );
}
