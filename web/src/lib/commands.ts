// Every command the ⌘K palette can run: keyboard actions, app menu items,
// effects, transitions, text templates and presets, timeline tools, panels and
// the editing commands. Recently run commands come first.

import { ACTIONS, comboLabel, hasAction, keysFor, runAction } from './keymap';
import { editor, LeftTab, toast } from './editor';
import { addText, TEXT_PRESETS } from './actions';
import { addEffectClip, addSticker } from './timeline-actions';
import { LIBRARY_EFFECTS } from './effects';
import { tapFilter } from './filters';
import { TRANSITIONS } from './transitions';
import { TEMPLATES, insertTemplate } from './templates';
import { STICKERS } from './stickers';
import { applyTransition } from './library-actions';
import { TITLES, TEXT_LOOKS } from './text-styles';
import { TOOLS, setTool } from './trim-tools';
import { CLIP_COLORS, setClipColor, setClipsEnabled, toggleTrackLock } from './track-tools';
import { groupClips, ungroupClips } from './groups';
import { breakCompound, closeCompound, makeCompound, openCompound } from './compound';
import { app as appState, openSettings } from './appState';
import { TIGHTEN_LEVELS, tightenSpeech } from './transcript/transcript';
import { LOOKS } from './color/looks';
import { myShaders } from './fx/library';

export type CommandCategory = 'Action' | 'Tool' | 'Edit' | 'Effect' | 'Filter' | 'Transition' | 'Template' | 'Text' | 'Sticker' | 'Panel' | 'App';

export interface Command {
  id: string;
  label: string;
  category: CommandCategory;
  keys?: string;
  /** Extra words that should find it. */
  hint?: string;
  run: () => void;
}

const RECENT_KEY = 'qve.palette.recent';

export function recentIds(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}

function remember(id: string) {
  const next = [id, ...recentIds().filter((x) => x !== id)].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

const sel = () => editor.get().selection;
const keyLabel = (action: string) => { const k = keysFor(action)[0]; return k ? comboLabel(k) : undefined; };

const PANELS: { tab: LeftTab; label: string }[] = [
  { tab: 'media', label: 'Media' }, { tab: 'audio', label: 'Audio' }, { tab: 'text', label: 'Text' }, { tab: 'stickers', label: 'Stickers' },
  { tab: 'effects', label: 'Effects' }, { tab: 'transitions', label: 'Transitions' }, { tab: 'captions', label: 'Captions' }, { tab: 'filters', label: 'Filters' },
];

/** The full command list (built fresh: availability depends on the selection). */
export function allCommands(): Command[] {
  const out: Command[] = [];
  const seen = new Set<string>();
  const add = (c: Command) => { if (!seen.has(c.id)) { seen.add(c.id); out.push(c); } };

  // Editing commands with their own logic first (so they win over the bare shortcut entries).
  for (const l of TIGHTEN_LEVELS) add({ id: 'edit:tighten:' + l.value, label: `Tighten speech: ${l.label} (${l.value} s gaps)`, category: 'Edit', hint: 'remove silences silent gaps between words pauses jump cut trim', run: () => { toast('Tightening speech…'); tightenSpeech(l.value).then(toast, (e) => toast((e as Error).message)); } });
  for (const l of LOOKS) add({ id: 'look:' + l.id, label: `Filter: ${l.name}`, category: 'Filter', hint: `color look grade ${l.group.toLowerCase()} preset lut`, run: () => { tapFilter({ look: l }); } });
  add({ id: 'edit:group', label: 'Group clips', category: 'Edit', keys: keyLabel('group'), hint: 'combine link', run: () => groupClips() });
  add({ id: 'edit:ungroup', label: 'Ungroup', category: 'Edit', keys: keyLabel('ungroup'), run: () => ungroupClips() });
  add({ id: 'edit:compound', label: 'Make compound clip', category: 'Edit', keys: keyLabel('compound'), hint: 'nest nested sequence precompose', run: () => makeCompound() });
  add({ id: 'edit:openCompound', label: 'Open compound clip', category: 'Edit', keys: keyLabel('openCompound'), hint: 'edit inside nest', run: () => openCompound() });
  add({ id: 'edit:closeCompound', label: 'Close compound clip', category: 'Edit', keys: keyLabel('closeCompound'), hint: 'back up', run: () => { if (!closeCompound()) toast('No compound clip is open'); } });
  add({ id: 'edit:breakCompound', label: 'Break apart compound clip', category: 'Edit', hint: 'unnest flatten', run: () => breakCompound() });
  add({ id: 'edit:toggleEnabled', label: 'Enable / disable clip', category: 'Edit', keys: keyLabel('toggleEnabled'), hint: 'mute hide skip', run: () => setClipsEnabled() });
  add({ id: 'edit:lockTrack', label: 'Lock / unlock the selected clip’s track', category: 'Edit', run: () => {
    const c = editor.get().project.clips.find((x) => sel().includes(x.id));
    if (c) toggleTrackLock(c.track); else toast('Select a clip on the track to lock');
  } });
  for (const col of CLIP_COLORS) add({ id: 'edit:color:' + col.id, label: `Label color: ${col.name}`, category: 'Edit', hint: 'tag colour', run: () => setClipColor(sel(), col.id) });
  add({ id: 'edit:color:none', label: 'Label color: none', category: 'Edit', run: () => setClipColor(sel(), null) });

  for (const t of TOOLS) add({ id: 'tool:' + t.id, label: `${t.label} tool`, category: 'Tool', keys: keyLabel(t.action), hint: t.hint, run: () => setTool(t.id) });

  // Every keyboard action that something handles right now.
  for (const a of ACTIONS) {
    if (a.hold || !hasAction(a.id) || a.id === 'palette') continue;
    if (['group', 'ungroup', 'compound', 'openCompound', 'closeCompound', 'toggleEnabled'].includes(a.id) || a.id.startsWith('tool')) continue;
    add({ id: 'action:' + a.id, label: a.label, category: 'Action', keys: keyLabel(a.id), hint: a.group, run: () => runAction(a.id) });
  }

  // App menu items.
  add({ id: 'app:home', label: 'Projects (home screen)', category: 'App', hint: 'open recent', run: () => appState.set({ homeOpen: true }) });
  add({ id: 'app:settings', label: 'Settings…', category: 'App', keys: keyLabel('settings'), hint: 'preferences', run: () => openSettings() });
  add({ id: 'app:shortcuts', label: 'Customize keyboard shortcuts', category: 'App', run: () => openSettings('shortcuts') });
  add({ id: 'app:about', label: 'About Quick Video Editor', category: 'App', run: () => openSettings('about') });
  add({ id: 'app:tour', label: 'Take the tour', category: 'App', hint: 'help intro', run: () => appState.set({ homeOpen: false, tourOpen: true }) });
  add({ id: 'app:shaderlab', label: 'Shader Lab…', category: 'App', hint: 'custom effect transition generator scene glsl code', run: () => { import('./fx/lab').then((m) => m.openLab()); } });
  add({ id: 'app:export', label: 'Export…', category: 'App', keys: keyLabel('export'), hint: 'render save video', run: () => editor.set({ exportOpen: true }) });

  for (const p of PANELS) add({ id: 'panel:' + p.tab, label: `Show ${p.label} panel`, category: 'Panel', hint: 'library', run: () => editor.set({ leftTab: p.tab }) });
  add({ id: 'panel:color', label: 'Show the color look', category: 'Panel', hint: 'grade lut', run: () => editor.set({ rightTab: 'color' }) });

  // Library content.
  for (const e of LIBRARY_EFFECTS) {
    add({
      id: 'effect:' + e.id, label: `Effect: ${e.name}`, category: 'Effect', hint: e.category,
      run: () => {
        addEffectClip(e.id);
      },
    });
  }
  for (const t of TRANSITIONS) add({ id: 'transition:' + t.id, label: `Transition: ${t.name}`, category: 'Transition', hint: t.category, run: () => applyTransition(t.id) });
  for (const d of Object.values({ ...myShaders.get().map, ...editor.get().project.shaders })) {
    const word = d.kind === 'transition' ? 'Transition' : d.kind === 'effect' ? 'Effect' : 'Scene';
    add({ id: 'shader:' + d.id, label: `${word}: ${d.name}`, category: d.kind === 'transition' ? 'Transition' : 'Effect', hint: 'mine custom shader', run: () => { import('./fx/lab').then((m) => m.placeShader(d)); } });
  }
  for (const t of TEMPLATES) add({ id: 'template:' + t.id, label: `Template: ${t.name}`, category: 'Template', hint: `${t.group} text title`, run: () => { insertTemplate(t.id); } });
  for (const t of TEXT_PRESETS) add({ id: 'text:' + t.id, label: `Text: ${t.label}`, category: 'Text', run: () => addText(t.id) });
  for (const t of TITLES) add({ id: 'text:' + t.id, label: `Title: ${t.name}`, category: 'Text', run: () => addText(t.id) });
  for (const l of TEXT_LOOKS) add({ id: 'text:' + l.id, label: `Text look: ${l.name}`, category: 'Text', hint: l.group, run: () => addText(l.id) });
  for (const st of STICKERS) if (!st.emoji) add({ id: 'sticker:' + st.id, label: `Sticker: ${st.name}`, category: 'Sticker', hint: st.category, run: () => { addSticker(st.id); } });
  return out;
}

/** Fuzzy score of `q` in `text` (higher is better; -1 = no match). */
export function score(q: string, text: string): number {
  const t = text.toLowerCase();
  const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let total = 0;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i >= 0) { total += 100 - Math.min(60, i) + (i === 0 || /[\s:(]/.test(t[i - 1]) ? 40 : 0); continue; }
    // Initials ("mcc" = Make compound clip) or letters in order inside one word (with at most two gaps).
    const tokens = t.split(/[^a-z0-9]+/).filter(Boolean);
    const initials = tokens.map((x) => x[0]).join('');
    let gaps = 0;
    if (initials.includes(w)) { total += 45; continue; }
    const inWord = tokens.some((tok) => {
      let last = -1; gaps = 0;
      for (const ch of w) {
        const k = tok.indexOf(ch, last + 1);
        if (k < 0) return false;
        if (last >= 0 && k > last + 1) gaps++;
        last = k;
      }
      return gaps <= 2;
    });
    if (!inWord) return -1;
    total += Math.max(1, 40 - gaps * 8);
  }
  return total;
}

/** Commands matching `q`, best first; with no query: recent ones, then everything. */
export function searchCommands(q: string, list = allCommands()): Command[] {
  const recent = recentIds();
  const rank = (c: Command) => { const i = recent.indexOf(c.id); return i < 0 ? 0 : 30 - i * 2; };
  if (!q.trim()) {
    const byId = new Map(list.map((c) => [c.id, c]));
    const first = recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
    return [...first, ...list.filter((c) => !recent.includes(c.id))];
  }
  return list
    .map((c) => ({ c, s: Math.max(score(q, c.label), score(q, `${c.label} ${c.hint ?? ''} ${c.category}`) - 20) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s + rank(b.c) - (a.s + rank(a.c)))
    .map((x) => x.c);
}

/** Run a command by id (also what an MCP tool would call). */
export function runCommand(id: string, list = allCommands()): boolean {
  const c = list.find((x) => x.id === id);
  if (!c) return false;
  remember(id);
  c.run();
  return true;
}
