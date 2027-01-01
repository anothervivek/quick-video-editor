// One player for many clips. Copies of the same video that run a little behind each other (ghosts, trails, a cutout
// over its own background) don't each need a decoder: the one furthest ahead plays, the others show the pictures it
// showed a moment ago, which the engine keeps on the graphics card.

/** A clip that is on at the moment looked at. */
export interface Sharer {
  id: string;
  to: number; // s, when it goes
  /** Its source time at timeline time t. */
  at(t: number): number;
  /** It may do without a player of its own (silent, and nothing else needs its element). */
  can: boolean;
}

export const REACH = 0.8; // s of video a copy may be behind
const SOON = 1; // s ahead: a copy that drifts out of reach by then plays by itself from the start

/** Who shows whose pictures at time t: follower -> the clip that plays. Everybody in `list` plays the same video. */
export function shareOut<T extends Sharer>(list: readonly T[], t: number): Map<string, T> {
  const out = new Map<string, T>(), leads: { x: T; now: number }[] = [];
  const all = list.map((x, i) => ({ x, i, now: x.at(t) }));
  // Furthest ahead first; of equals one that has to play anyway, then the one that stays longest.
  all.sort((a, b) => (Math.abs(b.now - a.now) > 1e-3 ? b.now - a.now : Number(a.x.can) - Number(b.x.can) || b.x.to - a.x.to || a.i - b.i));
  for (const e of all) {
    const lead = e.x.can && leads.find((l) => {
      const end = Math.max(t, Math.min(e.x.to, l.x.to, t + SOON) - 1e-3), later = l.x.at(end) - e.x.at(end);
      return l.now - e.now <= REACH && later <= REACH && later > -0.02;
    });
    if (lead) out.set(e.x.id, lead.x); else leads.push(e);
  }
  return out;
}
