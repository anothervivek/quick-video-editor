// Client side of the on-device AI endpoints (server/captions.js, server/smart.js, server/models.js).

export interface Word { t0: number; t1: number; text: string }
export interface Segment { t0: number; t1: number; text: string; words: Word[] }

export interface CaptionJob {
  id: string;
  state: 'queued' | 'download' | 'running' | 'done' | 'error';
  progress: number;
  language: string | null;
  segments: Segment[];
  error: string | null;
  download?: { loaded: number; total: number };
}

export interface ModelInfo { ready: boolean; bytes: number; name: string; license: string }
export interface ModelStatus { whisper: ModelInfo; segmenter: ModelInfo }

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

const q = (o: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();

export const aiApi = {
  models: () => fetch('/api/ai/models').then((r) => json<ModelStatus>(r)),
  startCaptions: (body: { media: string; in: number; out: number; language?: string; task?: 'transcribe' | 'translate' }) =>
    fetch('/api/captions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => json<CaptionJob>(r)),
  captions: (id: string) => fetch(`/api/captions/${id}`).then((r) => json<CaptionJob>(r)),
  cancelCaptions: (id: string) => fetch(`/api/captions/${id}/cancel`, { method: 'POST' }).then((r) => json<CaptionJob>(r)),
  silences: (media: string, from: number, to: number, noise: number, min: number) =>
    fetch('/api/ai/silences?' + q({ media, in: from, out: to, noise, min })).then((r) => json<{ ranges: { t0: number; t1: number }[] }>(r)),
  scenes: (media: string, from: number, to: number, threshold: number) =>
    fetch('/api/ai/scenes?' + q({ media, in: from, out: to, threshold })).then((r) => json<{ cuts: number[] }>(r)),
  /** Mono float samples of a media range. */
  pcm: async (media: string, from: number, to: number, rate = 11025): Promise<Float32Array> => {
    const res = await fetch('/api/ai/pcm?' + q({ media, in: from, out: to, rate }));
    if (!res.ok) throw new Error(`Could not read the audio (${res.status})`);
    const buf = await res.arrayBuffer();
    return new Float32Array(buf, 0, Math.floor(buf.byteLength / 4));
  },
  segmenterModelUrl: '/api/ai/segmenter.tflite',
  mediapipeWasm: '/ai/mediapipe/wasm',
};

/** Run one captions job to the end, reporting progress. */
export async function transcribe(
  body: { media: string; in: number; out: number; language?: string; task?: 'transcribe' | 'translate' },
  onProgress: (job: CaptionJob) => void,
  signal?: { canceled: boolean },
): Promise<CaptionJob> {
  let job = await aiApi.startCaptions(body);
  onProgress(job);
  while (job.state !== 'done' && job.state !== 'error') {
    await new Promise((r) => setTimeout(r, 400));
    if (signal?.canceled) { await aiApi.cancelCaptions(job.id).catch(() => {}); throw new Error('Canceled'); }
    job = await aiApi.captions(job.id);
    onProgress(job);
  }
  if (job.state === 'error') throw new Error(job.error || 'Speech recognition failed');
  return job;
}
