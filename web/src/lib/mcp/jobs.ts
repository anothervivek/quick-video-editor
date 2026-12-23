// Long assistant tasks (captions, filler-word cuts, reframe, stabilize, motion
// tracking) run as jobs: the tool waits a while with progress, and if the job
// isn't done yet it returns a job id to poll with get_job_status. Each job's
// edits are one undo step.

import { ToolCtx, ToolResult, asOneStep, reply, text } from './registry';
import { beginEdit, setProgress } from './activity';

export type JobStatus = 'running' | 'done' | 'error' | 'canceled';

export interface Job {
  id: string;
  kind: string;
  label: string;
  status: JobStatus;
  progress: number;
  message: string;
  result?: ToolResult;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  done: Promise<void>;
  signal: { canceled: boolean };
  onCancel?: () => void;
  listeners: Set<() => void>;
}

const jobs = new Map<string, Job>();
export const getJob = (id: string) => jobs.get(id);
export const listJobs = () => [...jobs.values()];

type Progress = (p: number, message?: string) => void;

export function startJob(
  kind: string, label: string, client: string,
  fn: (progress: Progress, signal: { canceled: boolean }) => Promise<ToolResult | string | object>,
  onCancel?: () => void,
): Job {
  const id = `${kind}-${Math.random().toString(36).slice(2, 8)}`;
  const finish = beginEdit(client, kind, label);
  const job: Job = {
    id, kind, label, status: 'running', progress: 0, message: 'Starting', startedAt: Date.now(),
    done: Promise.resolve(), signal: { canceled: false }, onCancel, listeners: new Set(),
  };
  const notify = () => job.listeners.forEach((l) => l());
  const progress: Progress = (p, message) => {
    job.progress = Math.max(0, Math.min(1, p));
    if (message) job.message = message;
    setProgress(job.progress);
    notify();
  };
  job.done = asOneStep(() => fn(progress, job.signal), `${client}: ${label}`).then(
    (r) => {
      job.status = job.signal.canceled ? 'canceled' : 'done';
      job.progress = 1;
      job.result = typeof r === 'string' ? text(r) : r && Array.isArray((r as ToolResult).content) ? (r as ToolResult) : text(JSON.stringify(r));
      finish(true);
    },
    (err: Error) => {
      job.status = job.signal.canceled ? 'canceled' : 'error';
      job.error = err.message;
      finish(false);
    },
  ).finally(() => { job.finishedAt = Date.now(); notify(); });
  jobs.set(id, job);
  return job;
}

export function cancelJob(id: string): boolean {
  const j = jobs.get(id);
  if (!j || j.status !== 'running') return false;
  j.signal.canceled = true;
  j.onCancel?.();
  return true;
}

export function jobState(j: Job) {
  return {
    job_id: j.id, kind: j.kind, status: j.status, progress: Math.round(j.progress * 100) / 100, message: j.message,
    seconds: Math.round(((j.finishedAt ?? Date.now()) - j.startedAt) / 100) / 10, ...(j.error ? { error: j.error } : {}),
  };
}

/** Wait up to `seconds` for a job, forwarding its progress; return its result or its running state. */
export async function waitJob(j: Job, seconds: number, ctx: ToolCtx): Promise<ToolResult> {
  if (j.status === 'running' && seconds > 0) {
    const fwd = () => ctx.progress(j.progress, j.message);
    j.listeners.add(fwd);
    fwd();
    let timer = 0;
    await Promise.race([j.done, new Promise<void>((r) => { timer = window.setTimeout(r, seconds * 1000); }), new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r(), { once: true }))]);
    clearTimeout(timer);
    j.listeners.delete(fwd);
  }
  if (j.status === 'done' && j.result) return j.result;
  if (j.status === 'error') return { isError: true, content: [{ type: 'text', text: `${j.label} failed: ${j.error}` }] };
  if (j.status === 'canceled') return text(`${j.label} was canceled`);
  return reply(`${j.label} is still running (${Math.round(j.progress * 100)}%: ${j.message}). Call get_job_status with this job_id to wait for it.`, jobState(j));
}

export const WAIT_DEFAULT = 50;
