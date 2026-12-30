// The beat grid while editing: whether edits snap to it, where its beats are,
// and working the tempo out from the song.

import { createStore } from '../store';
import { setProject } from '../editor';
import type { Project } from '../project';
import { beatsOf, musicFor } from '../audio/beats';
import { Beat, beatsIn, gridFrom } from './beats';

const KEY = 'qve.beatSnap';
const saved = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
export const beatView = createStore<{ snap: boolean }>({ snap: saved() });
export function setBeatSnap(snap: boolean) {
  beatView.set({ snap });
  try { localStorage.setItem(KEY, snap ? '1' : '0'); } catch { /* private mode */ }
}

/** Beats between two timeline times that edits snap to (none when that is off). */
export function snapBeats(p: Project, from: number, to: number): number[] {
  const b = p.canvas.beat;
  return b && beatView.get().snap ? beatsIn(b, from, to).map((x) => x.t) : [];
}

export function setBeatGrid(beat: Beat | null) {
  setProject((p) => {
    const { beat: _, ...canvas } = p.canvas;
    return { ...p, canvas: beat ? { ...canvas, beat } : canvas };
  }, 'beat-grid');
}

/** Tempo and first beat of the music on the timeline. Throws a readable error when there is none. */
export async function beatFromSong(p: Project, selection: string[]): Promise<Beat> {
  const m = musicFor(p, p.clips.filter((c) => selection.includes(c.id)));
  if (!m) throw new Error('Put a song on the timeline first');
  const b = await beatsOf(m);
  const beat = gridFrom(b.times, b.bpm);
  if (!beat) throw new Error('No steady beat found in the music: type the tempo instead');
  return beat;
}
