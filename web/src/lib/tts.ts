// Text to speech: the voices built into macOS, spoken by the server (`say`)
// into an .m4a in the media folder, then placed on an audio track under the text.

import type { MediaItem } from './api';
import { editor, refreshMedia, setProject, toast } from './editor';
import { addMedia, select } from './actions';
import { clipEnd, collides } from './project';

export interface Voice { id: string; name: string; lang: string; sample?: string }

let voiceList: Promise<Voice[]> | null = null;

export function ttsVoices(): Promise<Voice[]> {
  if (!voiceList) {
    voiceList = fetch('/api/tts/voices')
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok || !Array.isArray(body)) throw new Error(body?.error || 'Voices are not available');
        const seen = new Set<string>();
        return (body as Voice[])
          .map((v) => ({ ...v, id: v.id ?? v.name, lang: (v.lang || '').replace('-', '_') }))
          .filter((v) => !seen.has(v.id) && !!seen.add(v.id));
      })
      .catch((e) => { voiceList = null; throw e; });
  }
  return voiceList;
}

export async function ttsGenerate(text: string, voice: string, rate: number): Promise<MediaItem> {
  const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, rate }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Speech failed (${res.status})`);
  return body as MediaItem;
}

// ---------------------------------------------------------------- names

const CHARACTER = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph)\b/;
/** Novelty voices (singing, robots, whispers) are listed after the natural ones. */
export const isCharacterVoice = (v: Voice) => CHARACTER.test(v.name);
/** "Daniel (English (UK))" -> "Daniel". */
export const voiceLabel = (v: Voice) => v.name.replace(/\s*\(.*\)\s*$/, '') || v.name;

// ---------------------------------------------------------------- languages

const names = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'language' }) : null;
const regions = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

export const langBase = (lang: string) => lang.split(/[_-]/)[0].toLowerCase();

export function languageName(base: string): string {
  try { return names?.of(base) ?? base; } catch { return base; }
}

export function regionName(lang: string): string {
  const r = lang.split(/[_-]/)[1];
  if (!r) return '';
  try { return regions?.of(r.toUpperCase()) ?? r; } catch { return r; }
}

/** Languages present in the voice list, sorted by name. */
export function languages(voices: Voice[]): { value: string; label: string }[] {
  const seen = new Set(voices.map((v) => langBase(v.lang)));
  return [...seen].map((b) => ({ value: b, label: languageName(b) })).sort((a, b) => a.label.localeCompare(b.label));
}

// ---------------------------------------------------------------- settings (remembered between sessions)

export interface TtsPrefs { lang: string; voice: string; rate: number; fit: boolean }
const PREFS_KEY = 'qve.tts';
export const DEFAULT_RATE = 175; // words per minute, macOS default

export function loadPrefs(): TtsPrefs {
  const base = langBase(navigator.language || 'en');
  try { return { lang: base, voice: '', rate: DEFAULT_RATE, fit: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; }
  catch { return { lang: base, voice: '', rate: DEFAULT_RATE, fit: true }; }
}
export function savePrefs(p: TtsPrefs) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}

/** The voice to use for a language: the remembered one, else a natural-sounding default. */
export function pickVoice(voices: Voice[], lang: string, wanted: string): Voice | undefined {
  const region = (navigator.language || '').split('-')[1]?.toUpperCase();
  const local = (v: Voice) => (region && v.lang.toUpperCase().endsWith('_' + region) ? 0 : 1);
  const inLang = voices.filter((v) => langBase(v.lang) === lang).sort((a, b) => local(a) - local(b));
  return inLang.find((v) => v.id === wanted)
    ?? inLang.find((v) => /^(Samantha|Daniel|Karen|Moira|Thomas|Anna|Amélie|Alice|Mónica|Paulina|Kyoko|Tingting|Lekha|Rishi)\b/.test(v.name))
    ?? inLang[0];
}

// ---------------------------------------------------------------- preview (no file)

let player: HTMLAudioElement | null = null;
let playerUrl = '';

/** Speak a short sample (the text, or the voice's own sample) without adding anything to the library. */
export async function previewVoice(v: Voice, rate: number, text?: string): Promise<HTMLAudioElement> {
  stopPreview();
  const res = await fetch('/api/tts/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text?.trim() || v.sample || '', voice: v.id, rate }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Preview failed');
  playerUrl = URL.createObjectURL(await res.blob());
  player = new Audio(playerUrl);
  await player.play();
  return player;
}

export function stopPreview() {
  player?.pause();
  player = null;
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  playerUrl = '';
}

// ---------------------------------------------------------------- generate

/**
 * Speak a text clip and put the speech on an audio track at the clip's start.
 * With `fit`, the text clip's duration changes to match the speech.
 */
export async function speakTextClip(clipId: string, voice: string, rate: number, fit: boolean): Promise<MediaItem | null> {
  const clip = editor.get().project.clips.find((c) => c.id === clipId);
  if (!clip?.text) return null;
  const text = clip.text.content.trim();
  if (!text) { toast('Type some text first'); return null; }
  const item = await ttsGenerate(text, voice, rate);
  const items = await refreshMedia();
  const media = items.find((m) => m.name === item.name) ?? item;
  addMedia(media, { track: null, start: clip.start });
  if (fit && media.duration > 0) {
    const now = editor.get().project.clips.find((c) => c.id === clipId);
    if (now) {
      const dur = Math.round(media.duration * 100) / 100;
      const blocked = collides(editor.get().project, now.track, now.start, now.start + dur, new Set([now.id]));
      if (blocked) toast('The speech is longer than the space for this text; its length was kept');
      else if (Math.abs(clipEnd(now) - (now.start + dur)) > 0.01) {
        setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, out: c.in + dur } : c)) }));
      }
    }
  }
  select([clipId], true);
  toast(`Added speech (${media.duration.toFixed(1)} s)`);
  return media;
}
