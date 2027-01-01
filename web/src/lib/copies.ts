// Copies an export needs before it can start: reversed, steadied and with in-between frames. They are made in the
// background while editing; an export asks for the ones that are missing and waits for them.

import { editor } from './editor';
import { fxRequest } from './audiofx';
import { Clip } from './project';
import { ensureReverse, revOf } from './reverse';
import { ensureStab, retryStab, stabOf } from './stabilize';
import { ensureSmooth, holdSmooth, retrySmooth, smoothOf } from './ai/smooth';
import { ensureBaked, holdBakes, keyOf, lookUp, matteCopy, retryBake } from './ai/bake';

type Kind = 'reversed' | 'steadied' | 'smooth' | 'cutout';
interface Copy { clip: Clip; kind: Kind; state: string; progress: number; error?: string | null }

/**
 * The copies these clips play. `sound`: clips that are only heard. The server turns their sound around by itself,
 * but audio effects are worked out from the reversed copy (audio files have none).
 */
export function copiesOf(shown: Clip[], sound: Clip[] = []): Copy[] {
  const s = editor.get(), out: Copy[] = [], seen = new Set<string>();
  const add = (clip: Clip, kind: Kind, st: { state: string; progress: number; error?: string | null } | null, id = '') => {
    const key = `${kind}|${clip.media}|${id}`;
    if (!st || seen.has(key)) return;
    seen.add(key);
    out.push({ clip, kind, state: st.state, progress: st.progress, error: st.error });
  };
  const back = (c: Clip) => { if (c.kind === 'video' || c.kind === 'audio') add(c, 'reversed', revOf(c, s.rev)); };
  for (const c of sound) { const m = c.reverse ? s.media.find((x) => x.name === c.media) : undefined; if (m?.kind === 'video' && fxRequest(c, m.duration)) back(c); }
  for (const c of shown) { back(c); add(c, 'steadied', stabOf(c, s.stab), c.stabilize); add(c, 'smooth', smoothOf(c), c.id); const cut = matteCopy(c); if (cut) add(c, 'cutout', cut, keyOf(c)); }
  return out;
}

const WHERE: Record<Kind, string> = {
  reversed: 'The reversed copy', steadied: 'The steadied copy', smooth: 'The in-between frames', cutout: 'The cutout',
};
const HELP: Record<Kind, string> = {
  reversed: 'Try again, or play the clip forwards.', steadied: 'Try again, or turn stabilizing off.',
  smooth: 'Try again, or turn smooth slow motion off, in the clip\'s Speed tab.',
  cutout: 'Try again, or turn it off in the clip\'s Cutout tab.',
};

/** Resolves when all copies are there. Fails when one can't be made: an export must not quietly show or play something else. */
export async function copiesReady(shown: Clip[], sound: Clip[], report: (p: number, label: string) => void, signal?: AbortSignal) {
  await lookUp(shown);
  if (!copiesOf(shown, sound).some((x) => x.state !== 'done')) return;
  // One that failed before gets another try.
  for (const { clip: c, kind, state } of copiesOf(shown, sound)) {
    if (state !== 'error') continue;
    if (kind === 'reversed') editor.set((s) => ({ rev: Object.fromEntries(Object.entries(s.rev).filter(([k]) => k !== c.media)) }));
    else if (kind === 'steadied') retryStab(c); else if (kind === 'cutout') retryBake(c); else retrySmooth(c);
  }
  const letGo = holdSmooth(shown), letBakes = holdBakes(shown);
  try {
    for (;;) {
      if (signal?.aborted) throw new Error('canceled');
      for (const c of sound) ensureReverse(c);
      for (const c of shown) { ensureReverse(c); ensureStab(c); ensureSmooth(c); ensureBaked(c); }
      const all = copiesOf(shown, sound), bad = all.find((x) => x.state === 'error'), left = all.filter((x) => x.state !== 'done');
      if (bad) throw new Error(`${WHERE[bad.kind]} of “${bad.clip.media}” could not be made${bad.error ? ` (${bad.error})` : ''}. ${HELP[bad.kind]}`);
      if (!left.length) return;
      const done = (all.length - left.length + left.reduce((n, x) => n + x.progress, 0)) / all.length;
      report(done, `Preparing ${left.length} clip${left.length > 1 ? 's' : ''} ${Math.floor(done * 100)}%`);
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally { letGo(); letBakes(); }
}
