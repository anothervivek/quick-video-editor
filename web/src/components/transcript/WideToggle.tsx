import { useRef } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { editor, useEditor } from '../../lib/editor';

export const WIDE = 600;

/** Widen the left panel for reading (transcript) or watching angles (multicam), and back. */
export function WideToggle() {
  const leftW = useEditor((s) => s.leftW);
  const narrow = useRef(leftW < WIDE ? leftW : 320);
  const wide = leftW >= WIDE;
  const toggle = () => {
    if (wide) editor.set({ leftW: Math.min(narrow.current, WIDE - 1) });
    else { narrow.current = leftW; editor.set({ leftW: Math.max(WIDE, Math.round(window.innerWidth * 0.42)) }); }
  };
  return (
    <button className="icon-btn" title={wide ? 'Narrow panel' : 'Wide panel'} onClick={toggle}>
      {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
    </button>
  );
}
