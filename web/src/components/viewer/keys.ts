import { useEffect } from 'react';
import { editor } from '../../lib/editor';
import { registerActions } from '../../lib/keymap';
import { shuttleBack, shuttleForward, shuttleStop } from './shuttle';
import { startCrop } from './CropOverlay';
import { saveFrame } from './snapshot';
import { setOverlay, view } from './viewState';

/**
 * Player shortcuts (bindings in lib/keymap.ts; the rest are registered in App.tsx):
 * full screen, J / K / L shuttle, loop, grid, crop, save frame.
 */
export function useViewerKeys(toggleFullscreen: () => void) {
  useEffect(() => registerActions({
    crop: () => startCrop(),
    saveFrame: () => { saveFrame(); },
    fullscreen: () => toggleFullscreen(),
    shuttleBack: () => shuttleBack(),
    shuttleStop: () => shuttleStop(),
    shuttleFwd: () => shuttleForward(),
    loop: () => editor.set((st) => ({ loop: !st.loop })),
    grid: () => {
      const v = view.get();
      setOverlay('grid', !(v.grid || v.safe));
      if (v.safe) setOverlay('safe', false);
    },
  }), [toggleFullscreen]);
}
