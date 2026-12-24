import { ReactNode, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { animate, onSourceChange, PH, PW, queueThumb } from '../../lib/library-preview';
import { dnd } from '../Timeline';
import './Library.css';

interface Props {
  name: string;
  /** Static thumbnail. */
  still: (out: HTMLCanvasElement) => void;
  /** Animated frame at t seconds since hover started. */
  frame: (t: number, out: HTMLCanvasElement) => void;
  onClick: (e: React.MouseEvent) => void;
  onDragStart: (e: React.DragEvent) => void;
  title?: string;
  on?: boolean;
  /** Extra hover action (top-left). */
  action?: ReactNode;
}

/** A library card whose picture comes alive on hover. */
export function PreviewCard({ name, still, frame, onClick, onDragStart, title, on, action }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);
  const [ready, setReady] = useState(false);

  // Static thumbnail (again when the sample picture changes).
  useEffect(() => {
    const draw = () => queueThumb(() => { if (canvas.current) { still(canvas.current); setReady(true); } });
    let cancel = draw();
    const off = onSourceChange(() => { cancel(); cancel = draw(); });
    return () => { cancel(); off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  useEffect(() => {
    if (!hover || !canvas.current) return;
    const out = canvas.current;
    const stop = animate((t) => frame(t, out));
    return () => { stop(); still(out); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hover]);

  return (
    <button
      className={'lib-card' + (on ? ' on' : '')}
      draggable
      onDragStart={onDragStart}
      onDragEnd={() => { dnd.item = null; }}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={title}
    >
      <div className={'lib-thumb' + (ready ? '' : ' loading')}>
        <canvas ref={canvas} width={PW} height={PH} />
        {action}
        <span className="lib-add" aria-hidden><Plus size={14} strokeWidth={2.4} /></span>
      </div>
      <span className="lib-name">{name}</span>
    </button>
  );
}
