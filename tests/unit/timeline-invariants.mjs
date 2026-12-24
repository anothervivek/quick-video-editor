// What must be true of any edit, whatever was done to it.

const EPS = 1.01e-4;

/** Problems with the current edit of `t` (from fresh()); empty when all is well. */
export function problems(t, { frames = true } = {}) {
  const { P } = t;
  const { project: p, media, selection } = t.get();
  const out = [];
  const say = (c, what) => out.push(`${c.id} (${c.kind} on ${c.track}): ${what}`);
  const ids = new Set();
  const fps = p.canvas.fps;
  for (const c of p.clips) {
    if (ids.has(c.id)) say(c, 'duplicate id');
    ids.add(c.id);
    const dur = P.clipDur(c);
    for (const [k, v] of Object.entries({ start: c.start, in: c.in, out: c.out, dur, speed: c.speed, fadeIn: c.fadeIn, fadeOut: c.fadeOut })) if (!Number.isFinite(v)) say(c, `${k} is ${v}`);
    if (c.start < 0) say(c, `starts at ${c.start}`);
    if (!(dur > 0.5 / fps)) say(c, `lasts ${dur}`);
    if (!p.tracks.some((x) => x.id === c.track)) say(c, 'has no track');
    else if (!P.trackAccepts(p.tracks.find((x) => x.id === c.track), c.kind)) say(c, 'is on the wrong kind of track');
    if ((c.kind === 'video' || c.kind === 'audio') && !c.freeze) {
      if (c.in < 0) say(c, `source starts at ${c.in}`);
      const len = media.find((m) => m.name === c.media)?.duration ?? Infinity;
      if (c.out > len + 1e-6) say(c, `source ends at ${c.out} of ${len}`);
    }
    if (c.fadeIn > dur + EPS || c.fadeOut > dur + EPS) say(c, 'fade longer than the clip');
    if (c.transition) {
      const max = P.maxTransitionDur(p, c);
      if (!max) say(c, 'transition without a cut');
      else if (c.transition.dur > max + EPS || !(c.transition.dur > 0)) say(c, `transition of ${c.transition.dur}, at most ${max}`);
    }
    for (const [path, keys] of Object.entries(c.kf)) if (keys.some((k) => !Number.isFinite(k.t) || !Number.isFinite(k.v))) say(c, `broken keyframe in ${path}`);
    if (c.linkedTo && !p.clips.some((x) => x.id === c.linkedTo)) say(c, 'linked to nothing');
    if (frames) for (const [k, v] of [['start', c.start], ['end', P.clipEnd(c)]]) if (Math.abs(v * fps - Math.round(v * fps)) > 1e-5) say(c, `${k} is between frames (${v * fps})`);
    if (frames && c.start !== Math.round(c.start * fps) / fps) say(c, `start ${c.start} is not exactly on its frame`);
  }
  for (const tr of p.tracks) {
    const list = p.clips.filter((c) => c.track === tr.id).sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) if (P.clipEnd(list[i - 1]) > list[i].start + EPS) say(list[i], `overlaps ${list[i - 1].id} by ${P.clipEnd(list[i - 1]) - list[i].start}`);
  }
  for (const id of selection) if (!ids.has(id)) out.push(`selection has a clip that is gone: ${id}`);
  return out;
}

/** Small seeded random generator (mulberry32). */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, between: (lo, hi) => lo + next() * (hi - lo), int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}
