// Before packaging for Intel Macs, on an Intel Mac or with npm_config_arch=x64
// and npm_config_cpu=x64 set for `npm ci`: onnxruntime (speech recognition,
// voices, enlarging) stopped supporting them after 1.23, so that version goes in.
//
//   npm ci && npm run build && node scripts/intel-mac.mjs && npx electron-builder --mac --x64 --publish never

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.23.2';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), modules = path.join(root, 'node_modules');
execFileSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', `onnxruntime-node@${VERSION}`, `onnxruntime-common@${VERSION}`], { cwd: root, stdio: 'inherit' });
// The speech library brings its own newer copies along: the one above is for everything.
for (const n of ['onnxruntime-node', 'onnxruntime-common']) fs.rmSync(path.join(modules, '@huggingface', 'transformers', 'node_modules', n), { recursive: true, force: true });
const bin = path.join(modules, 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'x64', 'onnxruntime_binding.node');
if (!fs.existsSync(bin)) throw new Error(`Not there: ${bin}`);
console.log(`onnxruntime ${VERSION} for Intel Macs is in place`);
