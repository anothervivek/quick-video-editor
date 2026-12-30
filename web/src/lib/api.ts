import { shortLane } from './lanes';

export type MediaKind = 'video' | 'image' | 'audio' | 'model';

export interface MediaItem {
  name: string;
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  hasAudio: boolean;
  hdr: boolean;
  needsProxy: boolean;
  size: number;
  mtime?: number; // file modified time, ms
  triangles?: number; // 3D models
  error?: string;
}

export interface LutEntry {
  id: string;
  name: string;
  category: string;
  ext: string;
  mtime: number;
}

export interface Preset {
  name: string;
  params: unknown;
  mtime: number;
}

export interface StabStatus {
  state: 'none' | 'running' | 'done' | 'error';
  phase?: 'analyze' | 'render';
  progress: number;
  url?: string;
  error?: string | null;
}

export interface ExportJob {
  id: string;
  status: 'running' | 'done' | 'error' | 'canceled';
  progress: number;
  fileName: string;
  error: string | null;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  media: () => fetch('/api/media').then((r) => json<{ items: MediaItem[]; stripFrames: number }>(r)),
  prepare: (name: string) => post(`/api/media/${encodeURIComponent(name)}/prepare`).then((r) => json<{ url: string }>(r)),
  trashMedia: (name: string) => fetch(`/api/media/${encodeURIComponent(name)}`, { method: 'DELETE' }).then((r) => json(r)),
  thumbUrl: (name: string) => `/api/media/${encodeURIComponent(name)}/thumb`,
  filmstripUrl: (name: string) => `/api/media/${encodeURIComponent(name)}/filmstrip`,
  waveform: (name: string) => fetch(`/api/media/${encodeURIComponent(name)}/waveform`).then((r) => json<{ rate: number; peaks: number[] }>(r)),

  stabStatus: (name: string, level: string) => fetch(`/api/media/${encodeURIComponent(name)}/stabilize?level=${level}`).then((r) => json<StabStatus>(r)),
  stabStart: (name: string, level: string) => post(`/api/media/${encodeURIComponent(name)}/stabilize?level=${level}`).then((r) => json<StabStatus>(r)),

  revStatus: (name: string) => fetch(`/api/media/${encodeURIComponent(name)}/reverse`).then((r) => json<StabStatus>(r)),
  revStart: (name: string) => post(`/api/media/${encodeURIComponent(name)}/reverse`).then((r) => json<StabStatus>(r)),
  /** 48 kHz stereo float samples of [a, b) of a file's sound (`copy`: of one of its processed copies), as the export reads them. */
  sound: (name: string, a: number, b: number, copy?: string, signal?: AbortSignal) => fetch(`/api/media/${encodeURIComponent(name)}/sound?a=${a}&b=${b}${copy ? `&copy=${encodeURIComponent(copy)}` : ''}`, { signal }),
  afxStatus: (name: string, q: string) => fetch(`/api/media/${encodeURIComponent(name)}/afx?${q}`).then((r) => json<StabStatus>(r)),
  afxStart: (name: string, q: string) => post(`/api/media/${encodeURIComponent(name)}/afx?${q}`).then((r) => json<StabStatus>(r)),

  /** Frame-input export (the client renders every frame). */
  renderExport: async (body: unknown) => post(await shortLane() + '/api/render-export', body).then((r) => json<ExportJob>(r)),
  // As a Blob: Chromium sends one 5 to 10 times as fast as the same bytes in an array. It is a copy, so `data` can be used again.
  exportFrames: async (id: string, data: Uint8Array) =>
    fetch(`${await shortLane()}/api/render-export/${id}/frames`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Blob([data as unknown as BlobPart]) }).then((r) => json<{ ok: boolean }>(r)),
  finishExport: async (id: string) => post(`${await shortLane()}/api/render-export/${id}/finish`).then((r) => json<ExportJob>(r)),
  framesUrl: (q: Record<string, string | number>) => '/api/frames?' + new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)])).toString(),

  session: () => fetch('/api/session').then((r) => json<unknown>(r)),
  saveSession: (body: unknown, keepalive = false) => fetch('/api/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive }),

  luts: () => fetch('/api/luts').then((r) => json<LutEntry[]>(r)),
  lutFile: (id: string) => fetch('/luts/' + id.split('/').map(encodeURIComponent).join('/')),

  presets: () => fetch('/api/presets').then((r) => json<Preset[]>(r)),
  savePreset: (name: string, params: unknown) =>
    fetch(`/api/presets/${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }).then((r) => json(r)),
  deletePreset: (name: string) => fetch(`/api/presets/${encodeURIComponent(name)}`, { method: 'DELETE' }).then((r) => json(r)),

  startExport: (body: unknown) => post('/api/export', body).then((r) => json<ExportJob>(r)),
  job: async (id: string) => fetch(`${await shortLane()}/api/export/${id}`).then((r) => json<ExportJob>(r)),
  cancel: async (id: string) => post(`${await shortLane()}/api/export/${id}/cancel`).then((r) => json<ExportJob>(r)),
  saveLut: (name: string, ext: 'cube' | 'png', body: Blob | string) =>
    fetch(`/api/export-lut?name=${encodeURIComponent(name)}&ext=${ext}`, { method: 'POST', body }).then((r) => json<{ fileName: string }>(r)),

  reveal: (folder: 'luts' | 'media' | 'exports' | 'presets', file?: string) => post('/api/reveal', { folder, file }),
};

/** Upload with progress (fetch has no upload progress). */
export function uploadFile(url: string, file: File, onProgress: (p: number) => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = JSON.parse(xhr.responseText || '{}');
      xhr.status < 300 ? resolve(body) : reject(new Error(body.error || 'Upload failed'));
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(file);
  });
}
