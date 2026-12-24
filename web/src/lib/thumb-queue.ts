// Draws preview cards a few at a time, so a panel full of them doesn't stop
// the app for a moment when it opens.

const BUDGET = 6; // ms per frame
const jobs = new Set<() => void>();
let raf = 0;

function run() {
  const t0 = performance.now();
  for (const job of jobs) {
    jobs.delete(job);
    try { job(); } catch (e) { console.warn('Preview card:', e); }
    if (performance.now() - t0 > BUDGET) break;
  }
  raf = jobs.size ? requestAnimationFrame(run) : 0;
}

/** Run `job` in one of the next frames, in order. Returns a function that calls it off. */
export function drawSoon(job: () => void): () => void {
  jobs.add(job);
  raf ||= requestAnimationFrame(run);
  return () => { jobs.delete(job); };
}
