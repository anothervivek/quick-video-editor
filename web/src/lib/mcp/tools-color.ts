// MCP tools for color (lib/color): one-click auto / match color, copy / paste
// color, reset, and scope numbers so an assistant can check its own grade.
// Thin wrappers over the same functions the Color panel uses.

import { editor } from '../editor';
import { seek } from '../actions';
import {
  autoColor, clipColorStats, copyColor, matchColor, measurePreview, pasteColor, resetColor, setExposureOverlay, setScopePrefs, toggleScopes,
} from '../color';
import { LOOKS, applyLook, lookOf, parseLookCode } from '../color/looks';
import { filterSpans } from '../filters';
import { clipEnd, isFilter } from '../project';
import { bool, defineTools, fail, ids, num, obj, reply, str, text } from './registry';
import { clipSummary, findClip, findClips, r3 } from './describe';

const gradable = (id: string) => {
  const c = findClip(id);
  if ((c.kind !== 'video' && c.kind !== 'image') || !c.media) fail(`Clip ${id} is ${c.kind}; color tools work on video and photo clips`);
  return c;
};

const stats = (s: Awaited<ReturnType<typeof clipColorStats>>) => ({
  luma: { low: r3(s.y02), median: r3(s.y50), high: r3(s.y98), mean: r3(s.yMean) },
  cast: { a: r3(s.a), b: r3(s.b), note: 'Oklab mean: a>0 magenta, a<0 green, b>0 warm/yellow, b<0 cool/blue; near 0 = neutral' },
  highlightCast: { a: r3(s.hiA), b: r3(s.hiB) },
  chroma: r3(s.C),
  meanRGB: s.rgb.map(r3),
});

defineTools([
  {
    name: 'auto_color', title: 'Auto color', label: () => 'Auto color',
    input: obj({
      clip_ids: ids('Video or photo clips to correct'),
      strength: num('How strong, 0..1 (default 1)', { min: 0, max: 1 }),
    }, ['clip_ids']),
    description: 'One-click color correction, like the Color panel\'s Auto color: white balance from gray/white areas (left as shot when there are none), exposure and contrast brought into a healthy range, a gentle saturation fix. Written into each clip\'s Adjust settings, so it can be fine-tuned with set_clip_properties. Returns before/after numbers.',
    run: async (a) => {
      a.clip_ids.forEach(gradable);
      const r = await autoColor(a.clip_ids, { strength: a.strength, compare: false });
      const out = r.map(({ id, result: { report: x } }) => ({
        id, whiteBalanced: x.whiteBalanced,
        luma: { before: x.lumaBefore.map(r3), after: x.lumaAfter.map(r3) },
        chroma: { before: r3(x.chromaBefore), after: r3(x.chromaAfter) },
      }));
      const weak = out.filter((x) => !x.whiteBalanced).length;
      return reply(`Auto color applied to ${out.length} clip${out.length === 1 ? '' : 's'}${weak ? ` (${weak} had no gray or white areas, white balance left as shot)` : ''}`, out);
    },
  },
  {
    name: 'match_color', title: 'Match color to a reference clip', label: () => 'Matching color',
    input: obj({
      clip_ids: ids('Clips to change'),
      reference_id: str('The clip whose look they should follow'),
      time: num('Timeline time of the reference frame (default: the playhead if it is over the reference, else its middle)', { min: 0 }),
    }, ['clip_ids', 'reference_id']),
    description: 'Make clips\' color follow a reference clip as it looks in the edit (its own grade included): lightness level and spread, overall cast, white point, colorfulness. Good for making shots from different cameras match. Returns the color difference before and after (Oklab x100; under ~3 is hard to see).',
    run: async (a) => {
      gradable(a.reference_id);
      a.clip_ids.forEach(gradable);
      const r = await matchColor(a.clip_ids, a.reference_id, { time: a.time, compare: false });
      const out = r.map(({ id, result: x }) => ({ id, differenceBefore: r3(x.before), differenceAfter: r3(x.after) }));
      return reply(`Matched ${out.length} clip${out.length === 1 ? '' : 's'} to ${a.reference_id}`, out);
    },
  },
  {
    name: 'copy_color', title: 'Copy one clip\'s color to others', label: () => 'Pasting color',
    input: obj({ from_id: str('Clip to copy the color settings from'), to_ids: ids('Clips to give the same color settings') }, ['from_id', 'to_ids']),
    description: 'Give clips exactly the color settings of another clip: filter/LUT, light, color, wheels, curves, HSL and their keyframes (Copy color + Paste color).',
    run: async (a) => {
      gradable(a.from_id);
      copyColor(a.from_id);
      const n = pasteColor(a.to_ids.filter((x: string) => x !== a.from_id));
      return text(`Copied the color of ${a.from_id} to ${n} clip${n === 1 ? '' : 's'}`);
    },
  },
  {
    name: 'reset_color', title: 'Reset color', destructive: true, label: () => 'Resetting color',
    input: obj({ clip_ids: ids('Clips to reset') }, ['clip_ids']),
    description: 'Put clips\' color settings (Adjust: filter, light, color, wheels, curves, HSL and their keyframes) back to neutral.',
    run: async (a) => {
      findClips(a.clip_ids);
      resetColor(a.clip_ids);
      return text(`Reset the color of ${a.clip_ids.length} clip${a.clip_ids.length === 1 ? '' : 's'}`);
    },
  },
  {
    name: 'measure_color', title: 'Color numbers (scopes)', readOnly: true,
    input: obj({
      clip_id: str('Measure this clip alone, as it looks in the edit (its own grade). Leave out to measure the whole preview frame.'),
      time: num('Timeline time (default: the playhead)', { min: 0 }),
    }),
    description: 'The numbers a colorist reads off the scopes, to check a grade without looking: luma levels (0 = black, 1 = white; a healthy shot spans roughly 0.05..0.95), clipped shadows/highlights, color cast and saturation. With clip_id, one clip as graded; without, the composed preview frame (all layers).',
    run: async (a) => {
      if (a.clip_id) {
        gradable(a.clip_id);
        return reply(`Color of ${a.clip_id}`, stats(await clipColorStats(a.clip_id, a.time)));
      }
      if (a.time !== undefined) seek(a.time);
      const m = await measurePreview(3000);
      return reply(`Preview frame at ${r3(editor.get().time)} s`, m);
    },
  },
  {
    name: 'show_scopes', title: 'Show scopes / exposure overlay', readOnly: true,
    input: obj({
      open: bool('Show (true) or hide (false) the scopes next to the player'),
      kind: str('Which scope to show', ['waveform', 'parade', 'vectorscope', 'histogram']),
      overlay: str('Exposure overlay on the player', ['none', 'falsecolor', 'zebra']),
      zebra: num('Zebra threshold in IRE when overlay is zebra (default 95)', { min: 50, max: 100 }),
    }),
    description: 'Show or hide the video scopes (waveform, RGB parade, vectorscope, histogram) and the false color / zebra exposure overlays for the person watching. measure_color gives the same information as numbers.',
    run: async (a) => {
      if (a.open !== undefined) toggleScopes(a.open);
      if (a.kind) setScopePrefs({ kinds: [a.kind] });
      if (a.overlay) setExposureOverlay(a.overlay, a.zebra);
      return text('Done');
    },
  },
  {
    name: 'list_looks', title: 'List color looks', readOnly: true,
    input: obj({}),
    description: 'The built-in color looks (Filters tab): id, name and group (Cinematic, Film, Vintage, Moody, Portrait, Vivid, B&W). Apply one with apply_look.',
    run: () => reply(`${LOOKS.length} looks`, LOOKS.map((l) => ({ id: l.id, name: l.name, group: l.group }))),
  },
  {
    name: 'apply_look', title: 'Apply a color look', label: (a) => (a.look === 'none' ? 'Remove look' : `Look: ${a.look ?? 'shared code'}`),
    input: obj({
      look: str('Look id from list_looks, or "none" to take the look off', ['none', ...LOOKS.map((l) => l.id)]),
      code: str('Instead of look: a shared look code (starts with QVE-LOOK1:)'),
      amount: num('Strength 1..100 (default 100)', { min: 1, max: 100 }),
      clip_ids: ids('Only while these videos or photos play (default: the whole edit)'),
    }),
    description: 'Color the picture with a look, as a filter layer on the timeline like the Filters tab: one layer over the whole edit, or over the time the given clips play (it colors everything below it there). Replaces the filter layers already in that stretch. The clips\' own corrections (auto color, exposure fixes) stay underneath. The layer can be moved, trimmed, or removed with look "none" or delete_clips.',
    run: (a) => {
      if (!a.look && !a.code) fail('Give look (an id from list_looks) or code');
      if (a.clip_ids) a.clip_ids.forEach(gradable);
      const look = a.code ? { id: 'code', ...parseLookCode(a.code) } : LOOKS.find((l) => l.id === a.look) ?? null;
      const p = editor.get().project;
      const over = (a.clip_ids ? findClips(a.clip_ids) : p.clips.filter((c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'compound')).sort((x, y) => x.start - y.start);
      if (!over.length) fail('Add a video or photo first');
      // Neighbouring clips share a layer; without clip_ids the whole edit is one.
      const spans: { start: number; end: number }[] = [];
      for (const c of over) {
        const last = spans.at(-1);
        if (last && (!a.clip_ids || c.start < last.end + 0.05)) last.end = Math.max(last.end, clipEnd(c));
        else spans.push({ start: c.start, end: clipEnd(c) });
      }
      // Edits from before filter layers keep looks on the clips themselves: "none" takes those off too.
      const old = look ? [] : over.filter((c) => lookOf(c)).map((c) => c.id);
      const before = p.clips.filter(isFilter).length;
      const made = filterSpans(look && { look }, spans, a.amount ?? 100);
      if (old.length) applyLook(null, 100, old);
      const now = editor.get().project;
      if (!look) return text(before > now.clips.filter(isFilter).length || old.length ? 'Look removed' : 'There was no look there');
      const under = now.clips.filter((c) => isFilter(c) && !made.includes(c.id) && spans.some((s) => c.start < s.end - 0.05 && clipEnd(c) > s.start + 0.05));
      return reply(`${look.name} on ${made.length} filter layer${made.length === 1 ? '' : 's'}${under.length ? `. A longer filter layer is on there too (${under.map((c) => c.id).join(', ')}): the two add up` : ''}`, made.map((id) => clipSummary(findClip(id))));
    },
  },
]);
