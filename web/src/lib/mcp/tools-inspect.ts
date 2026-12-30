// Inspect tools: the project, media, clips, transcript and the libraries
// (effects, transitions, text looks, templates, layouts, audio, export presets).

import { clipEnd } from '../project';
import { LIBRARY_EFFECTS } from '../effects';
import { TRANSITIONS, DEFAULT_TRANSITION_DUR } from '../transitions';
import { ANIMATIONS } from '../animations';
import { BUNDLED, FONT_CATEGORIES, installedFonts } from '../fonts';
import { LOOK_GROUPS, TEXT_LOOKS, TITLES } from '../text-styles';
import { TEXT_PRESETS } from '../actions';
import { TEMPLATES, TEMPLATE_DURATION } from '../templates';
import { LAYOUTS } from '../layouts';
import { STICKERS } from '../stickers';
import { FX_LIST, AUDIO_PRESETS, EQ_PRESETS, VOICE_IDS, ROLES } from '../audio/fx';
import { listSfx } from '../library-actions';
import { CAPTION_STYLES, LANGUAGES, captionClips, transcribeEdit } from '../ai/captions';
import { PRESETS } from '../../components/export/presets';
import { bool, defineTools, fail, num, obj, reply, str, text } from './registry';
import { describeTimeline, findClip, mediaSummary, projectSummary, r3 } from './describe';
import { WAIT_DEFAULT, getJob, jobState, listJobs, cancelJob, startJob, waitJob } from './jobs';

const none = obj({});
const waitArg = num(`Seconds to wait for the result before returning a job id (default ${WAIT_DEFAULT}, 0 = return at once)`, { min: 0, max: 600 });

defineTools([
  {
    name: 'describe_timeline', title: 'Describe the timeline', readOnly: true, input: none,
    description: 'A readable summary of the open edit: canvas, every track (top layer first) with its clips, times (m:ss.s), clip ids, effects, transitions and markers. Start here.',
    run: () => text(describeTimeline()),
  },
  {
    name: 'get_project', title: 'Get the project', readOnly: true, input: none,
    description: 'The open edit as compact JSON: canvas {w,h,aspect,fps}, duration, playhead, selection, tracks (id, type media|text|audio|effect, main = the bottom video track), clips (id, kind, track, start/end/dur in timeline seconds, media + source in/out, text, and only the settings that differ from the defaults), markers. Use the ids with the edit tools.',
    run: () => reply('Project', projectSummary()),
  },
  {
    name: 'get_clip', title: 'Get one clip', readOnly: true,
    input: obj({ clip_id: str('Clip id') }, ['clip_id']),
    description: 'Every setting of one clip as JSON (position, scale, crop, mask, color adjust, effects with params, keyframes, audio rack, text style...). Use it before fine edits with set_clip_properties / set_keyframes.',
    run: ({ clip_id }) => {
      const c = findClip(clip_id);
      return reply(`Clip ${c.id}`, { ...c, end: r3(clipEnd(c)) });
    },
  },
  {
    name: 'list_media', title: 'List media', readOnly: true, input: none,
    description: 'Media files already in the editor\'s library: name (use it as `media` in add_to_timeline / add_music), kind video|image|audio, duration (s), size, fps, whether it has sound, and how many timeline clips use it. Bring new local files in with import_media.',
    run: () => { const m = mediaSummary(); return reply(m.length ? `${m.length} media file(s)` : 'The media library is empty; use import_media with local file paths.', m); },
  },
  {
    name: 'get_transcript', title: 'Get the transcript', readOnly: true,
    input: obj({
      transcribe: bool('If there are no captions yet, transcribe the speech now (on-device, without adding captions). Default false.'),
      language: str('Spoken language code for transcribe (default auto)'),
      wait_seconds: waitArg,
    }),
    description: 'What is said and when: the caption lines on the Captions track with timeline times. With transcribe=true and no captions, it runs speech recognition on the edit\'s talking clips and returns timed phrases instead (nothing is added to the timeline). Use it to find the best moments, topics for chapter markers, or what to cut.',
    run: async (a, ctx) => {
      const caps = captionClips();
      if (caps.length) return reply(`${caps.length} caption lines`, caps.map((c) => ({ start: r3(c.start), end: r3(clipEnd(c)), text: c.text?.content ?? '', id: c.id })));
      if (!a.transcribe) return text('There are no captions yet. Call get_transcript with transcribe=true, or generate_captions to add them.');
      const job = startJob('transcript', 'Transcribing', ctx.client, async (progress, signal) => {
        const { words, language } = await transcribeEdit(a.language || 'auto', progress, signal);
        const lines: { start: number; end: number; text: string }[] = [];
        let cur: typeof lines[number] | null = null;
        for (const w of words) {
          if (!cur || w.t0 - cur.end > 0.6 || cur.text.split(' ').length >= 12 || /[.!?]$/.test(cur.text)) { cur = { start: r3(w.t0), end: r3(w.t1), text: w.text }; lines.push(cur); }
          else { cur.text += ' ' + w.text; cur.end = r3(w.t1); }
        }
        return reply(`Transcript (${language ?? 'unknown language'}), ${words.length} words`, lines);
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'get_job_status', title: 'Job status', readOnly: true,
    input: obj({ job_id: str('Job id returned by a long task'), wait_seconds: waitArg }, ['job_id']),
    description: 'Status of a long task (captions, filler-word cuts, auto reframe, stabilize, motion tracking, transcript): running with progress, or its final result. Waits up to wait_seconds for it to finish. For exports use get_export_status.',
    run: async (a, ctx) => {
      const j = getJob(a.job_id);
      if (!j) return reply(`No job ${a.job_id}. Known jobs:`, listJobs().map(jobState));
      return waitJob(j, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'cancel_job', title: 'Cancel a job', readOnly: true,
    input: obj({ job_id: str('Job id') }, ['job_id']),
    description: 'Stop a running long task (captions, reframe, tracking...). Exports: use cancel_export.',
    run: (a) => (cancelJob(a.job_id) ? text(`Canceling ${a.job_id}`) : text(`${a.job_id} is not running`)),
  },

  // ---------------------------------------------------------------- libraries
  {
    name: 'list_effects', title: 'List video effects', readOnly: true,
    input: obj({ category: str('Only this category (Photo, Blur, Retro, Glitch, Light, Motion, Distort, Color, Frame)') }),
    description: 'Video effects for apply_effect: id, name, category, params (key, min, max, default) and, for some, named styles (ready-made params). Effects are layers on the timeline that change everything below them, or go on single clips.',
    run: (a) => {
      const list = LIBRARY_EFFECTS.filter((e) => !a.category || e.category.toLowerCase() === String(a.category).toLowerCase());
      if (!list.length) fail(`No effect category "${a.category}". Categories: ${[...new Set(LIBRARY_EFFECTS.map((e) => e.category))].join(', ')}`);
      return reply(`${list.length} effects`, list.map((e) => ({ id: e.id, name: e.name, category: e.category, params: e.params.map((p) => ({ key: p.key, min: p.min, max: p.max, def: p.def })), ...(e.styles ? { styles: e.styles.map((s) => s.name) } : {}) })));
    },
  },
  {
    name: 'list_transitions', title: 'List transitions', readOnly: true, input: none,
    description: `Transitions for apply_transition: id, name, category. They play across a cut between two touching clips on a track (default ${DEFAULT_TRANSITION_DUR} s).`,
    run: () => reply(`${TRANSITIONS.length} transitions`, TRANSITIONS.map((t) => ({ id: t.id, name: t.name, category: t.category }))),
  },
  {
    name: 'list_animations', title: 'List animations', readOnly: true, input: none,
    description: 'Clip animations for apply_animation: id, name, kinds (in = entrance, out = exit, loop = repeating) and whether they only work on text.',
    run: () => reply(`${ANIMATIONS.length} animations`, ANIMATIONS.map((a) => ({ id: a.id, name: a.name, kinds: a.kinds, ...(a.textOnly ? { textOnly: true } : {}) }))),
  },
  {
    name: 'list_text_styles', title: 'List text styles', readOnly: true,
    input: obj({ group: str('Only the looks of this group', LOOK_GROUPS.map((g) => g.id)), query: str('Only looks whose name contains this') }),
    description: 'Ids for the `style` of add_text and for captions: looks (one-click text styles; without group or query, only the group sizes and the basic ones), basic presets (title, subtitle, caption, outline, lower, serif), multi-line titles (lower thirds, countdown...) and caption styles for generate_captions.',
    run: (a) => {
      const q = String(a.query ?? '').toLowerCase(), group = a.group ?? (q ? undefined : 'basic');
      return reply('Text styles', {
        looks: TEXT_LOOKS.filter((l) => (!group || l.group === group) && l.name.toLowerCase().includes(q)).map((l) => ({ id: l.id, name: l.name, group: l.group })),
        ...(q || a.group ? {} : {
          groups: LOOK_GROUPS.map((g) => ({ id: g.id, looks: TEXT_LOOKS.filter((l) => l.group === g.id).length })),
          presets: TEXT_PRESETS.map((p) => ({ id: p.id, name: p.label })),
          titles: TITLES.map((t) => ({ id: t.id, name: t.name, clips: t.clips.length })),
          captionStyles: CAPTION_STYLES.map((c) => ({ id: c.id, name: c.label, highlight: c.mode ?? 'color' })),
          captionLanguages: LANGUAGES.map((l) => l.value),
        }),
      });
    },
  },
  {
    name: 'list_fonts', title: 'List fonts', readOnly: true,
    input: obj({ query: str('Only names containing this'), category: str('Only this kind', FONT_CATEGORIES.map((c) => c.id)), installed: bool("Also the fonts installed on this computer (they may be missing on another one)") }),
    description: `Fonts for the \`font\` of a text clip. ${BUNDLED.length} come with the app and look the same on every computer: bold (headlines), sans, serif, fun, hand, script, retro, mono. Set installed to include the computer's own.`,
    run: async (a) => {
      const q = String(a.query ?? '').toLowerCase(), hit = (n: string) => n.toLowerCase().includes(q);
      const ours = BUNDLED.filter((f) => hit(f.name) && (!a.category || f.cat === a.category)).map((f) => ({ name: f.name, category: f.cat }));
      const have = new Set(BUNDLED.map((f) => f.name));
      const own = a.installed && !a.category ? (await installedFonts()).filter((n) => hit(n) && !have.has(n)) : undefined;
      return reply(`${ours.length + (own?.length ?? 0)} fonts`, { fonts: ours, ...(own ? { installed: own } : {}) });
    },
  },
  {
    name: 'list_templates', title: 'List templates', readOnly: true, input: none,
    description: `Designed overlays for apply_template (lower thirds, titles, social, quotes, chapters, info cards; text plus shapes, animated, ${TEMPLATE_DURATION} s by default). \`texts\` are the placeholder lines in order: pass replacements in apply_template.texts.`,
    run: () => reply(`${TEMPLATES.length} templates`, TEMPLATES.map((t) => ({
      id: t.id, name: t.name, group: t.group, dur: t.dur ?? TEMPLATE_DURATION,
      texts: t.els.filter((e) => e.t === 'text').map((e) => (e as { style: { content?: string } }).style.content ?? ''),
    }))),
  },
  {
    name: 'list_layouts', title: 'List layouts', readOnly: true, input: none,
    description: 'Split-screen and picture-in-picture layouts for apply_layout: id, name, group and how many clips they show.',
    run: () => reply(`${LAYOUTS.length} layouts`, LAYOUTS.map((l) => ({ id: l.id, name: l.name, group: l.group, clips: l.n }))),
  },
  {
    name: 'list_stickers', title: 'List stickers', readOnly: true,
    input: obj({ category: str('Only this category') }),
    description: 'Built-in stickers (emoji and shapes) for add_sticker: id, name, category.',
    run: (a) => {
      const list = STICKERS.filter((s) => !a.category || s.category.toLowerCase() === String(a.category).toLowerCase());
      if (!list.length) fail(`No sticker category "${a.category}". Categories: ${[...new Set(STICKERS.map((s) => s.category))].join(', ')}`);
      return reply(`${list.length} stickers`, list.map((s) => ({ id: s.id, name: s.name, category: s.category })));
    },
  },
  {
    name: 'list_audio_effects', title: 'List audio effects', readOnly: true, input: none,
    description: 'Audio tools: rack effects for add_audio_effect (id, params with ranges), whole-clip presets for apply_audio_preset (clear voice, podcast, music under voice...), EQ presets (pass as params of the "eq" effect), voice changers (set_clip_audio voice) and roles (set_audio_role).',
    run: () => reply('Audio effects', {
      effects: FX_LIST.map((f) => ({ id: f.id, name: f.name, group: f.group, hint: f.hint, params: f.params.map((p) => ({ key: p.key, min: p.min, max: p.max, def: p.def, ...(p.unit ? { unit: p.unit } : {}), ...(p.anim ? { moves: true } : {}) })) })),
      presets: AUDIO_PRESETS.map((p) => ({ id: p.id, name: p.name, role: p.role, hint: (p as { hint?: string }).hint })),
      eqPresets: EQ_PRESETS.map((p) => ({ id: p.id, name: p.name, params: p.params })),
      voices: VOICE_IDS,
      roles: ROLES.map((r) => ({ id: r.id, hint: r.hint })),
    }),
  },
  {
    name: 'list_sound_effects', title: 'List sound effects', readOnly: true, input: none,
    description: 'Built-in sound effects (whoosh, pop, ding, riser...) for add_sfx: id, name, category, duration.',
    run: async () => { const l = await listSfx(); return reply(`${l.length} sound effects`, l.map((s) => ({ id: s.id, name: s.name, category: s.category, duration: s.duration }))); },
  },
  {
    name: 'list_export_presets', title: 'List export presets', readOnly: true, input: none,
    description: 'One-click export presets for export: id, label, output size, frame rate cap, format. Presets with an aspect (e.g. TikTok 9:16) letterbox an edit of another shape unless you set_canvas to that aspect first.',
    run: () => reply('Export presets', PRESETS.filter((p) => p.id !== 'custom').map((p) => ({ id: p.id, label: p.label, aspect: p.aspect, size: p.aspect ? `${p.w}x${p.h}` : `short side ${p.w}`, fps: 'fixed' in p.fps ? p.fps.fixed : `≤${p.fps.max}`, format: p.format }))),
  },
]);

