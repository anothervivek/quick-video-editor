// Audio tools: gain, loudness, the effect rack and presets, roles, ducking,
// voice effects, music and sound effects. Same functions as the audio panel.

import { editor, refreshMedia, setProject } from '../editor';
import { addMedia } from '../actions';
import { Clip, clipDur, clipEnd } from '../project';
import { hasSound } from '../audio/mix';
import { setGain, normalizeClips, setRole } from '../audio/actions';
import { AUDIO_PRESETS, FX_LIST, VOICE_IDS, addFx, applyPreset, fxDef, setAudio } from '../audio/fx';
import { listSfx, useSfx } from '../library-actions';
import { mainTrack } from '../timeline-actions';
import { DEFAULT_RATE, langBase, ttsGenerate, ttsVoices, voiceStatus } from '../tts';
import { WAIT_DEFAULT, startJob, waitJob } from './jobs';
import { bool, defineTools, fail, ids, must, num, obj, reply, str, text } from './registry';
import { clipSummary, findClips, unlocked } from './describe';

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

defineTools([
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
    description: 'Add an effect to the clips\' audio rack: click remover, equalizer, low/high cut, compressor, limiter, noise gate, de-esser, de-hum, noise reduction, voice isolation, reverb, echo, pitch shift, stereo tools. Heard in the preview and the export.',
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
    input: obj({ clip_ids: ids('Music or ambience clips'), on: bool('Turn ducking on (default true)'), amount: num('How much quieter under speech, dB (default 12)', { min: 1, max: 40 }), attack: num('Fade down time s (default 0.4)', { min: 0.05, max: 3 }), release: num('Fade back up time s (default 0.8)', { min: 0.05, max: 5 }) }, ['clip_ids']),
    description: 'Make music or ambience automatically get quieter while someone speaks (dialogue clips), and come back up in the gaps. Sets the role to music if it was auto.',
    run: (a) => {
      const c = sound(a.clip_ids);
      const on = a.on ?? true;
      setAudio(c.map((x) => x.id), (au) => ({
        ...au, role: on && (au.role === 'auto' || au.role === 'dialogue') ? 'music' : au.role,
        duck: { ...au.duck, on, ...(a.amount ? { amount: a.amount } : {}), ...(a.attack ? { attack: a.attack } : {}), ...(a.release ? { release: a.release } : {}) },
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

