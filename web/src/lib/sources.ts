// Pictures of clip kinds that compose.ts doesn't draw itself (3D models). A
// module registers a function for its kind; it draws into a texture of the
// renderer (Renderer.renderTo makes one of any size) and returns the key.

import type { MediaItem } from './api';
import type { Clip, ClipKind, Project } from './project';
import type { InputRef } from './shaders';
import type { ComposeState, SourceProvider } from './compose';
import type { Renderer } from './renderer';

export interface SourceCtx {
  /** Timeline time. */
  t: number;
  state: ComposeState;
  project: Project;
  renderer: Renderer;
  provider: SourceProvider;
  /** Another clip or a file as a picture (canvas-size for clips): its texture key, or null while it isn't ready. `slot` names the use, e.g. 'env'. */
  resolveInput(ref: InputRef | undefined, slot: string): string | null;
}

/**
 * The clip's picture at `local` s after its start: a texture key (premultiplied
 * colors), or null while it isn't ready. `clip` has its keyframes applied.
 * While `ctx.state.dry` is set only the inputs are being collected: call
 * resolveInput for all of them, drawing can be skipped (return any key).
 */
export type SourceFn = (clip: Clip, original: Clip, local: number, ctx: SourceCtx) => string | null;

interface Source {
  draw: SourceFn;
  /** Load what these clips need (files) before frames are drawn one after the other: exports and stills wait for it. */
  prepare?: (clips: Clip[], media: MediaItem[]) => Promise<void>;
}

const sources = new Map<ClipKind, Source>();

export function registerSource(kind: ClipKind, draw: SourceFn, o: Omit<Source, 'draw'> = {}) {
  sources.set(kind, { draw, ...o });
}

export const sourceOf = (kind: ClipKind) => sources.get(kind)?.draw;

export async function prepareSources(clips: Clip[], media: MediaItem[]) {
  await Promise.all([...sources].map(([kind, s]) => {
    const mine = clips.filter((c) => c.kind === kind);
    return mine.length ? s.prepare?.(mine, media) : undefined;
  }));
}
