// Finding the moments of a long recording that work on their own as a short.
// Pure: words in, moments out. It reads the transcript the way an editor skims
// one: a good moment opens on something that makes you stop (a question, a
// number, a strong claim), needs nothing said before it, stays on subject,
// keeps talking, and ends on a finished thought followed by a breath.
//
// The word lists are English. In other languages questions, numbers, pace,
// pauses and subject still count.

export interface MomentWord { t0: number; t1: number; text: string; end?: boolean }
export interface Moment {
  t0: number;
  t1: number;
  /** 0..100 */
  score: number;
  title: string;
  /** What is said. */
  text: string;
  /** Why it was picked, for people. */
  reasons: string[];
  /** Index of the first and last word. */
  from: number;
  to: number;
}
export interface MomentOptions { min: number; max: number; count: number }

const set = (s: string) => new Set(s.split(' '));
const STOP = set("a an the and or but so if then than that this these those there here it its it's i i'm i've i'd me my we we're we've us our you you're your he she they them their his her him is are was were be been being am do does did done have has had having will would can could should may might must of in on at to for from with by as about into over after before up down out off just really very like know think got get go going went come okay ok yeah yes no not don't didn't doesn't isn't wasn't can't won't what when where who which how why all some any more most much many one also because um uh well right actually kind sort lot thing things something");
/** Openings that lean on what came before. */
const LEANS = set('and but so or because which that then also plus however anyway it he she they this those these them otherwise therefore again');
const HOUSEKEEPING = /\b(welcome (back|to)|thanks? (you )?(so much |very much )?for (watching|listening|having|joining|tuning)|subscribe|my name is|before we (start|begin|get started)|in this (video|episode)|let's get started|see you (next|in the)|sponsor|all rights reserved|public domain|can you hear me|next question|another (good )?(one|question)|how do you hear|sound check)\b/i;
const HOOKS: [RegExp, string][] = [
  [/\b(never|nobody|no one|everyone|always|worst|best|biggest|hardest|craziest|scariest|most important|only (thing|way|reason)|first time)\b/i, 'Makes a strong claim'],
  [/\b(secret|mistake|truth|surpris\w+|shock\w+|crazy|insane|incredible|unbelievable|amazing|weird|terrif\w+|fail\w*|almost died|changed my life|turns out|what if|imagine)\b/i, 'Has a surprise in it'],
  [/\b(how to|here's (how|why|what)|the reason|the trick|the key|you (should|need|have) to|if you (want|ever)|step one|tip)\b/i, 'Tells you how or why'],
  [/\b(when i was|i remember|one (day|time|night)|the day|years? ago|i was (so|just|in)|i thought|i realized|i felt)\b/i, 'Starts a story'],
];
const PAYOFF = /\b(that's (why|how|what|when)|that is (why|how|what)|so (that's|the)|the (point|lesson|key|answer|result)|in the end|remember|ever since|and that)\b/i;
const FEELING = /\b(love|loved|hate|afraid|scared|fear|proud|happy|sad|cry|cried|laugh\w*|beautiful|dream\w*|hope|heart|miss|joy|pain|excited|grateful|lonely)\b/gi;

const ENDS = /[.!?…。！？।]["'”’)\]]*$/;
const bare = (w: string) => w.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']/gu, '');

export interface Sentence { from: number; to: number; t0: number; t1: number; text: string; /** Silence after it. */ gap: number }

/** Words into sentences: at end marks, and at long pauses where there are none. */
export function sentences(words: MomentWord[]): Sentence[] {
  const out: Sentence[] = [];
  let from = 0;
  words.forEach((w, i) => {
    const next = words[i + 1];
    const gap = next ? next.t0 - w.t1 : 10;
    if (next && !ENDS.test(w.text) && gap < 1.2 && i - from < 60) return;
    out.push({ from, to: i, t0: words[from].t0, t1: w.t1, text: words.slice(from, i + 1).map((x) => x.text).join(' '), gap });
    from = i + 1;
  });
  return out;
}

/** The words this recording is about: said often, by its own measure. */
function subjects(words: MomentWord[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const w of words) { const b = bare(w.text); if (b.length > 3 && !STOP.has(b)) n.set(b, (n.get(b) ?? 0) + 1); }
  return new Map([...n].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]).slice(0, 40));
}

function opening(s: Sentence): { score: number; reasons: string[] } {
  const ws = s.text.split(/\s+/), first = bare(ws[0] ?? ''), reasons: string[] = [];
  let score = 0;
  if (/\?/.test(s.text)) { score += 1; reasons.push('Opens with a question'); }
  for (const [re, why] of HOOKS) if (re.test(s.text)) { score += 0.7; reasons.push(why); }
  if (/\d/.test(s.text) || /\b(hundred|thousand|million|billion|percent)\b/i.test(s.text)) { score += 0.4; reasons.push('Has a number'); }
  if (/\byou(r|'re)?\b/i.test(s.text)) score += 0.25;
  if (ws.length >= 5 && ws.length <= 18) score += 0.3;
  if (ws.length < 3) score -= 0.6;
  if (LEANS.has(first)) score -= first === 'this' || first === 'these' ? 0.4 : 0.9;
  return { score: Math.max(-1, Math.min(2, score)), reasons };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A short title from the opening: the question or claim itself, without "so, um" in front. */
export function titleOf(list: Sentence[]): string {
  const best = [...list.slice(0, 3)].map((s, i) => ({ s, v: opening(s).score - i * 0.5 })).sort((a, b) => b.v - a.v)[0]?.s ?? list[0];
  let ws = best.text.split(/\s+/);
  while (ws.length > 4 && (LEANS.has(bare(ws[0])) || /^(um|uh|well|okay|ok|yeah|yes|no|now|like|you|i)$/.test(bare(ws[0])) && /,$/.test(ws[0]))) ws = ws.slice(1);
  const whole = ws.join(' ');
  if (/\?["'”’]?$/.test(whole) && whole.length <= 80) return cap(whole); // a question is a title as it stands
  if (ws.length > 9) {
    // Up to a comma if there is one in a good place, else eight words that don't end on "the".
    const comma = ws.findIndex((w, i) => i >= 3 && i < 9 && /[,;:]$/.test(w));
    ws = ws.slice(0, comma >= 0 ? comma + 1 : 8);
    while (ws.length > 4 && STOP.has(bare(ws[ws.length - 1]))) ws.pop();
  }
  const t = cap(ws.join(' ').replace(/[,;:.…]+$/, ''));
  return t.length > 70 ? t.slice(0, 67).replace(/\s\S*$/, '') + '…' : t;
}

/** The best moments, best first, none overlapping another. */
export function findMoments(words: MomentWord[], o: MomentOptions): Moment[] {
  if (!words.length) return [];
  const S = sentences(words), about = subjects(words);
  const top = Math.max(1, ...about.values());
  const mid = (o.min + o.max) / 2, half = Math.max(1, (o.max - o.min) / 2);
  const found: (Moment & { raw: number })[] = [];
  for (let i = 0; i < S.length; i++) {
    if (HOUSEKEEPING.test(S[i].text)) continue;
    const open = opening(S[i]);
    let best: (Moment & { raw: number }) | null = null;
    let talk = 0, chores = 0;
    for (let j = i; j < S.length; j++) {
      talk += S[j].t1 - S[j].t0;
      if (HOUSEKEEPING.test(S[j].text)) chores++;
      const dur = S[j].t1 - S[i].t0;
      if (dur > o.max) break;
      if (dur < o.min) continue;
      const last = S[j], reasons = [...open.reasons];
      let v = open.score;
      if (i === 0 || S[i - 1].gap > 0.5) v += 0.25; // a fresh start
      if (ENDS.test(last.text)) v += 0.4; else v -= 0.6;
      if (/\?["'”’]?$/.test(last.text)) v -= 0.6; // never stop on a question
      if (/\b(i'll|let me|we'll|next up|first)\b[^.!?]*[.!?]?$/i.test(last.text)) v -= 0.4; // promises more
      if (last.gap > 0.5) { v += 0.35; if (ENDS.test(last.text)) reasons.push('Ends on a finished thought'); }
      if (PAYOFF.test(last.text) || (j > i && PAYOFF.test(S[j - 1].text))) { v += 0.5; reasons.push('Lands a point'); }
      if (j + 1 < S.length && LEANS.has(bare(S[j + 1].text.split(' ')[0])) && S[j + 1].gap < 0.3) v -= 0.25; // the thought goes on
      const n = last.to - S[i].from + 1, pace = n / dur;
      v += pace > 2 ? 0.3 : pace < 1.2 ? -0.8 : 0;
      v -= Math.max(0, 0.75 - talk / dur) * 2; // mostly silence or music
      // On one of the recording's own subjects, more than once.
      const said = new Map<string, number>();
      for (let k = S[i].from; k <= last.to; k++) { const b = bare(words[k].text); if (about.has(b)) said.set(b, (said.get(b) ?? 0) + 1); }
      v += Math.min(0.6, [...said].reduce((a, [w, c]) => a + (Math.min(c, 3) / 3) * (about.get(w)! / top), 0) * 0.3);
      const feels = [...S.slice(i, j + 1).map((s) => s.text).join(' ').matchAll(FEELING)].length;
      if (feels) { v += Math.min(0.5, feels * 0.2); if (feels > 1) reasons.push('Has feeling in it'); }
      v -= chores * 0.8;
      v -= (Math.abs(dur - mid) / half) * 0.15;
      if (!best || v > best.raw) {
        best = { raw: v, score: 0, t0: S[i].t0, t1: last.t1, from: S[i].from, to: last.to, title: titleOf(S.slice(i, j + 1)), text: S.slice(i, j + 1).map((s) => s.text).join(' '), reasons: [...new Set(reasons)].slice(0, 3) };
      }
    }
    if (best) found.push(best);
  }
  found.sort((a, b) => b.raw - a.raw);
  const out: Moment[] = [];
  for (const { raw, ...m } of found) {
    if (out.length >= o.count) break;
    if (out.some((k) => m.t0 < k.t1 && m.t1 > k.t0)) continue;
    out.push({ ...m, score: Math.round(100 / (1 + Math.exp(-(raw - 1) * 1.1))) });
  }
  return out;
}
