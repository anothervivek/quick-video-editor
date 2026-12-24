// Export jobs shared by both exporters (filter-graph export and frame-input
// render export), so status and cancel go through the same endpoints.

import fs from 'node:fs';

const jobs = new Map();

// Quitting in the middle of an export: don't leave half a video behind (bin.js has stopped its encoder).
process.on('exit', () => {
  for (const job of jobs.values()) {
    if (job.status !== 'running' || !job.outPath) continue;
    try { fs.rmSync(job.outPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* still locked */ }
    if (job._tmp) try { fs.rmSync(job._tmp, { recursive: true, force: true }); } catch { /* the system cleans its temp folder */ }
  }
});

/** Register a job: `{id, status, progress, ...}`. Fields named proc/stdin/_* stay private. */
export function addJob(job) {
  jobs.set(job.id, job);
  return job;
}

export function findJob(id) {
  return jobs.get(id) || null;
}

export function publicJob(job) {
  const out = {};
  for (const [k, v] of Object.entries(job)) if (k !== 'proc' && !k.startsWith('_')) out[k] = v;
  return out;
}

export function getJob(id) {
  const job = jobs.get(id);
  return job ? publicJob(job) : null;
}

export function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  if (job.status === 'running') {
    job.status = 'canceled';
    if (job._cancel) job._cancel();
    else job.proc?.kill('SIGTERM');
  }
  return publicJob(job);
}
