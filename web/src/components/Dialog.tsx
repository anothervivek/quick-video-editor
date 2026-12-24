import { ReactNode, useRef } from 'react';
import { X } from 'lucide-react';
import { useDialog } from './focus';

interface DialogProps {
  /** What a screen reader calls it. */
  label: string;
  className?: string;
  /** Escape, a press outside, the close button. Left out for a question that must be answered. */
  onClose?: () => void;
  /** Enter, when no button or field inside uses it. */
  onEnter?: () => void;
  alert?: boolean;
  testid?: string;
  children: ReactNode;
}

/** The window every dialog sits in: backdrop, focus, Escape, Enter and a press outside. */
export function Dialog({ label, className, onClose, onEnter, alert, testid, children }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div
        ref={ref}
        className={'modal' + (className ? ' ' + className : '')}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        data-testid={testid}
        onKeyDown={onEnter && ((e) => {
          if (e.key !== 'Enter' || e.repeat || e.defaultPrevented || (e.target as HTMLElement).closest('button, a, select, textarea')) return;
          e.preventDefault();
          onEnter();
        })}
      >
        {children}
      </div>
    </div>
  );
}

export const CloseButton = ({ onClick }: { onClick: () => void }) => (
  <button className="icon-btn" onClick={onClick} title="Close (Esc)" aria-label="Close"><X size={16} /></button>
);
