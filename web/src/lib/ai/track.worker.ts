// Motion tracking worker: reads small frames of a video span from the server,
// then follows a box through them from an anchor frame, forward and backward
// (lib/ai/match.ts BoxTracker). Messages:
//   in   { url, w, h, anchor, box: {cx, cy, w, h} (analysis px), scale }
//   out  { type: 'progress', phase: 'read' | 'track', p } ... { type: 'done', steps } | { type: 'error', message }
// steps[i] = [cx, cy, s, score, lost] for frame i of the span.

import { BoxTracker, TrackBox } from './match';
import { toGray } from './frames';

interface Job { url: string; w: number; h: number; total: number; anchor: number; box: TrackBox; scale: boolean }

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<Job>) => {
  const { url, w, h, total, box, scale } = e.data;
  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Couldn't read video frames (${res.status})`);
    }
    // Read every frame (gray) first: tracking runs both ways from the anchor.
    const frames: Uint8Array[] = [];
    const reader = res.body.getReader();
    const size = w * h * 4;
    const buf = new Uint8Array(size);
    let fill = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let o = 0;
      while (o < value.length) {
        const take = Math.min(size - fill, value.length - o);
        buf.set(value.subarray(o, o + take), fill);
        fill += take; o += take;
        if (fill === size) {
          frames.push(toGray(buf, w, h));
          fill = 0;
          if (frames.length % 10 === 0) post({ type: 'progress', phase: 'read', p: Math.min(1, frames.length / total) });
        }
      }
    }
    const n = frames.length;
    if (!n) throw new Error('No frames to track');
    const a = Math.max(0, Math.min(n - 1, e.data.anchor));
    const steps: number[][] = new Array(n);
    steps[a] = [box.cx, box.cy, 1, 1, 0];
    const gray = (i: number) => ({ w, h, d: Float32Array.from(frames[i]) });
    let done = 0;
    for (const dir of [1, -1]) {
      const tr = new BoxTracker(gray(a), box, scale);
      for (let f = a + dir; f >= 0 && f < n; f += dir) {
        const r = tr.step(gray(f));
        steps[f] = [r.cx, r.cy, r.s, r.score, r.lost ? 1 : 0];
        if (++done % 10 === 0) post({ type: 'progress', phase: 'track', p: done / Math.max(1, n - 1) });
      }
    }
    post({ type: 'done', steps });
  } catch (err) {
    post({ type: 'error', message: (err as Error).message });
  }
};
