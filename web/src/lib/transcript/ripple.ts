// Timeline surgery for text-based editing: take a stretch of time out of the
// whole edit (every unlocked track, closing the gap), and put source time back
// in at a cut. Pure functions of the project so they can run anywhere (panel,
// MCP tools, tests).

import { splitClip } from '../anim';
import { Clip, Project, clipDur, clipEnd, fpsOf, toFrame, uid, soundless, withClock } from '../project';
import { trimClip } from '../timeline-actions';

const EPS = 1e-4;
const MIN_PIECE = 1 / 60; // s; shorter leftovers are dropped

const lockedTracks = (p: Project) => new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));

/** Merge overlapping / touching ranges, sorted. */
export function mergeRanges(ranges: { t0: number; t1: number }[], join = 0.005): { t0: number; t1: number }[] {
  const s = ranges.filter((r) => r.t1 - r.t0 > EPS).map((r) => ({ ...r })).sort((a, b) => a.t0 - b.t0);
  const out: { t0: number; t1: number }[] = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r.t0 <= last.t1 + join) last.t1 = Math.max(last.t1, r.t1);
    else out.push(r);
  }
  return out;
}

/**
 * Remove timeline time [t0, t1) from every unlocked track and close the gap:
 * clips inside are dropped, clips across an edge are trimmed, clips spanning
 * the whole range are split around it, later clips and markers move left.
 */
export function removeTimeRange(p: Project, t0: number, t1: number, keepWhole?: (c: Clip) => boolean): Project {
  const d = t1 - t0;
  if (d <= EPS) return p;
  const locked = lockedTracks(p);
  const clips: Clip[] = [];
  for (const c of p.clips) {
    if (locked.has(c.track)) { clips.push(c); continue; }
    const s = c.start, e = clipEnd(c);
    // A music bed across the cut keeps playing; only its end comes in.
    if (s < t0 && e > t1 && keepWhole?.(c)) { clips.push(trimClip(c, 'r', e - d)); continue; }
    if (e <= t0 + EPS) { clips.push(c); continue; }
    if (s >= t1 - EPS) { clips.push({ ...c, start: s - d }); continue; }
    if (s >= t0 - EPS && e <= t1 + EPS) continue; // inside: gone
    if (s < t0 && e > t1) {
      // Spans the range: keep both sides (split keeps speed, keyframes and effects right).
      const [left, rest] = splitClip(c, t0 - s, uid('c'));
      const [, right] = splitClip(rest, t1 - t0, rest.id);
      if (clipDur(left) >= MIN_PIECE) clips.push({ ...left, fadeOut: 0 });
      if (clipDur(right) >= MIN_PIECE) clips.push({ ...right, start: t0, transition: null, fadeIn: 0 });
      continue;
    }
    if (s < t0) { // tail inside
      const left = trimClip(c, 'r', t0);
      if (clipDur(left) >= MIN_PIECE) clips.push(left);
      continue;
    }
    // head inside
    const right = trimClip(c, 'l', t1);
    if (clipDur(right) >= MIN_PIECE) clips.push({ ...right, start: t0 });
  }
  const markers = p.markers.filter((m) => m.t < t0 || m.t >= t1).map((m) => (m.t >= t1 ? { ...m, t: m.t - d } : m));
  return { ...p, clips, markers };
}

/** Remove several timeline ranges (merged, put on whole frames, removed from the last to the first). Returns the project and seconds removed. */
export function removeTimeRanges(p: Project, ranges: { t0: number; t1: number }[], keepWhole?: (c: Clip) => boolean): { project: Project; removed: number } {
  const fps = fpsOf(p);
  const merged = mergeRanges(mergeRanges(ranges).map((r) => ({ t0: toFrame(r.t0, fps), t1: toFrame(r.t1, fps) })));
  let out = p;
  let removed = 0;
  for (let i = merged.length - 1; i >= 0; i--) {
    out = removeTimeRange(out, merged[i].t0, merged[i].t1, keepWhole);
    removed += merged[i].t1 - merged[i].t0;
  }
  return { project: out, removed };
}

// ---------------------------------------------------------------- putting time back

/** The timebase a clip's source time belongs to: its media, or its multicam group (all angles share one clock). */
export function timebase(p: Project, c: Clip): { key: string; zero: number } | null {
  if ((c.kind !== 'video' && c.kind !== 'audio') || !c.media || soundless(c) || c.reverse) return null;
  if (c.mc) {
    const g = p.multicams?.find((m) => m.id === c.mc!.group);
    const src = g?.sources[c.mc.source];
    if (g && src) return { key: 'mc:' + g.id, zero: src.zero };
  }
  return { key: 'm:' + c.media, zero: 0 };
}

const plainSpeed = (c: Clip) => !c.curve || c.curve.length < 2;
/** Source seconds per timeline second. */
export const rate = (c: Clip) => (plainSpeed(c) ? c.speed || 1 : (c.out - c.in) / Math.max(1e-6, clipDur(c)));

/** Can b be joined onto a (same source, continuous, same look)? */
function joinable(a: Clip, b: Clip): boolean {
  if (a.track !== b.track || a.media !== b.media || a.reverse || b.reverse || !plainSpeed(a) || !plainSpeed(b)) return false;
  if (Math.abs(a.speed - b.speed) > 1e-6 || Math.abs(a.out - b.in) > 2e-3 || Math.abs(clipEnd(a) - b.start) > 2e-3) return false;
  if (Object.keys(a.kf ?? {}).length || Object.keys(b.kf ?? {}).length || b.transition) return false;
  const strip = (c: Clip) => JSON.stringify({ ...c, id: 0, start: 0, in: 0, out: 0, fadeIn: 0, fadeOut: 0, anim: 0, transition: 0, clock: 0 });
  return strip(a) === strip(b);
}

/** Join pieces that became continuous again. */
function rejoin(p: Project, ids: Set<string>): Project {
  let clips = p.clips;
  for (const id of ids) {
    const a = clips.find((c) => c.id === id);
    if (!a) continue;
    const b = clips.find((c) => c !== a && joinable(a, c));
    if (b) clips = clips.filter((c) => c !== b).map((c) => (c === a ? withClock({ ...a, out: b.out, fadeOut: b.fadeOut, anim: { ...a.anim, out: b.anim.out } }, a.clock?.at ?? 0, b.clock?.after ?? 0) : c));
    const z = clips.find((c) => c.id === id)!;
    const before = clips.find((c) => c !== z && joinable(c, z));
    if (before) clips = clips.filter((c) => c !== z).map((c) => (c === before ? withClock({ ...before, out: z.out, fadeOut: z.fadeOut, anim: { ...before.anim, out: z.anim.out } }, before.clock?.at ?? 0, z.clock?.after ?? 0) : c));
  }
  return clips === p.clips ? p : { ...p, clips };
}

/**
 * Put source time back at a cut. `a` ends and/or `b` starts at timeline time
 * `at` on the transcript's track; [g0, g1) is time on their shared clock
 * (source time + timebase zero, see timebase()) that is missing between them,
 * or before `b` / after `a` at the ends. Clips on other tracks cut at the same place on the
 * same clock (camera + microphone) get theirs back too; everything after the
 * cut moves right.
 */
export function restoreSource(p: Project, at: number, aId: string | null, bId: string | null, g0: number, g1: number): Project {
  const a = aId ? p.clips.find((c) => c.id === aId) : undefined;
  const b = bId ? p.clips.find((c) => c.id === bId) : undefined;
  const lead = a ?? b;
  if (!lead || g1 - g0 <= EPS) return p;
  const tb = timebase(p, lead);
  if (!tb) return p;
  const r = rate(lead);
  const d = (g1 - g0) / r; // timeline seconds put back
  const locked = lockedTracks(p);

  const touched = new Set<string>(); // clips handled explicitly (not shifted)
  const added: Clip[] = [];
  const changed = new Map<string, Clip>();
  const pairs: { x?: Clip; y?: Clip }[] = [];
  // The transcript track's own pair, then the same cut on every other track.
  pairs.push({ x: a, y: b });
  for (const t of p.tracks) {
    if (t.id === lead.track || locked.has(t.id)) continue;
    const x = p.clips.find((c) => c.track === t.id && Math.abs(clipEnd(c) - at) < 2e-3);
    const y = p.clips.find((c) => c.track === t.id && Math.abs(c.start - at) < 2e-3);
    const ok = (c?: Clip) => { const k = c && timebase(p, c); return !!k && k.key === tb.key && Math.abs(rate(c!) - r) < 1e-6; };
    const xs = ok(x) ? x : undefined, ys = ok(y) ? y : undefined;
    // The missing stretch must be missing on that track too.
    const gx = xs ? xs.out + timebase(p, xs)!.zero : null, gy = ys ? ys.in + timebase(p, ys)!.zero : null;
    const fitsX = gx === null || gx <= g0 + 2e-3;
    const fitsY = gy === null || gy >= g1 - 2e-3;
    if ((xs || ys) && fitsX && fitsY) pairs.push({ x: xs, y: ys });
  }
  for (const { x, y } of pairs) {
    const ref = x ?? y!;
    const z = timebase(p, ref)!.zero;
    const lo = g0 - z, hi = g1 - z; // in this clip's source time
    if (x && Math.abs(x.out - lo) < 2e-3) {
      changed.set(x.id, { ...x, out: hi });
      touched.add(x.id);
    } else if (y && Math.abs(y.in - hi) < 2e-3) {
      changed.set(y.id, { ...y, in: lo, start: at });
      touched.add(y.id);
      continue; // y grows to the right from `at`; don't shift it
    } else {
      const piece: Clip = { ...ref, id: uid('c'), start: at, in: lo, out: hi, fadeIn: 0, fadeOut: 0, transition: null, anim: {}, kf: {} };
      added.push(piece);
      touched.add(piece.id);
    }
    if (y) {
      changed.set(y.id, { ...(changed.get(y.id) ?? y), start: (changed.get(y.id) ?? y).start + d });
      touched.add(y.id);
    }
  }
  const clips = p.clips.map((c) => {
    if (changed.has(c.id)) return changed.get(c.id)!;
    if (touched.has(c.id) || locked.has(c.track)) return c;
    return c.start >= at - 2e-3 ? { ...c, start: c.start + d } : c;
  });
  const markers = p.markers.map((m) => (m.t >= at - 2e-3 ? { ...m, t: m.t + d } : m));
  return rejoin({ ...p, clips: [...clips, ...added].filter((c) => clipDur(c) >= MIN_PIECE || !touched.has(c.id)), markers }, new Set([...touched]));
}
