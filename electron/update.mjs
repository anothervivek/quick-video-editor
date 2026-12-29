// Puts a downloaded version in this one's place and starts it.
//
// Windows: the installer does it (silently, for this account only).
// Mac: Electron's own updater needs an app signed with an Apple developer
// account, so: the new app is copied next to this one and checked; once this one
// has quit, a small script swaps them and puts the old one back if that fails.

import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// $1: this process, $2: the app, $3: the new app, $4: open it afterwards (tests don't)
const SWAP = `
n=0
while kill -0 "$1" 2>/dev/null; do n=$((n+1)); [ $n -gt 300 ] && { rm -rf "$3"; exit 1; }; sleep 0.2; done
old="$(dirname "$2")/.old-$(basename "$2")"
rm -rf "$old"
if mv "$2" "$old"; then
  if mv "$3" "$2"; then rm -rf "$old"; else mv "$old" "$2"; fi
fi
rm -rf "$3"
[ "$4" = 1 ] && open "$2"
`;

async function prepareMac(file, version) {
  const here = path.resolve(process.execPath, '..', '..', '..');
  if (!here.endsWith('.app')) throw new Error('not running as an app');
  if (/\/AppTranslocation\//.test(here) || here.startsWith('/Volumes/')) throw new Error('the app is not in the Applications folder');
  const dir = path.dirname(here);
  fs.accessSync(dir, fs.constants.W_OK);
  fs.accessSync(here, fs.constants.W_OK);
  const next = path.join(dir, `.new-${path.basename(here)}`);
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-update-'));
  try {
    await run('hdiutil', ['attach', file, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    try {
      const name = fs.readdirSync(mount).find((f) => f.endsWith('.app'));
      if (!name) throw new Error('the download has no app in it');
      fs.rmSync(next, { recursive: true, force: true });
      await run('ditto', [path.join(mount, name), next]);
    } finally { await run('hdiutil', ['detach', mount, '-force']).catch(() => {}); }
    const plist = path.join(next, 'Contents', 'Info.plist'), read = async (k) => (await run('plutil', ['-extract', k, 'raw', '-o', '-', plist])).stdout.trim();
    const [id, mine, got] = [await read('CFBundleIdentifier'), (await run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(here, 'Contents', 'Info.plist')])).stdout.trim(), await read('CFBundleShortVersionString')];
    if (id !== mine || got !== version) throw new Error(`the download holds ${id} ${got}`);
    await run('codesign', ['--verify', '--deep', next]);
    return { here, next };
  } catch (e) { fs.rmSync(next, { recursive: true, force: true }); throw e; }
  finally { fs.rmSync(mount, { recursive: true, force: true }); }
}

/** Resolves once the new version is ready to take over; the app quits right after. Throws where it can't be done. */
export async function installUpdate(file, version) {
  if (!app.isPackaged) throw new Error('not an installed app');
  if (process.platform === 'win32') {
    const p = spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => { p.once('spawn', resolve); p.once('error', reject); });
    p.unref();
  } else if (process.platform === 'darwin') {
    const { here, next } = await prepareMac(file, version);
    spawn('/bin/sh', ['-c', SWAP, 'update', String(process.pid), here, next, process.env.QVE_UPDATE_STAY_CLOSED ? '0' : '1'], { detached: true, stdio: 'ignore', cwd: '/' }).unref();
  } else throw new Error('not on this system');
  setTimeout(() => app.quit(), 400); // after the answer has reached the window
  return { ok: true };
}
