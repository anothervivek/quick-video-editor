// electron-builder hook. The speech engine (onnxruntime) needs Microsoft's C++
// runtime, which a fresh Windows doesn't have. Microsoft allows shipping these
// files next to the program that needs them, so the installer needs no admin
// rights and no second download.

import fs from 'node:fs';
import path from 'node:path';

const NEEDED = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

/** Folders that may hold the 64-bit runtime: Visual Studio's own copies (newest first), then the installed one. */
function sources() {
  const out = [];
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    const found = fs.globSync('Microsoft Visual Studio/*/*/VC/Redist/MSVC/*/x64/Microsoft.VC14*.CRT', { cwd: root });
    out.push(...found.sort().reverse().map((d) => path.join(root, d)));
  }
  return [...out, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')];
}

export default async function afterPack({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'win32') return;
  const bin = path.join(appOutDir, 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin');
  const [dir] = fs.globSync('napi-v*/win32/x64', { cwd: bin });
  if (!dir) throw new Error('The speech engine is missing from the package');
  if (process.platform !== 'win32') return console.warn('  • Built on another system: captions will need the Visual C++ runtime to be installed on the PC');
  const from = sources().find((s) => NEEDED.every((f) => fs.existsSync(path.join(s, f))));
  if (!from) throw new Error(`Visual C++ runtime not found (${NEEDED.join(', ')})`);
  for (const f of NEEDED) fs.copyFileSync(path.join(from, f), path.join(bin, dir, f));
  console.log(`  • added the Visual C++ runtime  from=${from}`);
}
