// Copies made in the background (reversed, steadied, slowed, previews) share a
// fixed number of ffmpeg processes, however many clips ask at once. What the
// playhead or an export waits for goes first (`rank`, read when a place is free).

import os from 'node:os';

/** ffmpeg processes for copies at once: the editor and the system keep some of the processor. */
export const LIMIT = Number(process.env.QVE_WORKERS) || Math.max(2, Math.min(8, os.availableParallelism() - 4));

/** For copies a clip can't be shown without, or that others are made from. */
export const FIRST = Object.freeze({ rank: 1e9, no: 0 });

const waiting = []; // { owner, go, stop }, oldest first
let active = 0;
let top = 0;
let owners = 0;

/** A rank above every one given before: the latest wish comes first. */
export const nextRank = () => ++top;

function pump() {
  while (active < LIMIT && waiting.length) {
    let best = 0;
    for (let i = 1; i < waiting.length; i++) {
      const a = waiting[i].owner, b = waiting[best].owner, by = (a.rank ?? 0) - (b.rank ?? 0);
      if (by > 0 || (!by && a.no < b.no)) best = i; // what was begun first is finished first
    }
    active++;
    waiting.splice(best, 1)[0].go();
  }
}

/** Run `job` (one ffmpeg process) when a place is free. `owner` is what it belongs to: its rank may still change, dropWork takes it out. */
export async function work(job, owner = {}) {
  owner.no ??= ++owners;
  await new Promise((go, stop) => { waiting.push({ owner, go, stop }); pump(); });
  try { return await job(); } finally { active--; pump(); }
}

/** Take everything of `owner` that has not started out of the queue. */
export function dropWork(owner) {
  for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i].owner === owner) waiting.splice(i, 1)[0].stop(new Error('canceled'));
}
