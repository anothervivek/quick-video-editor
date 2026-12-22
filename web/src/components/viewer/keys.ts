import { useEffect } from 'react';
import { editor } from '../../lib/editor';
import { shuttleBack, shuttleForward, shuttleStop } from './shuttle';
import { startCrop } from './CropOverlay';
import { saveFrame } from './snapshot';
import { setOverlay, view } from './viewState';

const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement;
  return (el.tagName === 'INPUT' && !['range', 'checkbox'].includes((el as HTMLInputElement).type)) || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
};

/**
 * Player shortcuts (the rest live in App.tsx):
 *   F full screen · J / K / L shuttle · ⇧L loop · G grid · ⇧⌘C crop · ⇧⌘E save frame
 */
export function useViewerKeys(toggleFullscreen: () => void) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const s = editor.get();
      if (s.exportOpen || s.helpOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && e.shiftKey && key === 'c') { e.preventDefault(); e.stopImmediatePropagation(); startCrop(); return; }
      if (mod && e.shiftKey && key === 'e') { e.preventDefault(); e.stopImmediatePropagation(); saveFrame(); return; }
      if (mod || e.altKey) return;
      switch (key) {
        case 'f': e.preventDefault(); toggleFullscreen(); break;
        case 'j': e.preventDefault(); shuttleBack(); break;
        case 'k': e.preventDefault(); shuttleStop(); break;
        case 'l':
          e.preventDefault();
          e.stopImmediatePropagation();
          if (e.shiftKey) editor.set((st) => ({ loop: !st.loop }));
          else shuttleForward();
          break;
        case 'g': {
          e.preventDefault();
          const v = view.get();
          setOverlay('grid', !(v.grid || v.safe));
          if (v.safe) setOverlay('safe', false);
          break;
        }
      }
    };
    // Capture phase so these win over the general shortcuts in App.tsx.
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [toggleFullscreen]);
}
