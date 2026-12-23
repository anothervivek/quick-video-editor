// Audio edits started from the timeline's right-click menu and the mixer.

import { createStore, useStore } from '../store';
import { editor, setProject, toast } from '../editor';
import { select } from '../actions';
import { extractClipAudio } from '../library-actions';
import { AudioRole, Clip, clipDur } from '../project';
import { audioOf, setAudio } from './fx';
import { hasSound } from './mix';
import { loudness } from './analysis';

// ---------------------------------------------------------------- view state (mixer, lane height)

interface AudioView { mixer: boolean; tall: boolean }
const VIEW_KEY = 'qve.audio.view';
const saved = (() => { try { return JSON.parse(localStorage.getItem(VIEW_KEY) || '{}'); } catch { return {}; } })();
export const audioView = createStore<AudioView>({ mixer: !!saved.mixer, tall: !!saved.tall });
audioView.subscribe(() => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(audioView.get())); } catch { /* full */ } });
export const useAudioView = <U>(sel: (s: AudioView) => U) => useStore(audioView, sel);
export const toggleMixer = () => audioView.set((s) => ({ mixer: !s.mixer }));
export const toggleTall = () => audioView.set((s) => ({ tall: !s.tall }));

// ---------------------------------------------------------------- clips

/** The clips among `ids` that can make sound. */
export function soundClips(ids = editor.get().selection): Clip[] {
  const p = editor.get().project;
  return p.clips.filter((c) => ids.includes(c.id) && hasSound(c));
}

/** Set (or change by) the clip gain in dB. */
export function setGain(ids: string[], db: number, mode: 'set' | 'adjust' = 'set') {
  setAudio(ids, (a) => ({ ...a, gain: Math.max(-60, Math.min(24, +(mode === 'set' ? db : a.gain + db).toFixed(1))) }));
}

/** Turn on leveling to a loudness (LUFS) or peak (dBFS) target. */
export function normalizeClips(ids: string[], mode: 'loudness' | 'peak', target: number) {
  setAudio(ids, (a) => ({ ...a, normalize: true, normMode: mode, ...(mode === 'loudness' ? { lufs: target } : { peak: target }) }));
  const p = editor.get().project;
  for (const c of p.clips) if (ids.includes(c.id)) loudness.get(c);
  toast(mode === 'loudness' ? `Leveling to ${target} LUFS…` : `Leveling peaks to ${target} dB…`);
}

export function toggleMute(ids: string[]) {
  const clips = soundClips(ids);
  const mute = !clips.every((c) => audioOf(c).mute);
  setAudio(clips.map((c) => c.id), (a) => ({ ...a, mute }));
}

export function setRole(ids: string[], role: AudioRole) {
  setAudio(ids, (a) => ({ ...a, role, duck: role === 'music' || role === 'ambience' ? a.duck : { ...a.duck, on: false } }));
}

/** Fade presets: seconds in and/or out (0 removes). */
export function setFades(ids: string[], fadeIn: number | null, fadeOut: number | null) {
  setProject((p) => ({
    ...p,
    clips: p.clips.map((c) => {
      if (!ids.includes(c.id)) return c;
      const max = clipDur(c) / 2;
      return { ...c, ...(fadeIn !== null ? { fadeIn: Math.min(max, fadeIn) } : {}), ...(fadeOut !== null ? { fadeOut: Math.min(max, fadeOut) } : {}) };
    }),
  }));
}

export async function detachAudio(id: string) {
  await extractClipAudio(id);
}

/** Link an audio clip to a video clip so it moves and trims with it. */
export function linkAudio(ids: string[]) {
  const p = editor.get().project;
  const sel = p.clips.filter((c) => ids.includes(c.id));
  const video = sel.find((c) => c.kind === 'video');
  const audios = sel.filter((c) => c.kind === 'audio');
  if (!video || !audios.length) return toast('Select a video clip and an audio clip to link them');
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (audios.some((a) => a.id === c.id) ? { ...c, linkedTo: video.id } : c)) }));
  toast(`Linked ${audios.length} audio clip${audios.length > 1 ? 's' : ''} to the video`);
}

export function unlinkAudio(ids: string[]) {
  const p = editor.get().project;
  const set = new Set(ids);
  // Unlinking from either side: the audio clip itself, or the video it follows.
  const n = p.clips.filter((c) => c.linkedTo && (set.has(c.id) || set.has(c.linkedTo))).length;
  if (!n) return;
  setProject((q) => ({ ...q, clips: q.clips.map((c) => (c.linkedTo && (set.has(c.id) || set.has(c.linkedTo)) && c.kind === 'audio' ? { ...c, linkedTo: undefined } : c)) }));
  toast('Unlinked');
}

/** Select the clip and show its Audio tab. */
export function openAudioTools(id: string) {
  const c = editor.get().project.clips.find((x) => x.id === id);
  if (!c) return;
  try { localStorage.setItem('qve.inspector.sub.' + c.kind, 'audio'); } catch { /* full */ }
  select([id], true);
  editor.set({ rightTab: 'clip' });
  window.dispatchEvent(new CustomEvent('qve:inspector-sub', { detail: 'audio' }));
}
