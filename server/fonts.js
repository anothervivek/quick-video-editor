// The fonts installed on this computer, by family name. Read from the system
// once and kept until the app is closed; `fresh` reads them again.

import { run } from './bin.js';

const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/** Family names, one per line, as the font picker lists them: no duplicates, no hidden system fonts. */
export function parseFamilies(stdout) {
  const names = stdout.replace(/^\ufeff/, '').split(/\r?\n/).map((l) => l.trim());
  // "." and "@" start names macOS and Windows keep for themselves (@ = turned for vertical text).
  return [...new Set(names.filter((n) => n && !/^[.@]/.test(n)))].sort(byName);
}

const read = {
  darwin: () => run('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies).join("\\n")']),
  win32: () => run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }"]),
}[process.platform];

let list = null;
/** Installed font families; an empty list where the system can't say. */
export function installedFonts(fresh = false) {
  if (!read) return Promise.resolve([]);
  if (fresh) list = null;
  list ??= read().then(({ stdout }) => parseFamilies(stdout)).catch((err) => { list = null; throw err; });
  return list;
}
