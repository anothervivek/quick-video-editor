// Person segmentation for export: the exporter calls the registered segmenter
// with each decoded source frame (RGBA, top row first) of a clip with
// removeBg and uploads the result as texture 'matte:'+clipId. The mask must be
// RGBA w*h*4 with red = keep. Registered by the AI module (lib/ai/segment.ts).

export type Segmenter = (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array | null>;

export let exportSegmenter: Segmenter | null = null;

export function setExportSegmenter(fn: Segmenter | null) {
  exportSegmenter = fn;
}
