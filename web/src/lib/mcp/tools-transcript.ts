// MCP tools for text-based editing (lib/transcript) and audio sync / multicam
// (lib/multicam). Thin wrappers over the same functions the panels use.

import { editor } from '../editor';
import {
  TRANSCRIPT_FORMATS, TranscriptFormat, currentTranscript, deleteWords, exportTranscript, fillerWords, longPauses, paragraphs, removeAllFillers,
  renameSpeaker, restoreWords, searchTranscript, setSpeaker, shortenPauses, speakerName, transcribeEdit, transcriptMedia, transcriptStore,
} from '../transcript/transcript';
import {
  angleLabel, angles, createMulticam, groupTimeAt, liveMulticams, multicamCuts, setMulticamAudio, setPieceAngle, switchAngle, syncByAudio,
} from '../multicam/multicam';
import { arr, bool, defineTools, fail, ids, int, num, obj, reply, str, text } from './registry';
import { r3 } from './describe';
import { WAIT_DEFAULT, startJob, waitJob } from './jobs';

const waitArg = num('Seconds to wait for the result before returning a job id (default 50)', { min: 0, max: 600 });

/** Make sure every talking clip of the transcript track has its transcript. */
async function ensureTranscript(language?: string, signal?: { canceled: boolean }) {
  const missing = transcriptMedia().filter((m) => !transcriptStore.get().byMedia[m]);
  if (missing.length) await transcribeEdit(language, signal);
}

/** Word indices from explicit indices, an index range, or a phrase (first match after `from`). */
function pickWords(a: { indices?: number[]; from?: number; to?: number; phrase?: string; occurrence?: number }): number[] {
  const t = currentTranscript();
  if (a.indices?.length) return a.indices.filter((i) => i >= 0 && i < t.words.length);
  if (a.phrase) {
    const m = searchTranscript(a.phrase, t);
    if (!m.length) fail(`"${a.phrase}" is not in the transcript`);
    const k = Math.max(0, Math.min(m.length - 1, (a.occurrence ?? 1) - 1));
    const [s, e] = m[k];
    return Array.from({ length: e - s + 1 }, (_, j) => s + j);
  }
  if (a.from !== undefined) {
    const to = a.to ?? a.from;
    return Array.from({ length: Math.max(0, to - a.from + 1) }, (_, j) => a.from! + j).filter((i) => i < t.words.length);
  }
  return fail('Give indices, from/to, or phrase');
}

const pickInput = {
  indices: arr({ type: 'integer' }, 'Word indices (the "i" of get_edit_transcript)'),
  from: int('First word index of a range', { min: 0 }),
  to: int('Last word index of the range (inclusive)', { min: 0 }),
  phrase: str('A word or phrase to find in the transcript instead of indices'),
  occurrence: int('Which match of the phrase (1 = first)', { min: 1 }),
};

defineTools([
  {
    name: 'get_edit_transcript', title: 'Transcript of the edit (words)', readOnly: true,
    input: obj({
      language: str('Spoken language code if it must be transcribed (default auto)'),
      include_cut: bool('Also list words that were cut out (removed: true), which restore_words can bring back. Default true.'),
      wait_seconds: waitArg,
    }),
    description: 'The edit\'s spoken words, word by word, in timeline order, for text-based editing: each word has an index i, text, timeline start/end, whether it was cut out, whether it is a filler, and its speaker. Transcribes on-device the first time (cached per file). The transcript follows the timeline: after cuts, speed changes and reorders it shows what plays now. Use the indices with cut_words / restore_words / tag_speaker.',
    run: async (a, ctx) => {
      const job = startJob('transcript', 'Transcribing', ctx.client, async (progress, signal) => {
        progress(0.05, 'Listening');
        await ensureTranscript(a.language, signal);
        const t = currentTranscript();
        const words = t.words.filter((w) => a.include_cut !== false || !w.removed).map((w) => ({
          i: w.i, text: w.text, start: r3(w.t0), end: r3(w.t1), ...(w.removed ? { removed: true } : {}), ...(w.filler ? { filler: true } : {}),
          ...(w.speaker !== null ? { speaker: speakerName(w.speaker) } : {}),
        }));
        const kept = t.words.filter((w) => !w.removed);
        const text_ = paragraphs(kept).map((p) => p.map((w) => w.text).join(' ')).join('\n');
        return reply(`${kept.length} words spoken, ${t.words.length - kept.length} cut, ${fillerWords(t).length} fillers. Text:\n${text_}\nWords:`, words);
      });
      return waitJob(job, a.wait_seconds ?? WAIT_DEFAULT, ctx);
    },
  },
  {
    name: 'cut_words', title: 'Cut words (text-based editing)', destructive: true,
    label: () => 'Cutting words',
    input: obj(pickInput),
    description: 'Delete spoken words from the video, like deleting text: their time is cut out of every track (ripple) with tiny handles so syllables aren\'t clipped. Pick words by index (from get_edit_transcript), an index range, or a phrase. Cut words stay in the transcript struck through and can be restored.',
    run: async (a) => {
      await ensureTranscript();
      const idx = pickWords(a);
      const t = currentTranscript();
      const words = idx.map((i) => t.words[i]).filter((w) => w && !w.removed);
      if (!words.length) return text('Those words are already cut');
      const secs = deleteWords(words.map((w) => w.i));
      return text(`Cut "${words.map((w) => w.text).join(' ')}" (${secs.toFixed(2)} s removed)`);
    },
  },
  {
    name: 'restore_words', title: 'Restore cut words',
    input: obj(pickInput),
    description: 'Bring back words that were cut out (removed: true in get_edit_transcript), putting their footage back where they were.',
    run: async (a) => {
      await ensureTranscript();
      const n = restoreWords(pickWords(a));
      return text(n ? `Restored ${n} word${n === 1 ? '' : 's'}` : 'None of those words were cut');
    },
  },
  {
    name: 'remove_fillers_from_transcript', title: 'Remove filler words (transcript)', destructive: true,
    input: obj({}),
    description: 'Cut every filler word ("um", "uh", "like,", "you know") found in the edit\'s transcript out of the video, across all tracks. Restorable with restore_words.',
    run: async () => {
      await ensureTranscript();
      const n = removeAllFillers();
      return text(n ? `Removed ${n} filler word${n === 1 ? '' : 's'}` : 'No filler words found');
    },
  },
  {
    name: 'shorten_pauses', title: 'Shorten long pauses', destructive: true,
    input: obj({ max_seconds: num('Longest pause to keep between words (default 0.5)', { min: 0.1, max: 5 }) }),
    description: 'Shorten every pause between spoken words that is longer than max_seconds down to max_seconds (ripple, all tracks).',
    run: async (a) => {
      await ensureTranscript();
      const max = a.max_seconds ?? 0.5;
      const before = longPauses(max + 0.05).length;
      const r = shortenPauses(max);
      return text(before ? `Shortened ${r.count} pause${r.count === 1 ? '' : 's'}, ${r.removed.toFixed(2)} s saved` : `No pauses longer than ${max} s`);
    },
  },
  {
    name: 'tag_speaker', title: 'Tag the speaker of words',
    input: obj({ ...pickInput, speaker: int('Speaker number (1 = Speaker 1); 0 clears', { min: 0, max: 20 }), name: str('Optional name for that speaker') }, ['speaker']),
    description: 'Mark who says the given words (manual speaker labels). They show in the transcript and in transcript exports.',
    run: async (a) => {
      await ensureTranscript();
      const n = a.speaker > 0 ? a.speaker - 1 : null;
      setSpeaker(pickWords(a), n);
      if (n !== null && a.name) renameSpeaker(n, a.name);
      return text(n === null ? 'Cleared the speaker' : `Tagged ${speakerName(n)}`);
    },
  },
  {
    name: 'export_transcript', title: 'Transcript as text', readOnly: true,
    input: obj({ format: str('txt, md (Markdown with timestamps and speakers), srt or vtt', TRANSCRIPT_FORMATS.map((f) => f.value)) }, ['format']),
    description: 'The edit\'s transcript (what plays now, timeline times) as plain text, Markdown, SRT or WebVTT.',
    run: async (a) => {
      await ensureTranscript();
      return text(exportTranscript(a.format as TranscriptFormat));
    },
  },
  {
    name: 'sync_by_audio', title: 'Sync clips by audio',
    input: obj({ clip_ids: ids('Clips of the same moment: camera angles and/or a separate mic recording (2 or more)'), reference_id: str('Clip that stays put (default: the longest recording)') }, ['clip_ids']),
    description: 'Line up recordings of the same moment by cross-correlating their sound (robust to offsets of many minutes). The other clips move on the timeline (onto their own tracks if needed). Returns each clip\'s offset in seconds and a 0..1 confidence; below 0.4 check the result.',
    run: async (a) => {
      const r = await syncByAudio(a.clip_ids, a.reference_id);
      return reply('Synced', r.map((x) => ({ clip: x.clip, media: x.media, ...(x.ref ? { reference: true } : { offset: r3(x.offset), confidence: x.confidence }) })));
    },
  },
  {
    name: 'create_multicam', title: 'Create a multicam clip',
    input: obj({ clip_ids: ids('Synced camera clips (2-9) and optionally the mic recording'), audio_clip_id: str('Clip whose sound the multicam uses (default: the audio-only clip, else the first camera)'), name: str('Name') }, ['clip_ids']),
    description: 'Turn synced clips into a multicam: the cameras become angles on one track (a run of cuts, each showing one angle, camera sound muted) and the chosen source gives the sound. Sync them first with sync_by_audio. Then use switch_angle to cut between cameras.',
    run: async (a) => {
      const id = createMulticam(a.clip_ids, a.audio_clip_id, a.name);
      const g = liveMulticams(editor.get().project).find((x) => x.id === id)!;
      return reply(`Created ${g.name}`, { multicam: id, angles: angles(g).map((i, k) => ({ key: k + 1, source: i, label: g.sources[i].label })), sound: g.audio >= 0 ? angleLabel(g, g.audio) : null });
    },
  },
  {
    name: 'switch_angle', title: 'Switch multicam angle',
    input: obj({
      angle: int('Camera number (1 = Camera 1)', { min: 1, max: 9 }),
      at: num('Timeline time (s) to cut at; the rest of that part shows the angle'),
      whole_part: bool('Change the whole part under `at` instead of cutting there'),
      clip_id: str('A multicam part (clip id) to change entirely, instead of `at`'),
    }, ['angle']),
    description: 'Cut to another camera of a multicam at a time (the part after `at` up to the next cut shows that camera, as far as it has footage), or change a whole part. Preview and export follow.',
    run: (a) => {
      const p = editor.get().project;
      const at = a.at ?? editor.get().time;
      const piece = a.clip_id ? p.clips.find((c) => c.id === a.clip_id) : groupTimeAt(p, at)?.piece;
      const g = piece?.mc && liveMulticams(p).find((x) => x.id === piece.mc!.group);
      if (!piece || !g) return fail('No multicam part there');
      const src = angles(g)[a.angle - 1];
      if (src === undefined) return fail(`${g.name} has ${angles(g).length} cameras`);
      const err = a.clip_id ? setPieceAngle(a.clip_id, src) : switchAngle(src, { cut: !a.whole_part, at });
      if (err) return fail(err);
      return reply(`Now ${angleLabel(g, src)}`, multicamCuts(editor.get().project, g.id).map((c) => ({ clip: c.clip, start: r3(c.start), end: r3(c.end), camera: angles(g).indexOf(c.source) + 1 })));
    },
  },
  {
    name: 'set_multicam_audio', title: 'Multicam sound source',
    input: obj({ multicam: str('Multicam id (from list_multicams)'), source: int('Source index (from list_multicams)', { min: 0 }) }, ['multicam', 'source']),
    description: 'Take a multicam\'s sound from another source (the external mic or one of the cameras).',
    run: (a) => {
      const err = setMulticamAudio(a.multicam, a.source);
      return err ? fail(err) : text('Sound source changed');
    },
  },
  {
    name: 'list_multicams', title: 'List multicam clips', readOnly: true,
    input: obj({}),
    description: 'Multicam clips in the edit: their sources (cameras and mic), sound source and the cuts (which camera plays when).',
    run: () => {
      const p = editor.get().project;
      const gs = liveMulticams(p);
      if (!gs.length) return text('No multicam clips. Use sync_by_audio then create_multicam.');
      return reply(`${gs.length} multicam clip${gs.length === 1 ? '' : 's'}`, gs.map((g) => ({
        id: g.id, name: g.name,
        sources: g.sources.map((s, i) => ({ source: i, label: s.label, media: s.media, kind: s.kind, ...(s.kind === 'video' ? { camera: angles(g).indexOf(i) + 1 } : {}) })),
        sound: g.audio,
        cuts: multicamCuts(p, g.id).map((c) => ({ clip: c.clip, start: r3(c.start), end: r3(c.end), camera: angles(g).indexOf(c.source) + 1 })),
      })));
    },
  },
]);
