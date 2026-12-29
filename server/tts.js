// Text to speech: natural voices and the user's own (voices.js), and the voices
// built into the system: `say` on a Mac, Windows' own speech voices
// (System.Speech, through PowerShell) on a PC. The
// result is saved as an .m4a in the media folder, so it behaves like any
// imported audio clip.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIRS, uniquePath } from './paths.js';
import { rename } from './files.js';
import { FFMPEG } from './bin.js';
import { run, probe } from './media.js';
import { aiVoices, isAiVoice, speakAi } from './voices.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
let voiceList = null;

// ---------------------------------------------------------------- the two systems

const mac = {
  async voices() {
    const { stdout } = await run('say', ['-v', '?']);
    return stdout.split('\n').map((line) => {
      const m = line.match(/^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]+)\s+#\s?(.*)$/);
      return m && { id: m[1].trim(), name: m[1].trim(), lang: m[2].replace('-', '_'), sample: m[3].trim() };
    });
  },
  speak: ({ voice, wpm, textFile, wav }) => run('say', [...(voice ? ['-v', voice.id] : []), '-r', String(wpm), '--file-format=WAVE', '--data-format=LEI16@22050', '-o', wav, '-f', textFile]),
};

/**
 * Run a fixed PowerShell script. Values reach it only through environment
 * variables and files, never as part of the command. (The scripts use no double
 * quotes: those would need another layer of escaping.)
 */
const powershell = (script, env = {}) => run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
  `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ${script}; $s.Dispose()`],
{ env: { ...process.env, ...env } });

/** Words per minute to Windows' -10..10 scale (0 is about 180 wpm, 10 is three times as fast). */
export const sapiRate = (wpm) => Math.max(-10, Math.min(10, Math.round((10 * Math.log(wpm / 180)) / Math.log(3))));

export function parseSapiVoices(stdout) {
  return stdout.split(/\r?\n/).map((line) => {
    const [id, lang] = line.replace(/^\ufeff/, '').split('\t');
    return id && lang ? { id, name: id.replace(/^Microsoft /, '').replace(/ Desktop$/, ''), lang: lang.trim().replace('-', '_') } : null;
  });
}

const windows = {
  async voices() {
    const { stdout } = await powershell('$s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name + [char]9 + $_.VoiceInfo.Culture.Name }');
    return parseSapiVoices(stdout);
  },
  speak: ({ voice, wpm, textFile, wav }) => powershell(
    'if ($env:QVE_VOICE) { $s.SelectVoice($env:QVE_VOICE) }; $s.Rate = [int]$env:QVE_RATE; $s.SetOutputToWaveFile($env:QVE_OUT); $s.Speak([IO.File]::ReadAllText($env:QVE_TEXT, [Text.Encoding]::UTF8))',
    { QVE_VOICE: voice?.id ?? '', QVE_RATE: String(sapiRate(wpm)), QVE_OUT: wav, QVE_TEXT: textFile }),
};

const system = { darwin: mac, win32: windows }[process.platform];

// ----------------------------------------------------------------

/** [{id, name, lang, sample?, group?, note?}]. `id` is what POST /api/tts takes. Our own voices come first. */
export async function listVoices() {
  return [...aiVoices(), ...(await systemVoices().catch(() => []))];
}

async function systemVoices() {
  if (!system) return [];
  if (!voiceList) {
    voiceList = system.voices().then((all) => all.filter((v, i) => v && all.findIndex((o) => o && o.id === v.id) === i))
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

/** Speak into a temporary WAV and hand it to `use`. */
async function speak({ text, voice, rate, signal }, use) {
  const voices = isAiVoice(voice) ? aiVoices() : await listVoices();
  const chosen = voice ? voices.find((v) => v.id === voice || v.name.toLowerCase() === String(voice).toLowerCase()) : null;
  if (voice && !chosen) throw fail(400, `Unknown voice "${voice}"`);
  const wpm = Math.round(Math.min(500, Math.max(60, Number(rate) || 175)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qve-tts-'));
  try {
    const textFile = path.join(tmp, 'text.txt');
    const wav = path.join(tmp, 'speech.wav');
    fs.writeFileSync(textFile, text);
    if (chosen?.group) await speakAi({ voice: chosen, text, wpm, wav, dir: tmp, signal });
    else if (system) await system.speak({ voice: chosen, wpm, textFile, wav });
    else throw fail(501, 'The system voices need macOS or Windows');
    return await use(wav, tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Speak `text` and save it to the media folder. Returns the media item (as listMedia). */
export async function makeSpeech({ text, voice, rate } = {}, signal) {
  text = String(text || '').trim();
  if (!text) throw fail(400, 'Type some text to speak');
  if (text.length > 20000) throw fail(400, 'The text is too long (20,000 characters at most)');
  return speak({ text, voice, rate, signal }, async (wav, tmp) => {
    const m4a = path.join(tmp, 'speech.m4a');
    await run(FFMPEG, ['-v', 'error', '-y', '-i', wav, '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', ...(isAiVoice(voice) ? ['-metadata', 'comment=AI-generated voice'] : []), '-movflags', '+faststart', m4a]);
    const dest = uniquePath(DIRS.media, fileTitle(text), '.m4a');
    fs.copyFileSync(m4a, dest + '.part');
    await rename(dest + '.part', dest);
    return { name: path.basename(dest), ...(await probe(dest)), mtime: fs.statSync(dest).mtimeMs };
  });
}

/** A short spoken sample as WAV bytes, for auditioning a voice. Nothing is saved. */
export async function previewSpeech({ text, voice, rate } = {}, signal) {
  text = String(text || '').trim().slice(0, 300) || 'Hello, this is my voice.';
  return speak({ text, voice, rate, signal }, (wav) => fs.readFileSync(wav));
}
