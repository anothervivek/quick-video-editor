import { useLayoutEffect, useRef } from 'react';
import { editor } from '../../lib/editor';
import { dragging } from './gesture';

/**
 * The playhead: the line over the tracks and, with `knob`, its handle in the ruler
 * (that row is sticky and sits above the line). It moves up to 120 times a second,
 * so it is placed directly, without React.
 */
export function Playhead({ pps, head = 0, knob, reveal }: { pps: number; head?: number; knob?: boolean; reveal?: (x: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(editor.get().time);
  useLayoutEffect(() => {
    const place = () => {
      const t = editor.get().time, x = head + t * pps;
      ref.current!.style.transform = `translateX(${x}px)`;
      if (t !== seen.current) { seen.current = t; if (!dragging()) reveal?.(x); }
    };
    place();
    return editor.subscribe(place, new Set(['time']));
  }, [pps, head, reveal]);
  return <div ref={ref} className={knob ? 'tl-ph-knob' : 'tl-playhead'} style={{ left: 0 }} />;
}
