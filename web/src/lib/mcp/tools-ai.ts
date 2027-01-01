// AI tools (all on-device): captions, silence and filler-word removal, scene
// detection, beats, background removal, auto reframe, stabilize, motion
// tracking. Long ones run as jobs (see jobs.ts).

import { editor, setProject } from '../editor';
import { select } from '../actions';
import { Clip, clipEnd, ASPECT_PRESETS, projectDuration, soundless } from '../project';
import { localTimeOf, sourceSpan } from '../anim';
import { mainTrack } from '../timeline-actions';
import {
  CAPTION_STYLES, CaptionOptions, CAPTION_POSITIONS, DEFAULT_CAPTION_OPTIONS, LANGUAGES, captionClips, clearCaptions,
  generateCaptions, removeFillerWordsFromCaptions, restyleCaptions,
} from '../ai/captions';
import { DEFAULT_SILENCE, cutFillerWords, markBeats, removeSilences, splitScenes } from '../ai/smart';
import { aiApi } from '../ai/api';
import { addStroke } from '../ai/brush';
import { needsMatte } from '../matte';
import { cancelUpscale, upscaleClip, upscaleIssue } from '../ai/upscale';
import { cutToBeats, musicFor } from '../audio/beats';
import { autoReframe, cancelReframe, reframeState } from '../ai/reframe';
import { cancelTracking, trackMotion, trackState } from '../ai/tracking';
import { ensureStab, stabKey } from '../stabilize';
import { DEFAULT_SHORT_OPTIONS, cancelShorts, findShorts, makeShorts } from '../shorts/shorts';
import { arr, bool, defineTools, fail, ids, int, num, obj, reply, str, text } from './registry';
import { clipSummary, findClip, findClips, r3, stamp } from './describe';
import { WAIT_DEFAULT, startJob, waitJob } from './jobs';

const P = () => editor.get().project;
const waitArg = num(`Seconds to wait before returning a job id to poll (default ${WAIT_DEFAULT})`, { min: 0, max: 600 });
const hasAudio = (c: Clip) => c.kind === 'audio' || (c.kind === 'video' && !!editor.get().media.find((m) => m.name === c.media)?.hasAudio);

/** Talking clips to work on: the given ids, or the main track's clips with sound (else every clip with sound). */
function speechClips(idList?: string[]): Clip[] {
  if (idList) {
    const c = findClips(idList).filter((x) => x.media && !soundless(x) && (x.kind === 'video' || x.kind === 'audio'));
    if (!c.length) fail('Those clips have no sound to analyze (video or audio clips only)');
    return c;
  }
  const p = P();
  const main = mainTrack(p);
  let c = p.clips.filter((x) => x.track === main?.id && x.media && !soundless(x) && hasAudio(x));
  if (!c.length) c = p.clips.filter((x) => x.media && !soundless(x) && hasAudio(x));
  if (!c.length) fail('No clip with sound on the timeline');
  return c.sort((a, b) => b.start - a.start); // last first: cuts don't move clips still to do
}

/** Run a selection-based editor function on one clip. */
async function onClip<T>(id: string, fn: () => Promise<T>): Promise<T> {
  select([id]);
  return fn();
}

const styleIds = CAPTION_STYLES.map((s) => s.id);

defineTools([
  {
    name: 'find_shorts', title: 'Find moments for shorts', label: () => 'Finding moments for shorts',
    input: obj({
      min: num('Shortest length in seconds (default 28)', { min: 5, max: 170 }), max: num('Longest length in seconds (default 60)', { min: 8, max: 180 }),
      count: int('How many (default 5)', { min: 1, max: 20 }), language: str('Spoken language code or "auto" (default)', LANGUAGES.map((l) => l.value)), wait_seconds: waitArg,
    }),
    description: 'Listen to the open edit (on-device) and list the moments that work on their own as shorts, best first: start, end, score, title, text and why. Changes nothing. Judge them yourself, or pick your own ranges from get_transcript, then call make_shorts.',
    run: (a, ctx) => {
      const min = a.min ?? 28, max = a.max ?? 60;
      if (max <= min) fail('max must be more than min');
      const job = startJob('shorts', 'Finding moments for shorts', ctx.client, async (progress, signal) => {
        const found = await findShorts({ min, max, count: a.count ?? 5, language: a.language }, progress, signal);
        return reply(`${found.length} moments`, found.map((m) => ({ start: r3(m.t0), end: r3(m.t1), score: m.score, title: m.title, why: m.reasons, text: m.text })));
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'make_shorts', title: 'Make shorts', label: (a) => `Making ${a.moments?.length ?? ''} shorts`,
    input: obj({
      moments: arr(obj({ start: num('Timeline time', { min: 0 }), end: num('Timeline time', { min: 0 }), title: str('Title shown at the start, and the project\'s name') }, ['start', 'end', 'title']), 'What to make', { min: 1, max: 20 }),
      aspect: str('Shape (default 9:16)', ['9:16', '4:5', '1:1']), follow: bool('Keep the person in the picture (default true)'),
      captions: bool('Word-by-word captions (default true)'), caption_style: str('Caption style id (default "hype")', styleIds),
      show_title: bool('Show the title for the first seconds (default true)'), cut_pauses: bool('Cut long pauses (default true)'),
      export: bool('Also export a video of each (default false: only save projects)'), wait_seconds: waitArg,
    }, ['moments']),
    description: 'Make a vertical short of each moment of the open edit. Each is saved as a project of its own ("Short - title"), cut to its moment, framed on whoever is talking, with captions and a title. The open edit is not changed. Start and end on whole sentences.',
    run: (a, ctx) => {
      const end = projectDuration(P());
      for (const m of a.moments) if (m.end - m.start < 1 || m.start >= end) fail(`"${m.title}" needs at least 1 s inside the edit (it is ${stamp(end)} long)`);
      const job = startJob('shorts', 'Making shorts', ctx.client, async (progress, signal) => {
        const made = await makeShorts(a.moments.map((m: { start: number; end: number; title: string }) => ({ t0: m.start, t1: Math.min(end, m.end), title: m.title })), {
          aspect: a.aspect ?? '9:16', follow: a.follow ?? true, captions: a.captions ?? true, captionStyle: a.caption_style ?? DEFAULT_SHORT_OPTIONS.captionStyle, title: a.show_title ?? true, pauses: a.cut_pauses === false ? 0 : DEFAULT_SHORT_OPTIONS.pauses,
        }, !!a.export, progress, signal);
        return reply(`Made ${made.length} short(s)`, made.map((m) => ({ project: m.project, duration: r3(m.duration), ...(m.job ? { export_job: m.job } : {}) })));
      }, cancelShorts);
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'generate_captions', title: 'Generate captions', label: () => 'Generating captions',
    input: obj({
      language: str('Spoken language code or "auto" (default)', LANGUAGES.map((l) => l.value)),
      translate: bool('Write the captions in English whatever language is spoken (default false)'),
      style: str('Caption style id (list_text_styles captionStyles; default "clean")', styleIds),
      highlight: bool('Highlight each word as it is spoken (default true)'),
      max_words: int('Words per caption line (default 6; 2–4 for punchy shorts)', { min: 1, max: 20 }),
      position: str('Where captions sit (default: the style\'s own place)', CAPTION_POSITIONS.map((p) => p.value)),
      size: num('Text size, % of the style\'s size (default 100)', { min: 30, max: 300 }),
      drop_fillers: bool('Leave out um, uh, like... from the captions (default false)'),
      wait_seconds: waitArg,
    }),
    description: 'Transcribe all speech in the edit on-device (Whisper) and add timed, styled captions with word highlighting on a "Captions" text track (replacing earlier captions). The first run downloads the speech model. Returns the number of caption lines; use get_transcript to read them.',
    run: (a, ctx) => {
      const opts: CaptionOptions = {
        ...DEFAULT_CAPTION_OPTIONS,
        ...(a.language ? { language: a.language } : {}), ...(a.translate !== undefined ? { translate: a.translate } : {}),
        ...(a.style ? { style: a.style } : {}), ...(a.highlight !== undefined ? { highlight: a.highlight } : {}),
        ...(a.max_words ? { maxWords: a.max_words } : {}), ...(a.position ? { position: a.position } : {}),
        ...(a.size ? { size: a.size } : {}), ...(a.drop_fillers !== undefined ? { dropFillers: a.drop_fillers } : {}),
      };
      const job = startJob('captions', 'Generating captions', ctx.client, async (progress, signal) => {
        const r = await generateCaptions(opts, progress, signal);
        const lines = captionClips();
        return reply(`Added ${r.count} caption lines (${r.language ?? 'language unknown'}) in style ${opts.style}`, { count: r.count, language: r.language, first: lines.slice(0, 5).map((c) => ({ start: r3(c.start), text: c.text?.content })) });
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'style_captions', title: 'Restyle captions', label: () => 'Restyling captions',
    input: obj({ style: str('Caption style id', styleIds), highlight: bool('Word highlight (default true)'), position: str('Position', CAPTION_POSITIONS.map((p) => p.value)), size: num('Size %', { min: 30, max: 300 }) }, ['style']),
    description: 'Change the look of all existing captions (keeps the words and timing).',
    run: async (a) => {
      if (!captionClips().length) fail('There are no captions yet (generate_captions)');
      await restyleCaptions({ style: a.style, highlight: a.highlight ?? true, position: a.position, size: a.size });
      return text(`Captions restyled to ${a.style}`);
    },
  },
  {
    name: 'remove_captions', title: 'Remove captions', destructive: true, label: () => 'Removing captions',
    input: obj({}),
    description: 'Delete the Captions track and its caption lines.',
    run: () => { const n = captionClips().length; clearCaptions(); return text(`Removed ${n} caption lines`); },
  },
  {
    name: 'remove_silences', title: 'Remove silences', label: () => 'Cutting silences',
    input: obj({
      clip_ids: ids('Talking clips (default: the main track\'s clips with sound)'),
      threshold_db: num(`Quieter than this counts as silence, dB (default ${DEFAULT_SILENCE.noise}; raise toward -25 for noisy rooms)`, { min: -70, max: -10 }),
      min_silence: num(`Only cut pauses at least this long, s (default ${DEFAULT_SILENCE.min})`, { min: 0.1, max: 10 }),
      padding: num(`Keep this much around speech, s (default ${DEFAULT_SILENCE.pad})`, { min: 0, max: 1 }),
    }),
    description: 'Cut the quiet pauses out of talking clips and close the gaps (jump cuts). Later clips on the track move left. Linked overlays keep their place on the remaining footage.',
    run: async (a) => {
      const o = { noise: a.threshold_db ?? DEFAULT_SILENCE.noise, min: a.min_silence ?? DEFAULT_SILENCE.min, pad: a.padding ?? DEFAULT_SILENCE.pad };
      const before = P().clips.length;
      const results: string[] = [];
      const d0 = Math.max(0, ...P().clips.map(clipEnd));
      for (const c of speechClips(a.clip_ids)) {
        if (!P().clips.some((x) => x.id === c.id)) continue;
        if (c.reverse) { results.push(`${c.id}: skipped (reversed)`); continue; }
        results.push(`${c.media}: ${await onClip(c.id, () => removeSilences(o))}`);
      }
      const d1 = Math.max(0, ...P().clips.map(clipEnd));
      return reply(`${results.join('\n')}\nThe edit is now ${stamp(d1)} (was ${stamp(d0)}); ${P().clips.length - before} more clip pieces.`, { duration: r3(d1), removedSeconds: r3(d0 - d1) });
    },
  },
  {
    name: 'remove_filler_words', title: 'Remove filler words', label: () => 'Cutting filler words',
    input: obj({
      mode: str('cut = cut them out of the video (default; transcribes the clips), captions = only remove them from the caption text', ['cut', 'captions']),
      clip_ids: ids('Talking clips for mode cut (default: the main track\'s clips with sound)'),
      aggressive: bool('Also catch softer fillers like "like", "you know", "so" (default false)'),
      language: str('Spoken language (default auto)'),
      wait_seconds: waitArg,
    }),
    description: 'Remove "um", "uh", "erm"... Mode cut removes them from the footage (speech recognition finds each word); mode captions only cleans the caption text.',
    run: (a, ctx) => {
      if (a.mode === 'captions') {
        if (!captionClips().length) fail('There are no captions yet');
        const n = removeFillerWordsFromCaptions(!!a.aggressive);
        return text(`Removed ${n} filler word(s) from the captions`);
      }
      const clips = speechClips(a.clip_ids);
      const job = startJob('fillers', 'Cutting filler words', ctx.client, async (progress) => {
        const out: string[] = [];
        for (let i = 0; i < clips.length; i++) {
          const c = clips[i];
          if (!P().clips.some((x) => x.id === c.id) || c.reverse) continue;
          out.push(`${c.media}: ${await onClip(c.id, () => cutFillerWords(!!a.aggressive, a.language ?? 'auto', (p, m) => progress((i + p) / clips.length, m)))}`);
        }
        return text(out.join('\n') || 'Nothing to do');
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'detect_scenes', title: 'Detect scene changes', readOnly: true,
    input: obj({ clip_id: str('Video clip id'), sensitivity: num('Change threshold 0.05..0.9 (default 0.3; lower finds more cuts)', { min: 0.05, max: 0.9 }) }, ['clip_id']),
    description: 'Find where the shot changes inside a video clip (timeline times), without editing. split_scenes cuts there.',
    run: async (a) => {
      const c = findClip(a.clip_id);
      if (c.kind !== 'video' || !c.media) fail('detect_scenes needs a video clip');
      const { from, to } = sourceSpan(c);
      const { cuts } = await aiApi.scenes(c.media!, from, to, a.sensitivity ?? 0.3);
      const times = cuts.filter((t) => t > from + 0.05 && t < to - 0.05).map((t) => r3(c.start + localTimeOf(c, t)));
      return reply(`${times.length} scene change(s) in ${c.id}`, times);
    },
  },
  {
    name: 'split_scenes', title: 'Split at scene changes', label: () => 'Splitting scenes',
    input: obj({ clip_id: str('Video clip id'), sensitivity: num('Default 0.3; lower finds more cuts', { min: 0.05, max: 0.9 }) }, ['clip_id']),
    description: 'Split a video clip into one clip per shot (detected scene changes).',
    run: async (a) => {
      const c = findClip(a.clip_id);
      const msg = await onClip(c.id, () => splitScenes(a.sensitivity ?? 0.3));
      return reply(msg, editor.get().selection);
    },
  },
  {
    name: 'beat_markers', title: 'Mark the beats', label: () => 'Finding beats',
    input: obj({ clip_id: str('Music (or any clip with sound) to analyze. Default: the music on the timeline.'), every: int('Mark every 1, 2 or 4 beats (default 1)', { min: 1, max: 4 }) }),
    description: 'Detect the beat of a music clip and add timeline markers on the beats (for cutting by hand). cut_to_beats does the cutting for you.',
    run: async (a) => {
      const p = P();
      const m = a.clip_id ? findClip(a.clip_id) : musicFor(p, [], undefined);
      if (!m) fail('Add a music clip first (add_music)');
      const every = ([1, 2, 4].includes(a.every) ? a.every : 1) as 1 | 2 | 4;
      const msg = await onClip(m!.id, () => markBeats({ every, color: '#ffd60a' }));
      return text(msg);
    },
  },
  {
    name: 'cut_to_beats', title: 'Cut clips to the beat', label: () => 'Cutting to the beat',
    input: obj({ every: int('Each clip lasts this many beats: 1, 2 or 4 (default 2)', { min: 1, max: 4 }), clip_ids: ids('Video/photo clips to lay out (default: the main track\'s clips under the music)'), music_clip_id: str('The music clip (default: the music on the timeline)') }),
    description: 'Lay out video and photo clips one after another so every cut lands on a beat of the music.',
    run: async (a) => {
      const every = ([1, 2, 4].includes(a.every) ? a.every : 2) as 1 | 2 | 4;
      const sel = [...(a.clip_ids ? findClips(a.clip_ids).map((c) => c.id) : []), ...(a.music_clip_id ? [findClip(a.music_clip_id).id] : [])];
      select(sel);
      const msg = await cutToBeats(every);
      return reply(msg, { duration: r3(Math.max(0, ...P().clips.map(clipEnd))) });
    },
  },
  {
    name: 'remove_background', title: 'Remove the background', label: () => 'Removing the background',
    input: obj({ clip_ids: ids('Video or photo clips with people'), on: bool('true = remove (default), false = restore'), use: str('hide (default) = lower tracks show behind them, effects = keep the whole picture and only tell effects where the people are', ['hide', 'effects']) }, ['clip_ids']),
    description: 'Cut people out of their background on-device (portrait segmentation), so lower tracks or the canvas background show behind them. Preview and export both apply it. It is worked out once in the background and kept; edges are set with set_clip_properties matte.',
    run: (a) => {
      const clips = findClips(a.clip_ids).filter((c) => c.kind === 'video' || c.kind === 'image');
      if (!clips.length) fail('Background removal needs video or photo clips');
      const set = new Set(clips.map((c) => c.id));
      const on = a.on ?? true;
      setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, removeBg: on, ...(a.use ? { matte: { ...c.matte, use: a.use === 'effects' ? 'effects' as const : undefined } } : {}) } : c)) }));
      return text(`${on ? 'Removed' : 'Restored'} the background on ${clips.length} clip(s)`);
    },
  },
  {
    name: 'fix_cutout', title: 'Fix a cutout by hand', label: () => 'Fixing the cutout',
    input: obj({
      clip_id: str('Clip with a cutout'), time: num('Timeline time the points are for (default: the playhead)', { min: 0 }),
      points: arr({ type: 'array', items: { type: 'number' } }, 'Brush path as [x, y] pairs, 0..1 of the uncropped source picture (0,0 = top left)'),
      add: bool('true = keep what is painted (default), false = take it away'), size: num('Brush width, share of the longer side (default 0.06)', { min: 0.005, max: 0.5 }), clear: bool('Take off all strokes first'),
    }, ['clip_id']),
    description: 'Paint on a cutout at one moment to add a missing part (a hand, an arm) or take away a wrong one. The stroke follows the movement under it.',
    run: async (a) => {
      let c = findClip(a.clip_id);
      if (!needsMatte(c)) fail(`${c.id} has no cutout`);
      if (a.clear) { setProject((p) => ({ ...p, clips: p.clips.map((x) => (x.id === a.clip_id ? { ...x, matte: { ...x.matte, strokes: undefined } } : x)) })); c = findClip(a.clip_id); }
      const pts = (a.points ?? []).filter((p: number[]) => p.length === 2 && p.every(Number.isFinite)), t = a.time ?? editor.get().time;
      if (pts.length) {
        if (t < c.start || t >= clipEnd(c)) fail(`${c.id} is not shown at ${t} s`);
        await addStroke(c, t, pts.flat(), (a.size ?? 0.06) / 2, a.add ?? true);
      } else if (!a.clear) fail('Give points');
      return text(`${c.id} has ${findClip(c.id).matte?.strokes?.length ?? 0} stroke(s)`);
    },
  },
  {
    name: 'auto_reframe', title: 'Auto reframe', label: (a) => `Reframing to ${a.aspect}`,
    input: obj({
      aspect: str('Target canvas shape (e.g. 9:16 for TikTok/Reels/Shorts)', ASPECT_PRESETS.map((x) => x.value)),
      clip_ids: ids('Clips to reframe (default: every video and photo clip)'),
      follow: str('How closely the frame follows the subject: calm, normal (default), fast', ['calm', 'normal', 'fast']),
      zoom: num('Zoom % (100 = just fill the canvas, default 100)', { min: 100, max: 300 }),
      wait_seconds: waitArg,
    }, ['aspect']),
    description: 'Change the canvas shape and keep the subject (faces, people, objects) in frame: finds the subject on-device and adds smooth position keyframes so each clip fills the new shape. The usual way to turn a 16:9 video into 9:16.',
    run: (a, ctx) => {
      const list = (a.clip_ids ? findClips(a.clip_ids) : P().clips).filter((c) => (c.kind === 'video' || c.kind === 'image') && c.media).map((c) => c.id);
      if (!list.length) fail('No video or photo clips to reframe');
      if (reframeState.get().running) fail('A reframe is already running');
      const job = startJob('reframe', `Reframing to ${a.aspect}`, ctx.client, async (progress) => {
        const unsub = reframeState.subscribe(() => { const s = reframeState.get(); if (s.running) progress(s.progress, s.label); });
        try {
          const ok = await autoReframe({ aspect: a.aspect, follow: a.follow ?? 'normal', zoom: a.zoom ?? 100, clips: list });
          if (!ok) throw new Error('Auto reframe did not finish (canceled or failed; see the editor)');
        } finally { unsub(); }
        const c = P().canvas;
        return reply(`Reframed ${list.length} clip(s); canvas is ${c.w}×${c.h}`, list.map((id) => clipSummary(findClip(id))));
      }, cancelReframe);
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'enlarge_clip', title: 'Enlarge with AI', label: () => 'Enlarging with AI',
    input: obj({ clip_id: str('A video or photo clip (at most 2048 px on its long side)'), wait_seconds: waitArg }, ['clip_id']),
    description: 'Make a small or old video or photo sharp at twice its size (AI, on this computer) and put it in the clip\'s place. Slow for video: roughly 10 to 40 s of work per second of footage, so trim first.',
    run: (a, ctx) => {
      const c = findClip(a.clip_id), issue = upscaleIssue(c);
      if (issue) fail(issue);
      const job = startJob('enlarge', 'Enlarging with AI', ctx.client, async (progress) => {
        const item = await upscaleClip(c.id, (p, left) => progress(p, left ? `About ${left} s left` : 'Starting'));
        if (!item) throw new Error('Canceled');
        return reply(`Enlarged to ${item.width}×${item.height}`, clipSummary(findClip(c.id)));
      }, cancelUpscale);
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'stabilize', title: 'Stabilize', label: () => 'Stabilizing',
    input: obj({ clip_ids: ids('Shaky video clips'), level: str('minimal (light, keeps most of the frame), recommended (default), max (steadiest, crops more), off', ['minimal', 'recommended', 'max', 'off']), wait_seconds: waitArg }, ['clip_ids']),
    description: 'Steady shaky footage (renders a stabilized copy of the source; preview and export use it).',
    run: (a, ctx) => {
      const clips = findClips(a.clip_ids).filter((c) => c.kind === 'video' && c.media);
      if (!clips.length) fail('Stabilize needs video clips');
      const level = a.level ?? 'recommended';
      const set = new Set(clips.map((c) => c.id));
      setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, stabilize: level } : c)) }));
      if (level === 'off') return text(`Stabilization off for ${clips.length} clip(s)`);
      const keys = [...new Set(clips.map((c) => stabKey(c.media!, level)))];
      for (const c of clips) ensureStab(findClip(c.id));
      const job = startJob('stabilize', 'Stabilizing', ctx.client, async (progress) => {
        for (;;) {
          const st = keys.map((k) => editor.get().stab[k]);
          const err = st.find((s) => s?.state === 'error');
          if (err) throw new Error(err.error || 'Stabilization failed');
          if (st.every((s) => s?.state === 'done')) break;
          progress(st.reduce((m, s) => m + (s?.progress ?? 0), 0) / keys.length, st.some((s) => s?.phase === 'render') ? 'Rendering the steady copy' : 'Analyzing the motion');
          await new Promise((r) => setTimeout(r, 700));
        }
        return text(`Stabilized ${clips.length} clip(s) (${level})`);
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'track_motion', title: 'Track motion', label: () => 'Tracking motion',
    input: obj({
      clip_id: str('The overlay that should follow (text, sticker, photo or video on a track above)'),
      target_clip_id: str('The video clip with the moving object (default: the video under the overlay)'),
      box: obj({ x: num('Object center x, 0..1 of the video frame'), y: num('Object center y, 0..1'), w: num('Object width, 0..1 of the frame'), h: num('Object height, 0..1') }, ['x', 'y', 'w', 'h'], 'Where the object is at `time` in the target video\'s own frame (look with render_frame first)'),
      time: num('Timeline time the box describes (default: the overlay\'s start)', { min: 0 }),
      scale: bool('Also follow the object\'s size (default false)'),
      wait_seconds: waitArg,
    }, ['clip_id', 'box']),
    description: 'Make an overlay (label, emoji, blur box) follow a moving object in a video: tracks the object from the box you give and writes position keyframes.',
    run: (a, ctx) => {
      const f = findClip(a.clip_id);
      const p = P();
      const target = a.target_clip_id ? findClip(a.target_clip_id) : p.clips.find((c) => c.id !== f.id && c.kind === 'video' && c.start < clipEnd(f) && clipEnd(c) > f.start);
      if (!target || target.kind !== 'video') fail('No video under the overlay to track');
      const at = a.time ?? Math.max(f.start, target!.start);
      const job = startJob('track', 'Tracking motion', ctx.client, async (progress) => {
        const unsub = trackState.subscribe(() => { const s = trackState.get(); if (s.phase) progress(s.progress, s.phase === 'read' ? 'Reading frames' : s.phase === 'track' ? 'Tracking' : 'Writing keyframes'); });
        try {
          const ok = await trackMotion({ follower: f.id, target: target!.id, box: { u: a.box.x, v: a.box.y, w: a.box.w, h: a.box.h }, at, scale: !!a.scale });
          if (!ok) throw new Error(trackState.get().error || 'Tracking failed');
        } finally { unsub(); }
        return reply(`${f.id} now follows the object`, clipSummary(findClip(f.id)));
      }, cancelTracking);
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
]);

