// What Whisper gets wrong in its words, whatever the audio: a phrase repeated
// over and over instead of what was said, and endings split off their word.

const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || w;

/**
 * The first stretch where the same few words come again and again, as
 * {at, size, times}, or null. People do say "no no no no": it takes at least
 * four rounds and twelve words, which speech hardly ever has.
 */
export function findLoop(words) {
  const t = words.map((w) => norm(w.text));
  for (let at = 0; at < t.length; at++) {
    for (let size = 1; size <= 12 && at + size * 4 <= t.length; size++) {
      let times = 1;
      while (at + (times + 1) * size <= t.length && t.slice(at, at + size).every((w, i) => t[at + times * size + i] === w)) times++;
      if (times >= 4 && times * size >= 12) return { at, size, times };
    }
  }
  return null;
}

/** Leave two rounds of anything that is still repeated (when listening again didn't help). */
export function dropLoops(words) {
  let out = words;
  for (let hit = findLoop(out); hit; hit = findLoop(out)) out = [...out.slice(0, hit.at + hit.size * 2), ...out.slice(hit.at + hit.size * hit.times)];
  return out;
}

/** Whisper marks a new word with a space before it: ".org", "'s" or a closing quote without one belongs to the word before. */
export const joinsPrevious = (raw) => /^[.,:;!?'’"”)\]%-]/.test(raw);

/** Put the pieces marked `joins` onto the word before them. */
export function joinEndings(words) {
  const out = [];
  for (const { joins, ...w } of words) {
    const last = out[out.length - 1];
    if (joins && last) { last.text += w.text; last.t1 = Math.max(last.t1, w.t1); } else out.push(w);
  }
  return out;
}
