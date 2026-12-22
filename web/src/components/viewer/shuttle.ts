// J / K / L shuttle. L plays, K stops, J plays backwards by stepping the
// playhead back in real time (press J again for 2× and 4×).

import { editor } from '../../lib/editor';
import * as engine from '../../lib/engine';
import { seek } from '../../lib/actions';

let raf = 0;
let rate = 0;
let last = 0;

export const reversing = () => rate > 0;

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const t = editor.get().time - dt * rate;
  seek(Math.max(0, t));
  if (t <= 0) { stopReverse(); return; }
  raf = requestAnimationFrame(frame);
}

export function stopReverse() {
  cancelAnimationFrame(raf);
  raf = 0;
  rate = 0;
}

export function shuttleBack() {
  engine.pause();
  rate = rate ? Math.min(4, rate * 2) : 1;
  if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
}

export function shuttleStop() {
  stopReverse();
  engine.pause();
}

export function shuttleForward() {
  stopReverse();
  if (!engine.isPlaying()) engine.play();
}

// Anything else that starts playback ends a reverse shuttle.
editor.subscribe(() => { if (rate && editor.get().playing) stopReverse(); });
