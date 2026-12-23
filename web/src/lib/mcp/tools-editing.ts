// Pro editing tools: groups, compound clips, enable / disable, color labels,
// ripple / roll / slip / slide trims and the named undo history. Thin wrappers
// over lib/editing.ts (the same functions the timeline uses).

import { editor } from '../editor';
import { clipEnd } from '../project';
import {
  CLIP_COLORS, breakCompound, closeAllCompounds, cutAt, groupClips, groupMembers, historyEntries, jumpToHistory, makeCompound, nestPath,
  openCompound, renameCompound, rollRange, setClipColor, setClipsEnabled, slideRange, slipRange, ungroupClips, rippleTrimBy, rollCutBy,
  slideBy, slipBy, seqOf,
} from '../editing';
import { trimRange, trimsSource } from '../timeline-actions';
import { bool, defineTools, fail, ids, int, num, obj, reply, str, text } from './registry';
import { clipSummary, findClip, findClips, r3, stamp } from './describe';

const P = () => editor.get().project;
const SIDES = ['start', 'end'] as const;
const side = (s: string): 'l' | 'r' => (s === 'start' ? 'l' : 'r');
const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
const clamped = (want: number, got: number) => (near(want, got) ? '' : ` (limited to ${r3(got)} s by the media or the neighbouring clips)`);
const after = (id: string) => P().clips.find((c) => c.id === id);

defineTools([
  // ---------------------------------------------------------------- groups
  {
    name: 'group_clips', title: 'Group clips', label: (a) => `Grouping ${a.clip_ids.length} clips`,
    input: obj({ clip_ids: ids('Two or more clip ids') }, ['clip_ids']),
    description: 'Group clips so they select, move, trim and delete together (like a title made of several layers). Clips already in a group join the new one.',
    run: (a) => {
      findClips(a.clip_ids);
      const g = groupClips(a.clip_ids);
      if (!g) fail('Group needs two or more clips that are not on locked tracks');
      const members = groupMembers(P(), g);
      return reply(`Grouped ${members.length} clips as ${g}`, { group: g, clip_ids: members.map((c) => c.id) });
    },
  },
  {
    name: 'ungroup_clips', title: 'Ungroup clips', label: () => 'Ungrouping',
    input: obj({ clip_ids: ids('Any clip of each group to dissolve') }, ['clip_ids']),
    description: 'Dissolve the groups the given clips belong to. The clips stay where they are.',
    run: (a) => {
      findClips(a.clip_ids);
      const n = ungroupClips(a.clip_ids);
      if (!n) fail('None of those clips is in a group');
      return text(`Ungrouped ${n} group(s)`);
    },
  },

  // ---------------------------------------------------------------- compound clips
  {
    name: 'make_compound', title: 'Make a compound clip', label: () => 'Making a compound clip',
    input: obj({ clip_ids: ids('Clips to nest'), name: str('Name of the compound clip (default "Compound N")') }, ['clip_ids']),
    description: 'Nest clips into one compound clip in their place (a clip that contains a small timeline). Effects, transitions, speed and trims then apply to the whole thing. break_compound undoes the nesting.',
    run: (a) => {
      findClips(a.clip_ids);
      const id = makeCompound(a.clip_ids, a.name);
      if (!id) fail('Could not make a compound clip from those clips');
      return reply(`Made compound clip ${id}`, clipSummary(after(id!)!));
    },
  },
  {
    name: 'break_compound', title: 'Break apart a compound clip', label: () => 'Breaking apart a compound clip',
    input: obj({ clip_id: str('Compound clip id') }, ['clip_id']),
    description: 'Put the clips inside a compound clip back on the timeline (new tracks are added where they don\'t fit).',
    run: (a) => {
      const c = findClip(a.clip_id);
      if (!seqOf(P(), c)) fail(`${a.clip_id} is not a compound clip`);
      const out = breakCompound(a.clip_id);
      return reply(`Broke apart into ${out.length} clips`, { clip_ids: out });
    },
  },
  {
    name: 'rename_compound', title: 'Rename a compound clip', label: () => 'Renaming a compound clip',
    input: obj({ clip_id: str('Compound clip id'), name: str('New name') }, ['clip_id', 'name']),
    description: 'Rename a compound clip (every copy of it shows the new name).',
    run: (a) => {
      const c = findClip(a.clip_id);
      if (!seqOf(P(), c)) fail(`${a.clip_id} is not a compound clip`);
      if (!String(a.name).trim()) fail('Give a name');
      renameCompound(a.clip_id, a.name);
      return text(`Renamed to "${String(a.name).trim()}"`);
    },
  },
  {
    name: 'open_compound', title: 'Open a compound clip', readOnly: true,
    input: obj({ clip_id: str('Compound clip id') }, ['clip_id']),
    description: 'Show the inside of a compound clip in the timeline, so the other tools edit the clips inside it. close_compound goes back. Export and save always use the whole project.',
    run: (a) => {
      const c = findClip(a.clip_id);
      if (!seqOf(P(), c)) fail(`${a.clip_id} is not a compound clip`);
      openCompound(a.clip_id);
      return text(`Inside "${nestPath().join(' › ')}". describe_timeline shows its clips.`);
    },
  },
  {
    name: 'close_compound', title: 'Close compound clips', readOnly: true, input: obj({}),
    description: 'Go back from inside a compound clip to the main timeline (edits made inside are kept, as one undo step).',
    run: () => {
      if (!nestPath().length) return text('Already on the main timeline');
      closeAllCompounds();
      return text('Back on the main timeline');
    },
  },

  // ---------------------------------------------------------------- enable / labels
  {
    name: 'enable_clips', title: 'Enable or disable clips', label: (a) => (a.enabled ? 'Enabling clips' : 'Disabling clips'),
    input: obj({ clip_ids: ids(), enabled: bool('true = plays and exports, false = skipped in the preview and the export') }, ['clip_ids', 'enabled']),
    description: 'Disable clips (they stay on the timeline but are skipped in the preview and the export) or enable them again.',
    run: (a) => {
      findClips(a.clip_ids);
      setClipsEnabled(a.clip_ids, a.enabled);
      return text(`${a.enabled ? 'Enabled' : 'Disabled'} ${a.clip_ids.length} clip(s)`);
    },
  },
  {
    name: 'label_clips', title: 'Color-label clips', label: () => 'Labeling clips',
    input: obj({ clip_ids: ids(), color: str('Label color, or "none" to clear', [...CLIP_COLORS.map((c) => c.id), 'none']) }, ['clip_ids', 'color']),
    description: `Give clips a color label to organize the timeline (${CLIP_COLORS.map((c) => c.id).join(', ')}).`,
    run: (a) => {
      findClips(a.clip_ids);
      setClipColor(a.clip_ids, a.color === 'none' ? null : a.color);
      return text(a.color === 'none' ? `Cleared the label on ${a.clip_ids.length} clip(s)` : `Labeled ${a.clip_ids.length} clip(s) ${a.color}`);
    },
  },

  // ---------------------------------------------------------------- trims
  {
    name: 'ripple_trim', title: 'Ripple trim', label: () => 'Ripple trim',
    input: obj({
      clip_id: str('Clip id'), edge: str('Which edge to move', SIDES),
      by: num('Seconds to move the edge: negative = earlier, positive = later. Trimming the end by -2 makes the clip 2 s shorter.'),
    }, ['clip_id', 'edge', 'by']),
    description: 'Trim a clip\'s start or end; the later clips on the same track move to stay attached (no gap, no overlap). Works on any track.',
    run: (a) => {
      const c = findClip(a.clip_id);
      const s = side(a.edge);
      const { lo, hi } = trimRange(P(), c, s, true);
      const from = s === 'l' ? c.start : clipEnd(c);
      const want = from + a.by;
      rippleTrimBy(c.id, s, a.by);
      const n = after(c.id)!;
      const got = Math.max(lo, Math.min(hi, want)) - from;
      return reply(`Ripple trimmed the ${a.edge} by ${r3(got)} s${clamped(a.by, got)}`, clipSummary(n));
    },
  },
  {
    name: 'roll_edit', title: 'Roll edit', label: () => 'Roll edit',
    input: obj({
      clip_id: str('A clip on one side of the cut'), edge: str('Which edge of that clip is the cut', SIDES),
      by: num('Seconds to move the cut: negative = earlier, positive = later'),
    }, ['clip_id', 'edge', 'by']),
    description: 'Move the cut between two touching clips: one gets longer, the other shorter, and nothing else moves.',
    run: (a) => {
      const c = findClip(a.clip_id);
      const cut = cutAt(P(), c, side(a.edge));
      if (!cut) fail(`No clip touches the ${a.edge} of ${a.clip_id}; roll needs two clips that meet at a cut`);
      const { lo, hi } = rollRange(P(), cut!.left, cut!.right);
      const from = clipEnd(cut!.left);
      const got = Math.max(lo, Math.min(hi, from + a.by)) - from;
      rollCutBy(c.id, side(a.edge), a.by);
      return reply(`Moved the cut to ${stamp(from + got)}${clamped(a.by, got)}`, { left: clipSummary(after(cut!.left.id)!), right: clipSummary(after(cut!.right.id)!) });
    },
  },
  {
    name: 'slip_clip', title: 'Slip a clip', label: () => 'Slip',
    input: obj({ clip_id: str('Video, audio or compound clip id'), by: num('Source seconds: positive shows later footage, negative earlier') }, ['clip_id', 'by']),
    description: 'Change which part of the source a clip shows without moving it or changing its length.',
    run: (a) => {
      const c = findClip(a.clip_id);
      if (!trimsSource(c)) fail('Slip works on video, audio and compound clips');
      const { lo, hi } = slipRange(c);
      const got = Math.max(lo, Math.min(hi, a.by));
      if (near(got, 0)) fail(lo === 0 && hi === 0 ? 'The clip already shows its whole source, so there is nothing to slip. Trim it first.' : `Can't slip further that way (range ${r3(lo)} to ${r3(hi)} s)`);
      slipBy(c.id, a.by);
      return reply(`Slipped by ${r3(got)} s${clamped(a.by, got)}`, clipSummary(after(c.id)!));
    },
  },
  {
    name: 'slide_clip', title: 'Slide a clip', label: () => 'Slide',
    input: obj({ clip_id: str('Clip id'), by: num('Timeline seconds: positive = later, negative = earlier') }, ['clip_id', 'by']),
    description: 'Move a clip between its neighbours: the clip before it and the clip after it trim to fill, so the total length stays the same.',
    run: (a) => {
      const c = findClip(a.clip_id);
      const { lo, hi } = slideRange(P(), c);
      const got = Math.max(lo, Math.min(hi, a.by));
      if (near(got, 0)) fail(`Can't slide that way: the neighbouring clips have no room (range ${r3(lo)} to ${r3(hi)} s)`);
      slideBy(c.id, a.by);
      return reply(`Slid by ${r3(got)} s${clamped(a.by, got)}`, clipSummary(after(c.id)!));
    },
  },

  // ---------------------------------------------------------------- history
  {
    name: 'list_history', title: 'List the undo history', readOnly: true,
    input: obj({ limit: int('Most recent steps to list (default 30)', { min: 1, max: 100 }) }),
    description: 'The named undo history (the History panel): every step, which one is current and which are undone (redo). Use jump_history to go to a step.',
    run: (a) => {
      const all = historyEntries();
      const list = all.slice(-(a.limit ?? 30));
      const cur = all.find((e) => e.current)!;
      return reply(`${all.length} states; current is ${cur.index} (${cur.label})`, list.map((e) => ({
        index: e.index, label: e.label, ...(e.current ? { current: true } : {}), ...(e.undone ? { undone: true } : {}),
        ...(e.at ? { at: new Date(e.at).toISOString() } : {}),
      })));
    },
  },
  {
    name: 'jump_history', title: 'Jump to a history step', readOnly: true,
    input: obj({ index: int('Step index from list_history', { min: 0 }) }, ['index']),
    description: 'Undo or redo as many steps as needed to get back to a step of list_history.',
    run: (a) => {
      const all = historyEntries();
      if (a.index >= all.length) fail(`There are only ${all.length} steps (0–${all.length - 1})`);
      jumpToHistory(a.index);
      return text(`Now at step ${a.index}: ${all[a.index].label}`);
    },
  },
]);
