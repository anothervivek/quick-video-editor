// electron-builder hook.
//
// First it checks what went into the app. A `files` list with only "!..." lines
// makes electron-builder add the whole project folder, personal media and LUTs
// included; a build like that must never leave this computer.
//
// Then, on Windows: the speech engine (onnxruntime) needs Microsoft's C++
// runtime, which a fresh Windows doesn't have. Microsoft allows shipping these
// files next to the program that needs them, so the installer needs no admin
// rights and no second download.

import fs from 'node:fs';
import path from 'node:path';
import { getRawHeader } from '@electron/asar';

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

const ALLOWED = new Set(['electron', 'server', 'shared', 'assets', 'web', 'node_modules', 'package.json']);

function checkContents(resources) {
  const { files } = getRawHeader(path.join(resources, 'app.asar')).header;
  const extra = [...Object.keys(files).filter((f) => !ALLOWED.has(f)), ...Object.keys(files.web?.files ?? {}).filter((f) => f !== 'dist').map((f) => `web/${f}`)];
  if (extra.length) throw new Error(`These don't belong in the app: ${extra.join(', ')}. Check "files" in package.json.`);
}

export default async function afterPack({ electronPlatformName, appOutDir, packager, arch }) {
  checkContents(electronPlatformName === 'darwin' ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : path.join(appOutDir, 'resources'));
  if (electronPlatformName === 'darwin') { // the speech engine for the other kind of Mac
    const bin = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin');
    for (const d of fs.globSync(`napi-v*/darwin/${arch === 1 ? 'arm64' : 'x64'}`, { cwd: bin })) fs.rmSync(path.join(bin, d), { recursive: true });
    if (!fs.globSync(`napi-v*/darwin/${arch === 1 ? 'x64' : 'arm64'}/*.node`, { cwd: bin }).length) throw new Error('The speech engine for this Mac is missing from the package');
  }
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
