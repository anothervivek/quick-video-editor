// What the server asks of the computer: show a file in Finder / Explorer, open
// it, move it to the Trash, pick a folder. The desktop app does these itself
// (globalThis.__qveNative, electron/main.mjs); under plain Node (npm start) the
// system's own commands do.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { rename } from './files.js';
import { run } from './bin.js';

const native = () => globalThis.__qveNative || null;
const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
export const trashName = win ? 'Recycle Bin' : 'Trash';

/** Start a system command and don't wait for it; a missing command must not take the server down. */
function start(cmd, args, opts) {
  const proc = spawn(cmd, args, { stdio: 'ignore', detached: !win, ...opts });
  proc.on('error', (err) => console.error(`${cmd}: ${err.message}`));
  proc.unref();
}

/** Show a file selected in its folder. */
export function reveal(file) {
  if (native()?.reveal) return native().reveal(file);
  if (mac) return start('open', ['-R', file]);
  // Explorer has its own quoting rules; a Windows path can't contain a quote.
  if (win) return start('explorer.exe', [`/select,"${path.normalize(file)}"`], { windowsVerbatimArguments: true });
  start('xdg-open', [path.dirname(file)]);
}

/** Open a file or folder in its default app. */
export function openPath(file) {
  if (native()?.openPath) return native().openPath(file);
  start(mac ? 'open' : win ? 'explorer.exe' : 'xdg-open', [win ? path.normalize(file) : file]);
}

/** Open the editor's own address in the browser. */
export function openUrl(url) {
  start(mac ? 'open' : win ? 'explorer.exe' : 'xdg-open', [url]);
}

/**
 * Move a file to the Trash / Recycle Bin. Never deletes for good: if it can't
 * be moved there, the file stays where it is and this throws.
 */
export async function trashFile(file) {
  if (!fs.existsSync(file)) return;
  try {
    if (native()?.trash) await native().trash(file);
    else if (mac) await macTrash(file);
    else if (win) throw new Error('open the desktop app, or delete it in Explorer');
    else await run('gio', ['trash', '--', file]);
  } catch (err) {
    throw new Error(`Couldn’t move “${path.basename(file)}” to the ${trashName}: ${err.message}`);
  }
}

async function macTrash(file) {
  try {
    // Finder handles name clashes in the Trash and enables "Put Back".
    await run('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', file]);
  } catch {
    const { name, ext } = path.parse(file);
    const trash = path.join(os.homedir(), '.Trash');
    let dest = path.join(trash, name + ext);
    for (let i = 2; fs.existsSync(dest); i++) dest = path.join(trash, `${name} ${i}${ext}`);
    await rename(file, dest);
  }
}

/** The system's folder picker. Null when canceled. */
export async function pickFolder({ title, defaultPath } = {}) {
  if (native()?.pickFolder) return native().pickFolder({ title, defaultPath });
  if (mac) {
    const r = await run('osascript', ['-e', 'on run argv', '-e', 'POSIX path of (choose folder with prompt (item 1 of argv))', '-e', 'end run', title || 'Choose a folder']).catch(() => null);
    return r?.stdout.trim().replace(/(.)\/$/, '$1') || null;
  }
  throw Object.assign(new Error('Choosing a folder needs the desktop app'), { status: 501 });
}
