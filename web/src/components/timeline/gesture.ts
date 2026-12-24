// Every drag on the timeline goes through here, so they all behave the same:
// Escape puts things back, letting go outside the window (or losing the pointer)
// ends the drag, holding still at an edge keeps scrolling, moves are handled once
// per frame, and shortcuts wait until the drag is over.

import { Project, tidyProject } from '../../lib/project';
import { dropHistory, editor, labelNext, pushHistory, updateProject } from '../../lib/editor';
import { pauseShortcuts } from '../../lib/keymap';

/** Where the pointer is; `ev` has the held keys. */
export interface DragPoint { x: number; y: number; ev: PointerEvent }

export interface DragOptions {
  /** Pixels to move before the drag starts (a smaller move is a click). */
  threshold?: number;
  /** The pointer moved, or the view scrolled under it. */
  move: (p: DragPoint) => void;
  /** Ended: `moved` false means it was a click, `cancelled` that it must be undone. */
  end?: (r: { moved: boolean; cancelled: boolean }) => void;
  /** Scrolls this area while the pointer is at its edges; `scrolled` hears about it before `move`. */
  scroll?: { el: HTMLElement; left: number; scrolled: () => void; vertical?: boolean };
}

const EDGE = 32; // px from an edge where scrolling starts
const MAX_SPEED = 26; // px per frame at 60 Hz

let active: ((cancelled: boolean) => void) | null = null;
export const dragging = () => active !== null;

export function drag(e: { clientX: number; clientY: number; button: number; nativeEvent: PointerEvent }, o: DragOptions) {
  active?.(true); // a second button can't start another drag on top
  const x0 = e.clientX, y0 = e.clientY;
  const mask = [1, 4, 2][e.button] ?? 1; // `buttons` bit of the button that started it
  const threshold = o.threshold ?? 0;
  let last: PointerEvent = e.nativeEvent;
  let moved = false;
  let raf = 0;
  let prev = 0;
  const box = o.scroll?.el.getBoundingClientRect();

  /** How fast to scroll for a pointer at v between the edges lo and hi. */
  const speed = (v: number, lo: number, hi: number) => {
    const d = v < lo + EDGE ? v - (lo + EDGE) : v > hi - EDGE ? v - (hi - EDGE) : 0;
    return Math.sign(d) * MAX_SPEED * Math.min(1, Math.abs(d) / (EDGE * 2)) ** 1.5;
  };
  const frame = (now: number) => {
    raf = 0;
    if (o.scroll && box) {
      const { el, left, vertical } = o.scroll;
      const k = Math.min(3, prev ? (now - prev) / (1000 / 60) : 1);
      const vx = speed(last.clientX, box.left + left, box.right) * k;
      const vy = vertical ? speed(last.clientY, box.top + EDGE, box.bottom) * k : 0;
      if (vx || vy) {
        const l = el.scrollLeft, t = el.scrollTop;
        if (vx) el.scrollLeft = l + vx;
        if (vy) el.scrollTop = t + vy;
        // Keep going while there is somewhere to go.
        if (el.scrollLeft !== l || el.scrollTop !== t) { o.scroll.scrolled(); raf = requestAnimationFrame(frame); }
      }
      prev = raf ? now : 0;
    }
    o.move({ x: last.clientX, y: last.clientY, ev: last });
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== last.pointerId) return;
    // The button was let go where we couldn't see it (over another window, or a dialog).
    if (!(ev.buttons & mask)) { finish(false); return; }
    last = ev;
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < threshold) return;
    moved = true;
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== last.pointerId) return;
    if (moved) last = ev;
    finish(false);
  };
  const onCancel = () => finish(false);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    finish(true);
  };
  const finish = (cancelled: boolean) => {
    cancelAnimationFrame(raf);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onCancel);
    window.removeEventListener('keydown', onKey, true);
    active = null;
    pauseShortcuts(false);
    if (moved && !cancelled) o.move({ x: last.clientX, y: last.clientY, ev: last }); // the last move may still wait for its frame
    o.end?.({ moved, cancelled });
  };
  active = finish;
  pauseShortcuts(true);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onCancel);
  window.addEventListener('keydown', onKey, true);
}

/**
 * A drag that changes the edit: `edit` builds the whole project from the one the
 * drag started with (null: no change yet). One undo step, recorded only if the
 * drag changed something; `drop` can finish the edit when the pointer is let go.
 */
export function dragEdit(e: Parameters<typeof drag>[0], o: Omit<DragOptions, 'move' | 'end'> & {
  label?: string;
  edit: (p: DragPoint, p0: Project) => Project | null;
  drop?: (p0: Project) => Project;
  end?: DragOptions['end'];
}) {
  const p0 = editor.get().project;
  let pushed = false;
  let now = p0;
  drag(e, {
    ...o,
    move: (pt) => {
      const p = o.edit(pt, p0);
      if (!p || p === now) return;
      if (!pushed) { if (o.label) labelNext(o.label); pushHistory(); pushed = true; }
      now = p;
      updateProject(() => p);
    },
    end: (r) => {
      const p = r.cancelled || !pushed ? p0 : tidyProject(o.drop ? o.drop(p0) : now);
      if (pushed) {
        const same = p === p0 || sameEdit(p0, p);
        updateProject(() => (same ? p0 : p));
        if (same) dropHistory();
      }
      o.end?.(r);
    },
  });
}

/** Did a drag end where it began? (The clips are new objects with the same values.) */
function sameEdit(a: Project, b: Project): boolean {
  return a.tracks === b.tracks && a.compounds === b.compounds && a.clips.length === b.clips.length
    && (a.markers === b.markers || (a.markers.length === b.markers.length && a.markers.every((m, i) => m === b.markers[i] || (m.id === b.markers[i].id && m.t === b.markers[i].t))))
    && a.clips.every((c, i) => {
      const d = b.clips[i];
      if (c === d) return true;
      const ks = new Set([...Object.keys(c), ...Object.keys(d)]) as Set<keyof typeof c>;
      for (const k of ks) {
        const u = c[k], v = d[k];
        if (u === v || (typeof u === 'number' && typeof v === 'number' && Math.abs(u - v) < 1e-9)) continue;
        if (u && v && typeof u === 'object' && JSON.stringify(u) === JSON.stringify(v)) continue;
        return false;
      }
      return true;
    });
}
