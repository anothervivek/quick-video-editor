// Keyboard shortcuts in one place: every action, its default keys, the user's
// custom bindings (Settings → Shortcuts) and the one window listener that runs them.
//
// A combo is "Mod+Shift+Alt+Key": Mod is ⌘ (or Ctrl), Key is a letter or digit
// in upper case, a symbol as typed ("?", "=", "\\"), or a key name ("Space",
// "ArrowLeft", "Backspace", "Escape", "Home"...). Shift is part of the combo
// only for letters, digits and named keys: "?" already means Shift+/.

import { settings, updateSettings } from './settings';
import { isMac } from './platform';

export type ActionGroup = 'Playback' | 'Editing' | 'Timeline' | 'View' | 'File';

export interface ActionDef {
  id: string;
  label: string;
  group: ActionGroup;
  keys: string[];
  /** Runs while held (released on key up). */
  hold?: boolean;
}

export const ACTIONS: ActionDef[] = [
  { id: 'playPause', label: 'Play / pause', group: 'Playback', keys: ['Space'] },
  { id: 'frameBack', label: 'Previous frame', group: 'Playback', keys: ['ArrowLeft'] },
  { id: 'frameFwd', label: 'Next frame', group: 'Playback', keys: ['ArrowRight'] },
  { id: 'secBack', label: 'Back 1 second', group: 'Playback', keys: ['Shift+ArrowLeft'] },
  { id: 'secFwd', label: 'Forward 1 second', group: 'Playback', keys: ['Shift+ArrowRight'] },
  { id: 'goStart', label: 'Go to the start', group: 'Playback', keys: ['Home'] },
  { id: 'goEnd', label: 'Go to the end', group: 'Playback', keys: ['End'] },
  { id: 'prevCut', label: 'Previous cut', group: 'Playback', keys: ['ArrowUp'] },
  { id: 'nextCut', label: 'Next cut', group: 'Playback', keys: ['ArrowDown'] },
  { id: 'shuttleBack', label: 'Play backwards (J)', group: 'Playback', keys: ['J'] },
  { id: 'shuttleStop', label: 'Stop (K)', group: 'Playback', keys: ['K'] },
  { id: 'shuttleFwd', label: 'Play forwards (L)', group: 'Playback', keys: ['L'] },
  { id: 'loop', label: 'Loop playback', group: 'Playback', keys: ['Shift+L'] },
  { id: 'mutePreview', label: 'Mute the preview', group: 'Playback', keys: ['Shift+M'] },
  { id: 'fullscreen', label: 'Full-screen preview', group: 'Playback', keys: ['F'] },

  { id: 'split', label: 'Split at the playhead', group: 'Editing', keys: ['Mod+B', 'S'] },
  { id: 'splitAll', label: 'Split all tracks', group: 'Editing', keys: ['Mod+Shift+B'] },
  { id: 'trimStart', label: 'Trim clip start to playhead', group: 'Editing', keys: ['Q'] },
  { id: 'trimEnd', label: 'Trim clip end to playhead', group: 'Editing', keys: ['W'] },
  { id: 'delete', label: 'Delete the selection', group: 'Editing', keys: ['Backspace', 'Delete'] },
  { id: 'rippleDelete', label: 'Delete and close the gap', group: 'Editing', keys: ['Mod+Shift+D'] },
  { id: 'copy', label: 'Copy', group: 'Editing', keys: ['Mod+C'] },
  { id: 'cut', label: 'Cut', group: 'Editing', keys: ['Mod+X'] },
  { id: 'paste', label: 'Paste at the playhead', group: 'Editing', keys: ['Mod+V'] },
  { id: 'duplicate', label: 'Duplicate', group: 'Editing', keys: ['Mod+D'] },
  { id: 'nudgeLeft', label: 'Nudge one frame left', group: 'Editing', keys: ['Alt+ArrowLeft'] },
  { id: 'nudgeRight', label: 'Nudge one frame right', group: 'Editing', keys: ['Alt+ArrowRight'] },
  { id: 'selectAll', label: 'Select all clips', group: 'Editing', keys: ['Mod+A'] },
  { id: 'deselect', label: 'Deselect', group: 'Editing', keys: ['Escape'] },
  { id: 'undo', label: 'Undo', group: 'Editing', keys: ['Mod+Z'] },
  { id: 'redo', label: 'Redo', group: 'Editing', keys: isMac ? ['Mod+Shift+Z'] : ['Mod+Y', 'Mod+Shift+Z'] },
  { id: 'crop', label: 'Crop on the canvas', group: 'Editing', keys: ['Mod+Shift+C'] },
  { id: 'group', label: 'Group clips', group: 'Editing', keys: ['Mod+G'] },
  { id: 'ungroup', label: 'Ungroup', group: 'Editing', keys: ['Mod+Shift+G'] },
  { id: 'compound', label: 'Make compound clip', group: 'Editing', keys: ['Alt+G'] },
  { id: 'openCompound', label: 'Open compound clip', group: 'Editing', keys: ['Alt+Enter'] },
  { id: 'closeCompound', label: 'Close compound clip', group: 'Editing', keys: ['Mod+ArrowUp'] },
  { id: 'toggleEnabled', label: 'Enable / disable clip', group: 'Editing', keys: ['Shift+E'] },

  { id: 'zoomIn', label: 'Zoom in', group: 'Timeline', keys: ['Mod+=', 'Mod++', '=', '+'] },
  { id: 'zoomOut', label: 'Zoom out', group: 'Timeline', keys: ['Mod+-', '-'] },
  { id: 'zoomFit', label: 'Zoom to fit', group: 'Timeline', keys: ['Shift+Z', '0'] },
  { id: 'marker', label: 'Add a marker', group: 'Timeline', keys: ['M'] },
  { id: 'snapping', label: 'Snapping on / off', group: 'Timeline', keys: ['N'] },
  { id: 'toolSelect', label: 'Select tool', group: 'Timeline', keys: ['V'] },
  { id: 'toolRipple', label: 'Ripple trim tool', group: 'Timeline', keys: ['B'] },
  { id: 'toolRoll', label: 'Roll tool', group: 'Timeline', keys: ['R'] },
  { id: 'toolSlip', label: 'Slip tool', group: 'Timeline', keys: ['Y'] },
  { id: 'toolSlide', label: 'Slide tool', group: 'Timeline', keys: ['U'] },
  { id: 'history', label: 'History panel', group: 'Timeline', keys: ['Mod+Shift+H'] },

  { id: 'compare', label: 'Before / after split view', group: 'View', keys: ['C'] },
  { id: 'bypass', label: 'Show the original (hold)', group: 'View', keys: ['\\'], hold: true },
  { id: 'grid', label: 'Grid on / off', group: 'View', keys: ['G'] },
  { id: 'scopes', label: 'Video scopes on / off', group: 'View', keys: ['Mod+Alt+S'] },
  { id: 'falseColor', label: 'False color exposure check', group: 'View', keys: ['Mod+Alt+F'] },
  { id: 'autoColor', label: 'Auto color for the selected clips', group: 'Editing', keys: ['Mod+Alt+A'] },
  { id: 'copyColor', label: 'Copy color', group: 'Editing', keys: ['Mod+Alt+C'] },
  { id: 'pasteColor', label: 'Paste color', group: 'Editing', keys: ['Mod+Alt+V'] },

  { id: 'export', label: 'Export', group: 'File', keys: ['Mod+E'] },
  { id: 'saveFrame', label: 'Save the frame as PNG', group: 'File', keys: ['Mod+Shift+E'] },
  { id: 'save', label: 'Save project', group: 'File', keys: ['Mod+S'] },
  { id: 'saveAs', label: 'Save project as', group: 'File', keys: ['Mod+Shift+S'] },
  { id: 'open', label: 'Open a project', group: 'File', keys: ['Mod+O'] },
  { id: 'import', label: 'Import media', group: 'File', keys: ['Mod+I'] },
  { id: 'settings', label: 'Settings', group: 'File', keys: ['Mod+,'] },
  { id: 'record', label: 'Record screen / camera', group: 'File', keys: ['Mod+Shift+R'] },
  { id: 'versions', label: 'Version history', group: 'File', keys: ['Mod+Shift+Y'] },
  { id: 'help', label: 'Keyboard shortcuts', group: 'File', keys: ['?'] },
  { id: 'camera1', label: 'Multicam: cut to camera 1', group: 'Editing', keys: ['1'] },
  { id: 'camera2', label: 'Multicam: cut to camera 2', group: 'Editing', keys: ['2'] },
  { id: 'camera3', label: 'Multicam: cut to camera 3', group: 'Editing', keys: ['3'] },
  { id: 'camera4', label: 'Multicam: cut to camera 4', group: 'Editing', keys: ['4'] },
  { id: 'camera5', label: 'Multicam: cut to camera 5', group: 'Editing', keys: ['5'] },
  { id: 'camera6', label: 'Multicam: cut to camera 6', group: 'Editing', keys: ['6'] },
  { id: 'camera7', label: 'Multicam: cut to camera 7', group: 'Editing', keys: ['7'] },
  { id: 'camera8', label: 'Multicam: cut to camera 8', group: 'Editing', keys: ['8'] },
  { id: 'camera9', label: 'Multicam: cut to camera 9', group: 'Editing', keys: ['9'] },
  { id: 'palette', label: 'Command palette', group: 'File', keys: ['Mod+K'] },
];

const byId = new Map(ACTIONS.map((a) => [a.id, a]));

// ---------------------------------------------------------------- combos

const NAMED: Record<string, string> = { ' ': 'Space', Esc: 'Escape', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown', Del: 'Delete' };
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt', 'CapsLock', 'Fn', 'OS']);

/** The combo a key event stands for, or null for a lone modifier. */
export function comboOf(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  let k = NAMED[e.key] ?? e.key;
  // ⌥ changes the character on macOS (⌥B = ∫): use the physical key for letters and digits.
  if (e.altKey && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
  else if (e.altKey && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
  const single = k.length === 1;
  const symbol = single && !/[a-z0-9]/i.test(k);
  if (single) k = k.toUpperCase();
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.shiftKey && !symbol) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  parts.push(k);
  return parts.join('+');
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Backspace: '⌫', Delete: '⌦', Escape: 'Esc',
  Space: 'Space', Enter: '↩', Tab: '⇥', PageUp: 'PgUp', PageDown: 'PgDn', '-': '−',
};

export { isMac };
/** What the modifier keys are called here: "Hold ⌘ while dragging", "Hold Ctrl while dragging". */
export const MOD_KEY = isMac ? '⌘' : 'Ctrl', ALT_KEY = isMac ? '⌥' : 'Alt', SHIFT_KEY = isMac ? '⇧' : 'Shift';
/** Is ⌘ (Ctrl on Windows) held? On a Mac, Ctrl-click is a right-click. */
export const modHeld = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);
const PC_LABELS: Record<string, string> = { Backspace: 'Backspace', Delete: 'Del', Enter: 'Enter', Tab: 'Tab' };

/** "Mod+Shift+B" -> "⇧⌘B" (macOS order: ⌃⌥⇧⌘), or "Ctrl+Shift+B" elsewhere. */
export function comboLabel(combo: string): string {
  const parts = combo.split('+');
  // "Mod++" splits into ['Mod', '', ''].
  let key = parts[parts.length - 1];
  if (key === '' && combo.endsWith('+')) key = '+';
  const mods = new Set(parts.slice(0, -1));
  if (!isMac) return [mods.has('Mod') && 'Ctrl', mods.has('Shift') && 'Shift', mods.has('Alt') && 'Alt', PC_LABELS[key] ?? KEY_LABELS[key] ?? key].filter(Boolean).join('+');
  return (mods.has('Alt') ? '⌥' : '') + (mods.has('Shift') ? '⇧' : '') + (mods.has('Mod') ? '⌘' : '') + (KEY_LABELS[key] ?? key);
}

// ---------------------------------------------------------------- bindings

/** The keys an action is bound to now (custom or default). */
export function keysFor(id: string, custom = settings.get().keymap): string[] {
  return custom[id] ?? byId.get(id)?.keys ?? [];
}

/** The first key of an action, for button tooltips ("Split (⌘B)"). */
export function shortcutLabel(id: string): string {
  const k = keysFor(id)[0];
  return k ? comboLabel(k) : '';
}

let lookup: Map<string, string[]> | null = null;
let lookupFor: Record<string, string[]> | null = null;

/** combo -> action ids bound to it. */
function table(): Map<string, string[]> {
  const custom = settings.get().keymap;
  if (lookup && lookupFor === custom) return lookup;
  lookup = new Map();
  for (const a of ACTIONS) for (const k of keysFor(a.id, custom)) lookup.set(k, [...(lookup.get(k) ?? []), a.id]);
  lookupFor = custom;
  return lookup;
}

/** Actions other than `id` already using `combo`. */
export function conflictsWith(combo: string, id: string): ActionDef[] {
  return (table().get(combo) ?? []).filter((x) => x !== id).map((x) => byId.get(x)!);
}

/** Every combo bound to more than one action. */
export function allConflicts(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [k, ids] of table()) if (ids.length > 1) out.set(k, ids);
  return out;
}

function setCustom(next: Record<string, string[]>) {
  // Store only what differs from the defaults.
  const clean: Record<string, string[]> = {};
  for (const [id, keys] of Object.entries(next)) {
    const def = byId.get(id)?.keys;
    if (def && (def.length !== keys.length || def.some((k, i) => k !== keys[i]))) clean[id] = keys;
  }
  updateSettings({ keymap: clean });
}

/** Bind `combo` to `id` (replacing key number `index`, or adding it), taking it away from other actions. */
export function bind(id: string, combo: string, index?: number) {
  const custom = settings.get().keymap;
  const next: Record<string, string[]> = { ...custom };
  for (const other of conflictsWith(combo, id)) next[other.id] = keysFor(other.id, custom).filter((k) => k !== combo);
  const mine = [...keysFor(id, custom)].filter((k) => k !== combo);
  if (index !== undefined && index < mine.length) mine.splice(index, 1, combo);
  else mine.push(combo);
  next[id] = mine;
  setCustom(next);
}

export function unbind(id: string, combo: string) {
  const custom = settings.get().keymap;
  setCustom({ ...custom, [id]: keysFor(id, custom).filter((k) => k !== combo) });
}

export function resetBinding(id: string) {
  const next = { ...settings.get().keymap };
  delete next[id];
  updateSettings({ keymap: next });
}

export function resetAllBindings() {
  updateSettings({ keymap: {} });
}

// ---------------------------------------------------------------- dispatch

/** A handler returns false when it did not handle the key (the browser keeps it). */
type Handler = (e: KeyboardEvent) => boolean | void;
const handlers = new Map<string, Handler[]>();
const releases = new Map<string, () => void>();
let paused = 0;

/** Register handlers for actions; returns a function that removes them. */
export function registerActions(map: Record<string, Handler>, release?: Record<string, () => void>): () => void {
  for (const [id, fn] of Object.entries(map)) handlers.set(id, [fn, ...(handlers.get(id) ?? [])]);
  for (const [id, fn] of Object.entries(release ?? {})) releases.set(id, fn);
  return () => {
    for (const [id, fn] of Object.entries(map)) handlers.set(id, (handlers.get(id) ?? []).filter((f) => f !== fn));
    for (const id of Object.keys(release ?? {})) releases.delete(id);
  };
}

/** Is something handling this action right now? */
export function hasAction(id: string) {
  return !!handlers.get(id)?.length;
}

/** Run an action as if its key was pressed (menus, buttons). */
export function runAction(id: string) {
  const fn = handlers.get(id)?.[0];
  if (fn) fn(new KeyboardEvent('keydown'));
}

/** Stop shortcuts while something captures keys (the shortcut recorder). */
export function pauseShortcuts(on: boolean) {
  paused = Math.max(0, paused + (on ? 1 : -1));
}

const typing = (el: EventTarget | null) => {
  const t = el as HTMLElement | null;
  if (!t?.tagName) return false;
  return (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes((t as HTMLInputElement).type))
    || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
};

/** A dialog is open: shortcuts other than its own keys are off. */
const dialogOpen = () => !!document.querySelector('.modal-backdrop, .home-screen, .tour-layer');

const held = new Map<string, string>(); // key -> action id held by it

function onKeyDown(e: KeyboardEvent) {
  if (paused || e.defaultPrevented || typing(e.target)) return;
  const combo = comboOf(e);
  if (!combo) return;
  const ids = table().get(combo);
  if (!ids) return;
  const globalOk = (id: string) => id === 'settings' || id === 'open' || id === 'import';
  if (dialogOpen() && !ids.some(globalOk)) return;
  for (const id of ids) {
    if (dialogOpen() && !globalOk(id)) continue;
    const fn = handlers.get(id)?.[0];
    if (!fn) continue;
    if (byId.get(id)?.hold && e.repeat) { e.preventDefault(); return; }
    if (fn(e) === false) continue;
    e.preventDefault();
    if (byId.get(id)?.hold) held.set(e.key, id);
    return;
  }
}

function onKeyUp(e: KeyboardEvent) {
  const id = held.get(e.key);
  if (!id) return;
  held.delete(e.key);
  releases.get(id)?.();
}

// Bubble phase: tools that own keys for a moment (crop mode, popovers, space-to-pan)
// listen in the capture phase and stop or claim the key first.
window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', () => { for (const id of held.values()) releases.get(id)?.(); held.clear(); });
