// YouTube chapters from timeline markers: "00:00 Title" lines for a video's
// description. A marker's note is the chapter title.

import type { Marker } from './project';

export interface Chapter { t: number; title: string }

/** "0:00" style stamps (h:mm:ss over an hour), the format YouTube reads. */
export function stamp(t: number, long: boolean): string {
  const s = Math.max(0, Math.floor(t + 1e-6));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return long ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/**
 * Chapters for the part of the timeline from `from` to `to`. YouTube needs the
 * first chapter at 0:00, so an "Intro" is added when no marker sits at the start.
 */
export function chaptersFrom(markers: Marker[], from: number, to: number): Chapter[] {
  const inside = markers
    .filter((m) => m.t >= from - 1e-3 && m.t < to - 0.5)
    .sort((a, b) => a.t - b.t)
    .map((m, i) => ({ t: Math.max(0, m.t - from), title: m.note.trim().split('\n')[0] || `Chapter ${i + 1}` }));
  // Two markers in the same second would give the same stamp: keep the first.
  const out: Chapter[] = [];
  for (const c of inside) if (!out.length || Math.floor(c.t) > Math.floor(out[out.length - 1].t)) out.push(c);
  if (!out.length || Math.floor(out[0].t) > 0) out.unshift({ t: 0, title: 'Intro' });
  else out[0] = { ...out[0], t: 0 };
  return out;
}

export function chaptersText(chapters: Chapter[], duration: number): string {
  const long = duration >= 3600;
  return chapters.map((c) => `${stamp(c.t, long)} ${c.title}`).join('\n') + '\n';
}

/** What keeps YouTube from showing these chapters (it needs 3+, each at least 10 s), or null. */
export function chaptersProblem(chapters: Chapter[], duration: number): string | null {
  if (chapters.length < 3) return 'YouTube shows chapters when there are at least 3. Add markers (M) where each part starts.';
  for (let i = 0; i < chapters.length; i++) {
    const end = i + 1 < chapters.length ? chapters[i + 1].t : duration;
    if (end - chapters[i].t < 10) return `“${chapters[i].title}” is shorter than 10 seconds; YouTube needs every chapter to be at least 10 s.`;
  }
  return null;
}
