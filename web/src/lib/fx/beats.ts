// The song's tempo (canvas.beat): beat n is at offset + n * 60 / bpm. Bars are
// four beats, counted from the offset.

import type { Canvas } from '../project';

export type Beat = NonNullable<Canvas['beat']>;
export const BAR = 4;
export const MIN_BPM = 20, MAX_BPM = 400;

export const beatToTime = (b: Beat, n: number) => b.offset + (n * 60) / b.bpm;
export const timeToBeat = (b: Beat, t: number) => ((t - b.offset) * b.bpm) / 60;
/** The nearest beat to t (`div` 2 = half beats, 4 = quarter beats). */
export const nearestBeat = (b: Beat, t: number, div = 1) => beatToTime(b, Math.round(timeToBeat(b, t) * div) / div);

/** Every `every` beats between two times: the beat's number and its time. */
export function beatsIn(b: Beat, from: number, to: number, every = 1): { n: number; t: number }[] {
  const out: { n: number; t: number }[] = [];
  const first = Math.ceil(timeToBeat(b, Math.max(0, from)) / every - 1e-6);
  for (let i = first; beatToTime(b, i * every) <= to + 1e-9 && out.length < 20_000; i++) out.push({ n: i * every, t: beatToTime(b, i * every) });
  return out;
}

/** How often to draw a line so they stay `minPx` apart: a beat, a bar, two bars, four... */
export function beatStep(b: Beat, pps: number, minPx: number): number {
  let n = 1;
  while (((n * 60) / b.bpm) * pps < minPx && n < 4096) n *= n === 1 ? BAR : 2;
  return n;
}

/** "3.2": bar and beat, both from 1. Beats before the first one have no name. */
export const beatName = (n: number) => `${Math.floor(n / BAR) + 1}.${(((Math.floor(n) % BAR) + BAR) % BAR) + 1}`;

/** Tempo and offset that fit a list of found beats (least squares over the beat numbers). */
export function gridFrom(times: number[], bpmHint?: number): Beat | null {
  if (times.length < 4) return null;
  const t = [...times].sort((a, b) => a - b);
  const gaps = t.slice(1).map((x, i) => x - t[i]).filter((g) => g > 0.05).sort((a, b) => a - b);
  if (!gaps.length) return null;
  const guess = bpmHint && bpmHint > 0 ? 60 / bpmHint : gaps[gaps.length >> 1];
  // Number each beat from the one before it, so a slightly wrong guess can't drift over a long song.
  const ns = [0];
  for (let i = 1; i < t.length; i++) ns.push(ns[i - 1] + Math.max(1, Math.round((t[i] - t[i - 1]) / guess)));
  const mn = ns.reduce((a, b) => a + b, 0) / ns.length, mt = t.reduce((a, b) => a + b, 0) / t.length;
  let a = 0, b = 0;
  ns.forEach((n, i) => { a += (n - mn) * (t[i] - mt); b += (n - mn) ** 2; });
  const len = a / b;
  if (!(len > 0)) return null;
  const bpm = 60 / len;
  if (bpm < MIN_BPM || bpm > MAX_BPM) return null;
  let offset = mt - mn * len;
  offset -= Math.floor(offset / len + 1e-6) * len; // the first beat at or after 0
  // A tempo within a hair of a whole number is that number.
  const whole = Math.round(bpm);
  return { bpm: Math.abs(whole - bpm) < 0.04 ? whole : Math.round(bpm * 1000) / 1000, offset: Math.max(0, Math.round(offset * 1000) / 1000) };
}
