// The build must not drop a store's "depend on everything" (it once did: Object.keys() with no result is removed).

import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

test('a component that reads a whole store hears about every change, also when built', async () => {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/src/lib/store.ts');
  const out = await build({ configFile: false, logLevel: 'silent', build: { write: false, minify: 'esbuild', lib: { entry: src, formats: ['es'], fileName: 's' }, rollupOptions: { external: ['react'] } } });
  let code = (Array.isArray(out) ? out[0] : out).output[0].code;
  // React's two hooks, small enough to run without it.
  code = code.replace(/import\s*\{[^}]*\}\s*from\s*["']react["'];?/, (m) => m.replace(/import/, 'const').replace(/\sas\s/g, ': ').replace(/from.*/, '= globalThis.__react;'));
  let heard = 0;
  globalThis.__react = { useMemo: (f) => f(), useSyncExternalStore: (sub, get) => { const v = get(); sub(() => heard++); return v; } };
  const { createStore, useStore } = await import('data:text/javascript,' + encodeURIComponent(code));
  const s = createStore({ a: 1, b: 2 });
  assert.deepEqual(useStore(s, (x) => x), { a: 1, b: 2 });
  s.set({ b: 3 });
  assert.equal(heard, 1);
  useStore(s, (x) => x.a);
  s.set({ b: 4 });
  assert.equal(heard, 2, 'a slice is left alone when another field changes');
});
