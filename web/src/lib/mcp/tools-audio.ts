// Audio tools: gain, loudness, the effect rack and presets, roles, ducking,
// voice effects, music and sound effects. Same functions as the audio panel.

import { addToProject, editor, refreshMedia, setProject } from '../editor';
import { addMedia } from '../actions';
import { Clip, Project, clipDur, clipEnd, insertTrack, newClip, newTrack } from '../project';
import { hasSound } from '../audio/mix';
import { muffle, pauseSong } from '../audio/moves';
import { setGain, normalizeClips, setRole } from '../audio/actions';
import { AUDIO_PRESETS, FX_LIST, VOICE_IDS, addFx, applyPreset, fxDef, setAudio, setMaster, setSoftClip } from '../audio/fx';
import { listSfx, useSfx } from '../library-actions';
import { mainTrack } from '../timeline-actions';
import { DEFAULT_RATE, langBase, ttsGenerate, ttsVoices, voiceStatus } from '../tts';
import { WAIT_DEFAULT, startJob, waitJob } from './jobs';
import { Args, arr, bool, defineTools, fail, ids, must, num, obj, reply, str, text } from './registry';
import { clipSummary, findClip, findClips, unlocked } from './describe';

const P = () => editor.get().project;
const summaries = (list: string[]) => list.map((id) => P().clips.find((c) => c.id === id)).filter(Boolean).map((c) => clipSummary(c as Clip));

/** Clips with sound among ids (default: every clip with sound). */
function sound(idList?: string[]): Clip[] {
  const clips = idList ? findClips(idList) : unlocked(P().clips);
  const out = clips.filter((c) => hasSound(c));
  if (!out.length) fail(idList ? 'None of those clips has sound' : 'No clip on the timeline has sound (clips on locked tracks are left alone)');
  return out;
}

const roles = ['dialogue', 'music', 'sfx', 'ambience', 'auto'] as const;
const soundIds = ids('Clips with sound (videos with audio, audio clips). Default: every clip with sound.');

/** A time argument in seconds, or in beats of the project's tempo. */
function moment(v: number, unit?: string): number {
  if (unit !== 'beats') return v;
  const b = P().canvas.beat;
  if (!b?.bpm) fail('This project has no tempo yet, so beats mean nothing: give seconds, or set the tempo first');
  return b!.offset + (v * 60) / b!.bpm;
}
const unitArg = str('What the times count: seconds (default) or beats of the project\'s tempo', ['seconds', 'beats']);
const oneSound = (id: string) => { const c = findClip(id); if (!hasSound(c)) fail(`${id} has no sound`); return c; };

/** The sounds on empty audio tracks, as few as their overlaps need; new ones where there are none. */
function placeSounds(p0: Project, list: Clip[]): { p: Project; ids: string[] } {
  let p = p0;
  const ids: string[] = [];
  const ends = new Map<string, number>(); // new tracks fill up in order
  const own: string[] = [];
  for (const clip of [...list].sort((a, b) => a.start - b.start)) {
    const free = (id: string) => clip.start >= (ends.get(id) ?? 0) - 1e-6;
    let track = own.find(free);
    if (!track) {
      const old = p.tracks.find((t) => t.type === 'audio' && !t.locked && !own.includes(t.id) && !p.clips.some((c) => c.track === t.id));
      if (old) track = old.id;
      else { const t = newTrack('audio', p); p = insertTrack(p, t); track = t.id; }
      own.push(track!);
    }
    ends.set(track!, clipEnd(clip));
    ids.push(clip.id);
    p = { ...p, clips: [...p.clips, { ...clip, track: track! }] };
  }
  return { p, ids };
}

defineTools([
  {
    name: 'muffle_audio', title: 'Muffle the sound', label: () => 'Muffling the sound',
    input: obj({
      clip_id: str('Clip with sound'), from: num('Where it goes muffled (timeline)', { min: 0 }), to: num('Where it is fully open again (timeline)', { min: 0 }),
      cutoff: num('Low-pass cutoff in Hz (default 400; 260 = under water, 900 = next room)', { min: 40, max: 12000 }),
      fade: num('Seconds the filter takes to close after `from` and to open before `to` (default 0.12)', { min: 0.005, max: 10 }), unit: unitArg,
    }, ['clip_id', 'from', 'to']),
    description: 'Drop a song (or any sound) to a muffled low-pass for a moment and open it up again exactly at `to`. Writes cutoff keyframes on a Filter in the clip\'s rack, so it can be edited; call it again for more places in the same clip.',
    run: (a) => {
      const c = oneSound(a.clip_id);
      const from = moment(a.from, a.unit), to = moment(a.to, a.unit);
      if (to <= from) fail('`to` must be after `from`');
      if (to <= c.start || from >= clipEnd(c)) fail(`That is outside the clip (${c.start.toFixed(2)}..${clipEnd(c).toFixed(2)} s)`);
      muffle(c.id, from, to, a.cutoff ?? 400, a.fade ?? 0.12);
      const now = findClip(c.id), path = Object.keys(now.kf).find((k) => k.startsWith('audio.fx.') && k.endsWith('.cutoff'));
      return reply(`Muffled ${from.toFixed(3)}..${to.toFixed(3)} s`, { property: path, keyframes: path ? now.kf[path] : [] });
    },
  },
  {
    name: 'pause_song', title: 'Stop the song for a while', label: () => 'Stopping the song',
    input: obj({
      clip_id: str('The song'), at: num('Where it stops (timeline)', { min: 0 }), beats: num('How long, in beats', { min: 0.25, max: 256 }), seconds: num('How long, in seconds (instead of beats)', { min: 0.02, max: 600 }),
      resume_in_time: bool('Make the gap a whole number of beats so the song returns on the beat (default true)'), unit: unitArg,
    }, ['clip_id', 'at']),
    description: 'Stop a song at a moment and let it go on where it stopped, after some beats of silence: the clip is split and the rest (and what follows on its track) moves later. Beats come from the project\'s tempo, or are measured from the song. Returns the exact gap and both clip ids.',
    run: async (a) => {
      const c = oneSound(a.clip_id);
      if ((a.beats === undefined) === (a.seconds === undefined)) fail('Give beats or seconds');
      const at = moment(a.at, a.unit);
      if (at <= c.start + 0.02 || at >= clipEnd(c) - 0.02) fail(`The song can only stop inside its clip (${c.start.toFixed(2)}..${clipEnd(c).toFixed(2)} s)`);
      const r = await pauseSong(c.id, at, a.beats !== undefined ? { beats: a.beats } : { seconds: a.seconds }, a.resume_in_time ?? true).catch((e: Error) => fail(e.message));
      return reply(`Stopped for ${r!.gap.toFixed(3)} s${r!.beats ? ` (${r!.beats} beats)` : ''}`, { gap: r!.gap, beats: r!.beats, resumes_at: at + r!.gap, clips: summaries([r!.left, r!.right]) });
    },
  },
  {
    name: 'add_sounds', title: 'Add many sounds', label: (a) => `Adding ${a.sounds?.length ?? 0} sounds`,
    input: obj({
      sounds: arr(obj({
        media: str('Audio media name (import_media brings files in)'), start: num('Timeline time, exact (not rounded to a frame)', { min: 0 }), volume: num('Volume %', { min: 0, max: 400 }), pan: num('-100..100', { min: -100, max: 100 }),
        gain: num('dB on top', { min: -60, max: 24 }), source_in: num('Start this far into the file, s', { min: 0 }), duration: num('Use only this much, s', { min: 0.01 }), fade_in: num('s', { min: 0 }), fade_out: num('s', { min: 0 }),
      }, ['media', 'start']), 'The sounds', { min: 1, max: 1000 }),
      role: str('What they are to the mixer (default sfx)', roles), unit: unitArg,
    }, ['sounds']),
    description: 'Place up to 1000 sounds (hits, whooshes, ticks) in one step and one undo. Each starts exactly at its time, to the sample; overlapping ones are spread over as many audio tracks as they need. Far faster than add_to_timeline one by one.',
    run: (a) => {
      const media = new Map(editor.get().media.map((m) => [m.name, m]));
      const role = a.role ?? 'sfx';
      const list = a.sounds.map((s: Args) => {
        const m = media.get(s.media);
        if (!m) fail(`No media named "${s.media}" (list_media / import_media)`);
        if (m!.kind !== 'audio' || m!.error) fail(`${s.media} is not a sound that can be used`);
        const from = Math.min(s.source_in ?? 0, Math.max(0, m!.duration - 0.01));
        const dur = Math.min(m!.duration - from, s.duration ?? Infinity);
        const c = newClip('audio', '', Math.max(0, moment(s.start, a.unit)), dur, { media: m!.name, in: from, out: from + dur, volume: s.volume ?? 100, fadeIn: Math.min(s.fade_in ?? 0, dur / 2), fadeOut: Math.min(s.fade_out ?? 0, dur / 2) });
        return { ...c, audio: { ...c.audio, role, pan: s.pan ?? 0, gain: s.gain ?? 0 } };
      });
      let ids: string[] = [];
      setProject((p) => { const r = placeSounds(p, list); ids = r.ids; return r.p; });
      addToProject([...new Set(a.sounds.map((s: Args) => s.media as string))] as string[]);
      const used = new Set(P().clips.filter((c) => ids.includes(c.id)).map((c) => c.track));
      return reply(`Added ${ids.length} sounds on ${used.size} tracks`, { clip_ids: list.map((c: Clip) => c.id), tracks: [...used] });
    },
  },
  {
    name: 'set_master_audio', title: 'Master sound', label: () => 'Master sound',
    input: obj({
      volume: num('Master fader, dB (-60 = silent)', { min: -60, max: 12 }), soft_clip: bool('Round off the peaks of the whole mix (tanh) instead of cutting them'),
      drive: num('dB the mix is pushed into the soft clip (default 0)', { min: 0, max: 24 }), ceiling: num('Loudest peak that comes out, dBFS (default -1)', { min: -24, max: 0 }),
    }),
    description: 'The sound of the whole mix: master volume and a soft clip at the very end.',
    run: (a) => {
      if (a.volume !== undefined) setMaster(a.volume);
      if (a.soft_clip !== undefined || a.drive !== undefined || a.ceiling !== undefined) setSoftClip({ on: a.soft_clip ?? true, ...(a.drive !== undefined ? { drive: a.drive } : {}), ...(a.ceiling !== undefined ? { ceiling: a.ceiling } : {}) });
      const p = P();
      return reply('Master sound', { volume: p.masterVolume ?? 0, soft_clip: p.softClip ?? { on: false } });
    },
  },
  {
    name: 'list_voices', title: 'List voices', readOnly: true, label: () => 'Looking at the voices',
    input: obj({ language: str('Language code (default "en")') }),
    description: 'Voices for speak_text: the user\'s own (own:...), natural ones (natural:..., English) and the system\'s. "needs_download" voices fetch their model the first time.',
    run: async (a) => {
      const [all, s] = await Promise.all([ttsVoices(), voiceStatus()]);
      const list = all.filter((v) => langBase(v.lang) === (a.language ?? 'en').toLowerCase());
      return reply(`${list.length} voices`, list.map((v) => ({ id: v.id, name: v.name, kind: v.group ?? 'system', ...(v.note ? { note: v.note } : {}), ...(v.group && !s.ready[v.group] ? { needs_download: true } : {}) })));
    },
  },
  {
    name: 'speak_text', title: 'Speak text', label: () => 'Making a voiceover',
    input: obj({
      text: str('What to say'), voice: str('Voice id from list_voices (default "natural:F1")'), start: num('Timeline time (default: the playhead)', { min: 0 }),
      speed: num('1 = normal (0.5..2)', { min: 0.5, max: 2 }), wait_seconds: num(`Seconds to wait before returning a job id to poll (default ${WAIT_DEFAULT})`, { min: 0, max: 600 }),
    }, ['text']),
    description: 'Say text in a voice (made on this computer) and put it on an audio track. Returns the clip with its length, so pictures and text can be timed to it. New voices can only be made by the user, in the app.',
    run: (a, ctx) => {
      if (!a.text.trim()) fail('text is empty');
      const at = a.start ?? editor.get().time;
      const job = startJob('speech', 'Making a voiceover', ctx.client, async (progress) => {
        const look = setInterval(() => voiceStatus().then((s) => s.state !== 'idle' && progress(s.progress, s.state === 'download' ? 'Downloading the voice (first time only)' : 'Speaking')).catch(() => {}), 700);
        try {
          const item = await ttsGenerate(a.text, a.voice ?? 'natural:F1', Math.round(DEFAULT_RATE * (a.speed ?? 1)));
          const media = (await refreshMedia()).find((m) => m.name === item.name) ?? item;
          const before = new Set(P().clips.map((c) => c.id));
          addMedia(media, { track: null, start: at });
          return reply(`Added speech (${media.duration.toFixed(1)} s)`, summaries(P().clips.filter((c) => !before.has(c.id)).map((c) => c.id)));
        } finally { clearInterval(look); }
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'audio_gain', title: 'Audio gain', label: () => 'Adjusting gain',
    input: obj({ clip_ids: soundIds, db: num('Gain in dB (-60..24)', { min: -60, max: 24 }), mode: str('set (default) or adjust (add to the current gain)', ['set', 'adjust']) }, ['db']),
    description: 'Make clips louder or quieter in dB (on top of their volume %). For consistent loudness use normalize_audio.',
    run: (a) => { const c = sound(a.clip_ids); setGain(c.map((x) => x.id), a.db, a.mode ?? 'set'); return reply(`Gain ${a.mode === 'adjust' ? 'changed by' : 'set to'} ${a.db} dB on ${c.length} clip(s)`, summaries(c.map((x) => x.id))); },
  },
  {
    name: 'normalize_audio', title: 'Normalize loudness', label: () => 'Leveling audio',
    input: obj({ clip_ids: soundIds, mode: str('loudness (LUFS, default) or peak (dBFS)', ['loudness', 'peak']), target: num('Target: LUFS (default -16; YouTube -14, podcasts -16, broadcast -23) or peak dBFS (default -1)', { min: -40, max: 0 }) }),
    description: 'Level clips to a loudness target (measured on-device, applied as gain) so they sound equally loud.',
    run: (a) => {
      const c = sound(a.clip_ids);
      const mode = a.mode ?? 'loudness';
      normalizeClips(c.map((x) => x.id), mode, a.target ?? (mode === 'loudness' ? -16 : -1));
      return text(`Leveling ${c.length} clip(s) to ${a.target ?? (mode === 'loudness' ? -16 : -1)} ${mode === 'loudness' ? 'LUFS' : 'dBFS peak'}`);
    },
  },
  {
    name: 'add_audio_effect', title: 'Add an audio effect', label: (a) => `Adding ${fxDef(a.effect_id)?.name ?? 'audio effect'}`,
    input: obj({ clip_ids: soundIds, effect_id: str(`Effect id from list_audio_effects (${FX_LIST.map((f) => f.id).join(', ')})`), params: obj({}, [], 'Effect params by key; others keep defaults. For eq you can pass an EQ preset\'s params.', true) }, ['effect_id']),
    description: 'Add an effect to the clips\' audio rack: click remover, equalizer, low/high cut, filter (low-pass, high-pass or band-pass sweep), compressor, limiter, noise gate, de-esser, de-hum, noise reduction, voice isolation, reverb, echo, drive (soft clip to distortion), pitch shift, stereo tools. Heard in the preview and the export. Many params can move over time: set_keyframes with property audio.fx.<index>.params.<key>.',
    run: (a) => {
      if (!fxDef(a.effect_id)) fail(`No audio effect "${a.effect_id}" (list_audio_effects: ${FX_LIST.map((f) => f.id).join(', ')})`);
      const params = fxDef(a.effect_id)!.params;
      if (a.params) must(a.params, obj(Object.fromEntries(params.map((p) => [p.key, num('', { min: p.min, max: p.max })]))), 'params');
      const c = sound(a.clip_ids);
      addFx(c.map((x) => x.id), a.effect_id, a.params);
      return reply(`Added ${fxDef(a.effect_id)!.name} to ${c.length} clip(s)`, summaries(c.map((x) => x.id)));
    },
  },
  {
    name: 'remove_audio_effects', title: 'Remove audio effects', label: () => 'Removing audio effects',
    input: obj({ clip_ids: soundIds, effect_id: str('Only this effect (default: all)') }),
    description: 'Remove effects from the clips\' audio racks.',
    run: (a) => { const c = sound(a.clip_ids); setAudio(c.map((x) => x.id), (au) => ({ ...au, denoise: a.effect_id ? au.denoise && a.effect_id !== 'denoise' : false, fx: a.effect_id ? au.fx.filter((f) => f.id !== a.effect_id) : [] })); return text(`Removed ${a.effect_id ?? 'all audio effects'} from ${c.length} clip(s)`); },
  },
  {
    name: 'apply_audio_preset', title: 'Apply an audio preset', label: (a) => `Audio: ${AUDIO_PRESETS.find((p) => p.id === a.preset_id)?.name ?? a.preset_id}`,
    input: obj({ clip_ids: soundIds, preset_id: str('Preset id', AUDIO_PRESETS.map((p) => p.id)) }, ['preset_id']),
    description: `One-click sound for clips: ${AUDIO_PRESETS.map((p) => `${p.id} (${p.hint.toLowerCase()})`).join(', ')}. Replaces the rack, sets the role and loudness.`,
    run: (a) => { const c = sound(a.clip_ids); applyPreset(c.map((x) => x.id), a.preset_id); return reply(`Applied ${a.preset_id} to ${c.length} clip(s)`, summaries(c.map((x) => x.id))); },
  },
  {
    name: 'set_audio_role', title: 'Set the audio role', label: () => 'Audio role',
    input: obj({ clip_ids: soundIds, role: str('dialogue, music, sfx, ambience, or auto (guess)', roles) }, ['role']),
    description: 'Tell the mixer what a clip is: dialogue (speech), music, sfx or ambience. Music/ambience can duck under dialogue (set_ducking).',
    run: (a) => { const c = sound(a.clip_ids); setRole(c.map((x) => x.id), a.role); return text(`Role ${a.role} on ${c.length} clip(s)`); },
  },
  {
    name: 'set_ducking', title: 'Duck music under speech', label: () => 'Ducking music',
    input: obj({ clip_ids: ids('Music or ambience clips'), on: bool('Turn ducking on (default true)'), under: str('What it dips under: dialogue (default), sfx (each hit as it starts: the pump of a dance track), both', ['dialogue', 'sfx', 'both']), amount: num('How much quieter, dB (default 12)', { min: 1, max: 40 }), attack: num('Fade down time s (default 0.4; hits want 0.01)', { min: 0.005, max: 3 }), release: num('Fade back up time s (default 0.8)', { min: 0.05, max: 5 }) }, ['clip_ids']),
    description: 'Make music or ambience automatically get quieter while someone speaks (dialogue clips) or when a hit lands (sfx clips), and come back up in the gaps. Sets the role to music if it was auto.',
    run: (a) => {
      const c = sound(a.clip_ids);
      const on = a.on ?? true;
      setAudio(c.map((x) => x.id), (au) => ({
        ...au, role: on && (au.role === 'auto' || au.role === 'dialogue') ? 'music' : au.role,
        duck: { ...au.duck, on, ...(a.under ? { under: a.under } : {}), ...(a.amount ? { amount: a.amount } : {}), ...(a.attack ? { attack: a.attack } : {}), ...(a.release ? { release: a.release } : {}) },
      }));
      return text(`Ducking ${on ? 'on' : 'off'} for ${c.length} clip(s)`);
    },
  },
  {
    name: 'set_clip_audio', title: 'Clip audio settings', label: () => 'Audio settings',
    input: obj({
      clip_ids: soundIds,
      mute: bool('Mute the clip\'s sound'),
      pan: num('-100 left .. 100 right', { min: -100, max: 100 }),
      voice: str('Voice changer', VOICE_IDS),
      denoise: bool('Classic noise reduction switch'),
      volume: num('Clip volume % (100 = unchanged)', { min: 0, max: 400 }),
      fade_in: num('Audio and picture fade in, s', { min: 0 }),
      fade_out: num('Fade out, s', { min: 0 }),
    }),
    description: 'Mute, pan, voice changer (chipmunk, deep, robot, echo, telephone, megaphone, hall), noise reduction, volume and fades for clips.',
    run: (a) => {
      const c = sound(a.clip_ids);
      const list = c.map((x) => x.id);
      setAudio(list, (au) => ({ ...au, ...(a.mute !== undefined ? { mute: a.mute } : {}), ...(a.pan !== undefined ? { pan: a.pan } : {}), ...(a.voice ? { voice: a.voice } : {}), ...(a.denoise !== undefined ? { denoise: a.denoise } : {}) }));
      if (a.volume !== undefined || a.fade_in !== undefined || a.fade_out !== undefined) {
        const set = new Set(list);
        setProject((p) => ({ ...p, clips: p.clips.map((x) => (set.has(x.id) ? { ...x, ...(a.volume !== undefined ? { volume: a.volume } : {}), ...(a.fade_in !== undefined ? { fadeIn: Math.min(a.fade_in, clipDur(x) / 2) } : {}), ...(a.fade_out !== undefined ? { fadeOut: Math.min(a.fade_out, clipDur(x) / 2) } : {}) } : x)) }));
      }
      return reply(`Updated the sound of ${c.length} clip(s)`, summaries(list));
    },
  },
  {
    name: 'add_music', title: 'Add music', label: (a) => `Adding music ${a.media}`,
    input: obj({
      media: str('Audio media name from list_media (import local files with import_media first)'),
      start: num('Timeline time (default 0)', { min: 0 }),
      fit_to_video: bool('Trim the music to end with the video, with a 2 s fade out (default true)'),
      duck: bool('Duck under speech (default true)'),
      volume: num('Volume % (default 100)', { min: 0, max: 400 }),
    }, ['media']),
    description: 'Add a music track: on a free audio track, role music, ducking under dialogue, trimmed to the end of the video with a fade out.',
    run: (a) => {
      const item = editor.get().media.find((m) => m.name === a.media || m.name.toLowerCase() === String(a.media).toLowerCase());
      if (!item) fail(`No media named "${a.media}" (list_media / import_media)`);
      if (item!.kind !== 'audio') fail(`${item!.name} is a ${item!.kind}; add_music takes an audio file (mp3, m4a, wav...)`);
      const before = new Set(P().clips.map((c) => c.id));
      addMedia(item!, { track: null, start: a.start ?? 0 });
      const c = P().clips.find((x) => !before.has(x.id));
      if (!c) fail('Could not add the music');
      const p = P();
      const main = mainTrack(p);
      const videoEnd = Math.max(0, ...p.clips.filter((x) => x.track === main?.id).map(clipEnd));
      const fit = (a.fit_to_video ?? true) && videoEnd > c!.start + 1 && clipEnd(c!) > videoEnd;
      setProject((q) => ({ ...q, clips: q.clips.map((x) => {
        if (x.id !== c!.id) return x;
        let n = { ...x, volume: a.volume ?? x.volume };
        if (fit) n = { ...n, out: n.in + (videoEnd - n.start) * (n.speed || 1), fadeOut: 2 };
        return n;
      }) }));
      setAudio([c!.id], (au) => ({ ...au, role: 'music', duck: { ...au.duck, on: a.duck ?? true } }));
      return reply(`Added music ${item!.name}${fit ? ', trimmed to the video' : ''}`, summaries([c!.id])[0]);
    },
  },
  {
    name: 'add_sfx', title: 'Add a sound effect', label: (a) => `Adding sound ${a.sfx_id}`,
    input: obj({ sfx_id: str('Sound effect id from list_sound_effects'), start: num('Timeline time (default: the playhead)', { min: 0 }), volume: num('Volume % (default 100)', { min: 0, max: 400 }) }, ['sfx_id']),
    description: 'Add a built-in sound effect (whoosh, pop, ding, impact, riser...) at a time, e.g. on a cut or when a title appears.',
    run: async (a) => {
      const list = await listSfx();
      const s = list.find((x) => x.id === a.sfx_id);
      if (!s) fail(`No sound effect "${a.sfx_id}" (list_sound_effects)`);
      const before = new Set(P().clips.map((c) => c.id));
      await useSfx(s!, a.start ?? editor.get().time);
      await refreshMedia();
      const c = P().clips.find((x) => !before.has(x.id));
      if (!c) fail('Could not add the sound effect');
      setAudio([c!.id], (au) => ({ ...au, role: 'sfx' }));
      if (a.volume !== undefined) setProject((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c!.id ? { ...x, volume: a.volume } : x)) }));
      return reply(`Added ${s!.name}`, summaries([c!.id])[0]);
    },
  },
]);

