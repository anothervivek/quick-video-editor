import { dropHistory, pushHistory } from '../../lib/editor';
import type { Pt } from './geometry';

/** Pointer position in canvas px, given the element that covers the frame and the display scale. */
export function canvasPoint(e: { clientX: number; clientY: number }, el: Element, scale: number): Pt {
  const r = el.getBoundingClientRect();
  return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
}

/**
 * Run a drag as one undo step: `move` is called with each pointer event and
 * returns nothing; if it never runs, the undo step is dropped.
 */
export function dragGesture(move: (ev: PointerEvent) => void, end?: () => void) {
  pushHistory();
  let moved = false;
  const onMove = (ev: PointerEvent) => { moved = true; move(ev); };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (!moved) dropHistory();
    end?.();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}
