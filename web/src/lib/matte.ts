// Hook for "remove background" during export. The AI module registers a
// segmenter; the exporter calls it with each decoded source frame (RGBA, top
// row first) and uploads the returned mask (RGBA or single channel scaled to
// RGBA, red = keep) as the clip's matte texture.

export type Segmenter = (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array | null>;

export let exportSegmenter: Segmenter | null = null;

export function setExportSegmenter(fn: Segmenter | null) {
  exportSegmenter = fn;
}
