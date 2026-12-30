// "Best quality" for Remove background: a slower, cleaner model. It runs in the background process (server/cutout-best.js),
// a block of frames at a time, and rests while the preview plays.

import { editor } from '../editor';
import type { Clip } from '../project';
import { BLOCK, BakeJob } from './bake';
import { analysisSize } from './frames';

const SIDE = 512; // longest side of a stored mask

export async function bakeBest(_c: Clip, job: BakeJob) {
  const item = editor.get().media.find((m) => m.name === job.media)!, { w, h } = analysisSize(item.width, item.height, SIDE);
  const total = job.runs.reduce((n, r) => n + r.count, 0);
  let made = 0;
  for (const run of job.runs) {
    for (let from = run.from; from < run.from + run.count; from += BLOCK) {
      await job.check();
      const count = Math.min(BLOCK, run.from + run.count - from), stop = new AbortController();
      let paused = false, unwanted = false;
      const pause = (on: boolean) => { paused = on; fetch('/api/matte/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) }).catch(() => {}); };
      const watch = setInterval(() => {
        const rest = job.resting();
        if (rest === null) { unwanted = true; stop.abort(); } else if (rest !== paused) pause(rest);
      }, 250);
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(job.media)}/matte/best`, {
          method: 'POST', signal: stop.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stab: job.stab ?? 'off', fps: job.fps, block: from / BLOCK, count, w, h }),
        });
        if (!res.ok || !res.body) throw new Error(`Request failed (${res.status})`);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let text = '', ok = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += value;
          const lines = text.split('\n');
          text = lines.pop()!;
          for (const l of lines) {
            const m = JSON.parse(l) as { done?: number; ok?: boolean; error?: string };
            if (m.error) throw new Error(m.error);
            if (m.ok) ok = true;
            if (m.done) job.progress((made + m.done) / total);
          }
        }
        if (!ok) throw new Error('The cutout stopped');
      } catch (err) { throw unwanted ? new Error('unwanted') : err; } finally { clearInterval(watch); if (paused) pause(false); }
      made += count;
      job.stored(from / BLOCK);
    }
  }
}
