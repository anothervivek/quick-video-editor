// compose.ts timing() is the fast version of project.ts visibleAt: same clips, same order.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('timing() agrees with visibleAt', async () => {
  // Only the pure parts are needed: everything that touches the page is left out.
  const out = await build({
    stdin: { contents: "export { timing } from './web/src/lib/compose'; export { visibleAt } from './web/src/lib/project';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'page-only', setup(b) {
      b.onResolve({ filter: /\/(layout|effects|stickers|matte|compound)$/ }, (a) => ({ path: a.path, namespace: 'none' }));
      b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'module.exports = {}', loader: 'js' }));
    } }],
  });
  const { timing, visibleAt } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 40; n++) {
    const tracks = ['text', 'effect', 'media', 'media', 'audio'].map((type, i) => ({ id: 't' + i, type, hidden: rnd() < 0.15 }));
    const clips = [];
    for (const t of tracks) {
      let at = 0;
      for (let i = 0; i < 8; i++) {
        if (rnd() < 0.3) at += rnd();
        const dur = 0.2 + rnd() * 2;
        clips.push({ id: `${t.id}-${i}`, kind: 'image', track: t.id, start: at, in: 0, out: dur, transition: rnd() < 0.4 ? { id: 'x', dur: rnd() * 0.8 } : null });
        at += dur;
      }
    }
    clips.sort(() => rnd() - 0.5);
    const p = { canvas: {}, tracks, clips };
    for (let t = 0; t < 14; t += 0.037) {
      assert.deepEqual(timing(p).shown.filter((x) => t >= x.from && t < x.to).map((x) => x.clip.id), visibleAt(p, t).map((c) => c.id), `at ${t}`);
    }
  }
});
