// Hook for AI mattes ("remove background" and object cutout) during export.
// The AI module registers a segmenter; the exporter calls it with each decoded
// source frame (RGBA, top row first) of a clip that needs a matte, plus the
// clip and its local time, and uploads the returned mask (RGBA, red = keep, top
// row first, at the model's size) as the clip's matte texture. The renderer
// refines its edges against the full-size frame, exactly as in the preview.

import type { Clip } from './project';

/** `rgba` is null when the frame is only on the graphics card: allowed once matteReady says so. */
export type Segmenter = (rgba: Uint8Array | null, w: number, h: number, clip?: Clip, local?: number) => Promise<{ mask: Uint8Array; w: number; h: number } | null>;

export let exportSegmenter: Segmenter | null = null;

export function setExportSegmenter(fn: Segmenter | null) {
  exportSegmenter = fn;
}

/** Is the clip's cutout finished and in the cache (lib/ai/bake.ts)? Then an export doesn't need the frame's pixels for it. */
export let matteReady: (c: Clip) => boolean = () => false;
export const setMatteReady = (fn: typeof matteReady) => { matteReady = fn; };

/** Does the clip have an active object cutout (at least one "keep" click)? */
export const cutoutOn = (c: Clip) => !!c.cutout?.on && c.cutout.points.some((p) => p.add) && (c.kind === 'video' || c.kind === 'image');

/** Does the clip need an AI matte (person background removal or object cutout)? Not with a matte file of its own. */
export const needsMatte = (c: Clip) => !c.matteMedia && (!!c.removeBg || cutoutOn(c));
