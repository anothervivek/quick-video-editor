// Loads app modules (TypeScript, written for the browser) into Node for unit
// tests: bundled in memory with the esbuild that comes with vite, plus the few
// globals the modules touch when they load.

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');

const store = new Map();
globalThis.localStorage ??= { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) };
globalThis.window ??= Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage, setTimeout, clearTimeout, location: { search: '', pathname: '/', hash: '' } });
globalThis.document ??= Object.assign(new EventTarget(), { createElement: () => ({ getContext: () => null, style: {}, setAttribute() {}, canPlayType: () => '' }), documentElement: { style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } }, body: { appendChild() {} }, fonts: { ready: Promise.resolve(), addEventListener() {} } });
globalThis.location ??= window.location;

// Timers the app's modules start must not keep the test process alive.
const every = globalThis.setInterval;
globalThis.setInterval = (...a) => { const t = every(...a); t.unref(); return t; };

/** `code` is module source as if it sat in web/src (imports like './lib/project'). */
export async function load(code) {
  const out = await build({
    stdin: { contents: code, resolveDir: path.join(ROOT, 'web/src'), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false, jsx: 'automatic', logLevel: 'silent',
    define: { 'import.meta.env': '{}' }, loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));
}
