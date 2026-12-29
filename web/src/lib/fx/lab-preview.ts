// Draws a custom shader on its own: a tiny project (two pictures and the
// shader) goes through the real compositor, so what the Lab and the library
// cards show is what the edit and the export will show.

import type { MediaItem } from '../api';
import { ComposeState, composeFrame } from '../compose';
import { Canvas, EMPTY_PROJECT, Project, newClip, newTrack } from '../project';
import { Renderer } from '../renderer';
import { InputRef, ShaderDef } from '../shaders';
import { allSamples } from '../samples';
import { PH, PW } from '../library-preview';
import { shaderRef } from './ops';

/** Seconds one round of the preview lasts. */
export const LOOP = 5;
/** A transition round: a moment of each picture around it. */
const TR = 1.6, TR_LEAD = 0.5, TR_LOOP = TR + 2 * TR_LEAD;
export const loopOf = (def: ShaderDef) => (def.kind === 'transition' ? TR_LOOP : LOOP);
/** The moment a still shows best. */
export const stillOf = (def: ShaderDef) => (def.kind === 'transition' ? TR_LEAD + TR * 0.4 : 1.2);

const A = 'lab-a.png', B = 'lab-b.png';

export class ShaderPreview {
  readonly canvas = document.createElement('canvas');
  private r = new Renderer(this.canvas);
  private media: MediaItem[] = [];
  private canvasDef!: Canvas;
  private last: { def?: ShaderDef; values?: unknown; state?: ComposeState } = {};

  constructor(w: number, h: number, beat?: Canvas['beat']) { this.size(w, h, beat); }

  size(w: number, h: number, beat?: Canvas['beat'], fps = 30) {
    this.canvasDef = { ...EMPTY_PROJECT.canvas, w, h, fps, ...(beat ? { beat } : {}) };
    this.r.setOutput(w, h, w, h, '#000000');
    this.last = {};
  }

  pictures(a: CanvasImageSource & { width: number; height: number }, b: CanvasImageSource & { width: number; height: number }) {
    this.media = [[A, a], [B, b]].map(([name, img]) => {
      // On a canvas first: WebGL doesn't turn an ImageBitmap the right way up.
      const i = document.createElement('canvas'), src = img as HTMLCanvasElement;
      i.width = src.width; i.height = src.height;
      i.getContext('2d')!.drawImage(src, 0, 0);
      this.r.upload(name as string, i, i.width, i.height);
      return { name, kind: 'image', width: i.width, height: i.height, duration: 0 } as unknown as MediaItem;
    });
    this.last = {};
  }

  private state(def: ShaderDef, values?: Record<string, number>): ComposeState {
    if (this.last.def === def && this.last.values === values && this.last.state) return this.last.state;
    const media = newTrack('media', EMPTY_PROJECT), fx = newTrack('effect', EMPTY_PROJECT);
    // Pictures it wants from other clips: the second sample.
    const inputs: Record<string, InputRef> = Object.fromEntries((def.inputs ?? []).filter((i) => i.from === 'clip').map((i) => [i.key, { media: B }]));
    const ref = shaderRef(def, values, inputs), dur = 60;
    const pic = (name: string, start: number, extra = {}) => newClip('image', media.id, start, dur, { media: name, graded: false, fit: 'cover', ...extra } as never);
    const cut = TR_LEAD + TR / 2;
    const clips = def.kind === 'effect' ? [pic(A, 0), newClip('effect', fx.id, 0, LOOP, { effect: ref, graded: false })]
      : def.kind === 'generator' ? [newClip('shader', media.id, 0, LOOP, { effect: ref, graded: false })]
      : [{ ...pic(A, 0), out: cut }, pic(B, cut, { transition: { ...ref, dur: TR } })];
    const project: Project = { ...EMPTY_PROJECT, canvas: this.canvasDef, tracks: [fx, media], clips, shaders: { [def.id]: def } };
    const state = { project, media: this.media, getLut: () => null };
    this.last = { def, values, state };
    return state;
  }

  /** Draw it `t` seconds into its loop. */
  draw(def: ShaderDef, t: number, values?: Record<string, number>) {
    const st = this.state(def, values);
    this.r.draw(composeFrame(t % loopOf(def), st, this.r, { video: () => null, image: (name) => name }), true);
  }

  dispose() { this.r.dispose(); }
}

let cards: Promise<ShaderPreview> | null = null;
/** Draw a library card's picture. */
export function drawShaderCard(def: ShaderDef, t: number, out: HTMLCanvasElement) {
  cards ??= allSamples().then((list) => {
    const p = new ShaderPreview(PW, PH), img = new Map<string, HTMLImageElement>(list);
    p.pictures(img.get(def.kind === 'transition' ? 'sunset' : 'valley')!, img.get('lake')!);
    return p;
  });
  cards.then((p) => {
    p.draw(def, t);
    if (out.width !== PW || out.height !== PH) { out.width = PW; out.height = PH; }
    out.getContext('2d')?.drawImage(p.canvas, 0, 0, PW, PH);
  }).catch(() => { cards = null; });
}
