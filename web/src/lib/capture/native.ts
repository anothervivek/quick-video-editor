// What the recorder needs from the desktop app (server/recordings.js, through
// electron/main.mjs): screen / window sources, macOS privacy permissions.

export type Access = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';
export interface Permissions { desktop: boolean; screen: Access; camera: Access; microphone: Access }
export interface CaptureSource { id: string; name: string; kind: 'screen' | 'window'; thumb: string; icon: string; displayId?: string | null }
export type PrivacyPane = 'screen' | 'camera' | 'microphone';

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body as T;
}
const post = (url: string, body?: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

export const capturePermissions = () => fetch('/api/capture/permissions').then((r) => json<Permissions>(r));
/** Screens and windows to record (desktop app). Thumbnails are `thumb` px wide. */
export const captureSources = (thumb = 320) => fetch(`/api/capture/sources?thumb=${thumb}`).then((r) => json<CaptureSource[]>(r));
/** The next getDisplayMedia() call records this source (desktop app). */
export const selectSource = (id: string | null) => post('/api/capture/select', { id }).then((r) => json(r));
export const askAccess = (kind: 'camera' | 'microphone') => post('/api/capture/ask', { kind }).then((r) => json<{ granted: boolean }>(r));
/** Open System Settings › Privacy & Security at the right pane. */
export const openPrivacySettings = (pane: PrivacyPane) => post('/api/capture/open-settings', { pane }).then((r) => json(r));

/** Cameras and microphones (labels appear once access was granted). */
export async function listDevices(): Promise<{ cameras: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }> {
  const all = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  return { cameras: all.filter((d) => d.kind === 'videoinput'), mics: all.filter((d) => d.kind === 'audioinput') };
}

/** Is this error macOS (or the user) refusing access? */
export const isDenied = (err: unknown) => {
  const name = (err as DOMException)?.name;
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError';
};
