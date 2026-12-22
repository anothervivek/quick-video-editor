// Audio files made from other media: "extract audio" from a video, and
// voiceover recordings from the browser (webm/opus) turned into m4a.

import fs from 'node:fs';
import path from 'node:path';
import { DIRS, uniquePath } from './paths.js';
import { mediaPath, probe, run } from './media.js';
import { FFMPEG } from './bin.js';
import { mediaItem } from './sfx.js';

/** Write the soundtrack of media/`name` to a new .m4a next to it. */
export async function extractAudio(name) {
  const src = mediaPath(name);
  const info = await probe(src);
  if (info.kind !== 'video') throw Object.assign(new Error('Only videos have a soundtrack to extract'), { status: 400 });
  if (!info.hasAudio) throw Object.assign(new Error('This video has no sound'), { status: 400 });
  const dest = uniquePath(DIRS.media, `${path.parse(name).name} (audio)`, '.m4a');
  const tmp = dest + '.part.m4a';
  try {
    await run(FFMPEG, ['-y', '-v', 'error', '-i', src, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp]);
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return mediaItem(path.basename(dest));
}

/** Save a voiceover recording (request body: any audio ffmpeg reads) as an .m4a in media/. */
export async function saveRecording(req, baseName) {
  const clean = path.basename(String(baseName || 'Voiceover')).replace(/\.[^.]+$/, '') || 'Voiceover';
  const raw = path.join(DIRS.cache, `rec-${Date.now()}.bin`);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(raw);
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    req.on('error', reject);
  });
  const dest = uniquePath(DIRS.media, clean, '.m4a');
  const tmp = dest + '.part.m4a';
  try {
    await run(FFMPEG, ['-y', '-v', 'error', '-i', raw, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp]);
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(raw, { force: true });
  }
  return mediaItem(path.basename(dest));
}
