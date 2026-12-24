// Which computer this runs on, for the words and keys that differ. Importing
// this file marks <html> with `platform-mac`, `platform-win` or
// `platform-linux`, so import it first (main.tsx). No React, no other imports.

type Platform = 'mac' | 'win' | 'linux';

/** The desktop app says it in the address (electron/main.mjs); a browser says it itself. */
function detect(): Platform {
  if (typeof location === 'undefined') return 'mac'; // unit tests
  const told = new URLSearchParams(location.search).get('platform');
  if (told === 'mac' || told === 'win' || told === 'linux') return told;
  const ua = navigator.userAgent;
  return /Windows/.test(ua) ? 'win' : /Mac/.test(ua) ? 'mac' : 'linux';
}

export const platform = detect();
export const isMac = platform === 'mac';
export const isWindows = platform === 'win';

if (typeof document !== 'undefined') document.documentElement.classList.add(`platform-${platform}`);

/** "⌘" or "Ctrl": the key itself, for sentences ("Hold ⌘ while dragging"). */
export const modKey = isMac ? '⌘' : 'Ctrl';

const WORDS: Record<string, string> = { '⌃': 'Ctrl', '⌘': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
const KEYS: Record<string, string> = { '⌫': 'Backspace', '⌦': 'Del', '↩': 'Enter', '⇥': 'Tab' };

/**
 * A shortcut written the Mac way, in this computer's way: "⇧⌘S" stays on a Mac
 * and becomes "Ctrl+Shift+S" elsewhere. Several shortcuts in one label work too
 * ("⌘B · S"), and so do whole sentences ("Undo with ⌘Z.").
 */
export function keys(label: string, mac = isMac): string {
  if (mac) return label;
  return label
    .replace(/([⌃⌥⇧⌘]+)([^\s⌃⌥⇧⌘]?)/g, (_, mods: string, key: string) => {
      const words = ['Ctrl', 'Alt', 'Shift'].filter((w) => [...mods].some((m) => WORDS[m] === w));
      const joins = key && key !== '-' ? '+' : ''; // "⌘-click" -> "Ctrl-click"
      return words.join('+') + joins + (KEYS[key] ?? key);
    })
    .replace(/[⌫⌦↩⇥]/g, (k) => KEYS[k]);
}

export const revealLabel = isMac ? 'Show in Finder' : isWindows ? 'Show in Explorer' : 'Show in folder';
/** "Finder" / "Explorer", for longer sentences. */
export const fileManager = isMac ? 'Finder' : isWindows ? 'Explorer' : 'the file manager';
export const trashLabel = isWindows ? 'Recycle Bin' : 'Trash';
/** "on this Mac" / "on this PC", for the notes about on-device tools. */
export const thisComputer = isMac ? 'this Mac' : isWindows ? 'this PC' : 'this computer';
