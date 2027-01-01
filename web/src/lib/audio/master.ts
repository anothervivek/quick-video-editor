// The master's soft clip in the preview: the same tanh curve as the export's
// (server/audio.js), between the master fader and the speakers.

import type { Project } from '../project';
import { softClipOf } from './mix';

const REACH = 8; // the curve covers inputs up to 8 times the ceiling; beyond that tanh is 1
let curve: Float32Array<ArrayBuffer> | null = null;
const tanhCurve = () => {
  if (!curve) { curve = new Float32Array(16385); for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 8192 - 1) * REACH); }
  return curve;
};

/** Route `from` to `to`, through the soft clip when the edit has one. Answers a function to call when the edit changes. */
export function masterClip(ctx: AudioContext, from: AudioNode, to: AudioNode): (p: Project) => void {
  let nodes: { pre: GainNode; post: GainNode } | null = null;
  from.connect(to);
  return (p) => {
    const m = softClipOf(p);
    if (m && !nodes) {
      const pre = ctx.createGain(), shape = new WaveShaperNode(ctx, { curve: tanhCurve() }), post = ctx.createGain();
      from.disconnect(to);
      from.connect(pre).connect(shape).connect(post).connect(to);
      nodes = { pre, post };
    } else if (!m && nodes) {
      from.disconnect(nodes.pre);
      nodes.post.disconnect();
      from.connect(to);
      nodes = null;
    }
    if (m && nodes) { nodes.pre.gain.value = m.pre / REACH; nodes.post.gain.value = m.post; }
  };
}
