// Hook for "remove background" during export. The AI module registers a
// segmenter; the exporter calls it with each decoded source frame (RGBA, top
// row first) and uploads the returned mask (RGBA, red = keep, top row first, at
// the model's size) as the clip's matte texture. The renderer refines its edges
// against the full-size frame, exactly as in the preview.

export type Segmenter = (rgba: Uint8Array, w: number, h: number) => Promise<{ mask: Uint8Array; w: number; h: number } | null>;

export let exportSegmenter: Segmenter | null = null;

export function setExportSegmenter(fn: Segmenter | null) {
  exportSegmenter = fn;
}
