import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './Timeline.css';

export interface Anchor { x: number; y: number; w?: number; h?: number }

/** Anchor from an element (below it, or above when there's no room). */
export const anchorOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/**
 * A floating panel next to an anchor, in a portal so the timeline's scroll
 * box doesn't clip it. Closes on Escape or a press outside.
 */
export function Popover({ anchor, onClose, children, className = '', placement = 'auto' }: {
  anchor: Anchor; onClose: () => void; children: ReactNode; className?: string; placement?: 'auto' | 'point';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const aw = anchor.w ?? 0, ah = anchor.h ?? 0;
    let left = placement === 'point' ? anchor.x : anchor.x + aw / 2 - w / 2;
    let top = placement === 'point' ? anchor.y : anchor.y - h - 6;
    if (placement !== 'point' && top < 8) top = anchor.y + ah + 6; // no room above: go below
    if (placement === 'point' && top + h > vh - 8) top = Math.max(8, anchor.y - h);
    left = Math.min(Math.max(8, left), vw - w - 8);
    top = Math.min(Math.max(8, top), vh - h - 8);
    setPos({ left, top });
  }, [anchor.x, anchor.y, anchor.w, anchor.h, placement]);

  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); } };
    const t = window.setTimeout(() => window.addEventListener('pointerdown', down, true));
    window.addEventListener('keydown', key, true);
    return () => { clearTimeout(t); window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className={'tlx-pop ' + className}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}
