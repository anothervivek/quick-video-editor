// Small decoded frames of a video clip for analysis (auto reframe, motion
// tracking, object cutout follow). Uses GET /api/frames (server/frames.js):
// raw RGBA, top row first, frame i = source time from + i/fps. No DOM, so it
// also runs inside workers.

export interface FrameRequest {
  media: string;
  from: number; // source seconds
  dur: number;
  fps: number;
  w: number;
  h: number;
  stab?: string | null; // read the stabilized copy (level)
}

export function framesUrl(r: FrameRequest): string {
  const q: Record<string, string> = {
    media: r.media, from: r.from.toFixed(4), dur: Math.max(1 / r.fps, r.dur).toFixed(4), fps: String(r.fps), w: String(r.w), h: String(r.h),
  };
  if (r.stab && r.stab !== 'off') q.stab = r.stab;
  return '/api/frames?' + new URLSearchParams(q).toString();
}

/** Analysis size: longest side `long` px (even numbers), never above the source. */
export function analysisSize(srcW: number, srcH: number, long: number) {
  const k = Math.min(1, long / Math.max(srcW, srcH, 1));
  const even = (n: number) => Math.max(2, Math.round((n * k) / 2) * 2);
  return { w: even(srcW), h: even(srcH) };
}

/**
 * Stream the frames of a request: `onFrame(index, rgba)` gets each whole frame
 * (the buffer is reused: copy what you keep). Resolves with the frame count.
 * Abort with `signal`.
 */
export async function readFrames(r: FrameRequest, onFrame: (i: number, rgba: Uint8Array) => void | Promise<void>, signal?: AbortSignal): Promise<number> {
  const res = await fetch(framesUrl(r), { signal });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Couldn't read video frames (${res.status})`);
  }
  const reader = res.body.getReader();
  const size = r.w * r.h * 4;
  const frame = new Uint8Array(size);
  let fill = 0;
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    let o = 0;
    while (o < value.length) {
      const take = Math.min(size - fill, value.length - o);
      frame.set(value.subarray(o, o + take), fill);
      fill += take;
      o += take;
      if (fill === size) {
        await onFrame(n++, frame);
        fill = 0;
      }
    }
  }
  return n;
}

/** Luma (0..255) of an RGBA frame. */
export function toGray(rgba: Uint8Array, w: number, h: number, out = new Uint8Array(w * h)): Uint8Array {
  for (let i = 0, j = 0; i < w * h; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return out;
}
