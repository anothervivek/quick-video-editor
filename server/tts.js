// Text to speech with the voices built into macOS (`say`). The result is saved
// as an .m4a in the media folder, so it behaves like any imported audio clip.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIRS, uniquePath } from './paths.js';
import { FFMPEG } from './bin.js';
import { run, probe } from './media.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
let voiceList = null;

/** [{id, name, lang, sample}] from `say -v ?`. `id` is what POST /api/tts takes. */
export async function listVoices() {
  if (!voiceList) {
    voiceList = run('say', ['-v', '?']).then(({ stdout }) => stdout.split('\n').map((line) => {
      const m = line.match(/^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]+)\s+#\s?(.*)$/);
      return m && { id: m[1].trim(), name: m[1].trim(), lang: m[2].replace('-', '_'), sample: m[3].trim() };
    }).filter((v, i, all) => v && all.findIndex((o) => o && o.id === v.id) === i))
      .catch((err) => { voiceList = null; throw err; });
  }
  return voiceList;
}

/** "Voice - first few words" */
function fileTitle(text) {
  const words = text.replace(/[\s/\\:*?"<>|]+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
  const cut = words.length > 40 ? words.slice(0, 40).replace(/\s+\S*$/, '') || words.slice(0, 40) : words;
  const short = cut.replace(/[\s.,;!?'-]+$/, '');
  return `Voice - ${short || 'speech'}`;
}

/** Speak `text` and save it to the media folder. Returns the media item (as listMedia). */
export async function makeSpeech({ text, voice, rate } = {}) {
  text = String(text || '').trim();
  if (!text) throw fail(400, 'Type some text to speak');
  if (text.length > 20000) throw fail(400, 'The text is too long (20,000 characters at most)');
  const voices = await listVoices();
  const chosen = voice ? voices.find((v) => v.id === voice || v.name.toLowerCase() === String(voice).toLowerCase()) : null;
  if (voice && !chosen) throw fail(400, `Unknown voice "${voice}"`);
  const wpm = Math.round(Math.min(500, Math.max(60, Number(rate) || 175)));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-tts-'));
  try {
    const textFile = path.join(tmp, 'text.txt');
    const aiff = path.join(tmp, 'speech.aiff');
    const m4a = path.join(tmp, 'speech.m4a');
    fs.writeFileSync(textFile, text);
    await run('say', [...(chosen ? ['-v', chosen.id] : []), '-r', String(wpm), '-o', aiff, '-f', textFile]);
    await run(FFMPEG, ['-v', 'error', '-y', '-i', aiff, '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', m4a]);
    const dest = uniquePath(DIRS.media, fileTitle(text), '.m4a');
    fs.copyFileSync(m4a, dest + '.part');
    fs.renameSync(dest + '.part', dest);
    return { name: path.basename(dest), ...(await probe(dest)), mtime: fs.statSync(dest).mtimeMs };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** A short spoken sample as WAV bytes, for auditioning a voice. Nothing is saved. */
export async function previewSpeech({ text, voice, rate } = {}) {
  text = String(text || '').trim().slice(0, 300) || 'Hello, this is my voice.';
  const voices = await listVoices();
  const chosen = voice ? voices.find((v) => v.id === voice || v.name.toLowerCase() === String(voice).toLowerCase()) : null;
  if (voice && !chosen) throw fail(400, `Unknown voice "${voice}"`);
  const wpm = Math.round(Math.min(500, Math.max(60, Number(rate) || 175)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-tts-'));
  try {
    const textFile = path.join(tmp, 'text.txt');
    const wav = path.join(tmp, 'preview.wav');
    fs.writeFileSync(textFile, text);
    await run('say', [...(chosen ? ['-v', chosen.id] : []), '-r', String(wpm), '--file-format=WAVE', '--data-format=LEI16@22050', '-o', wav, '-f', textFile]);
    return fs.readFileSync(wav);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
