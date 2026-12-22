// Preset clip animations. Each preset maps progress to an offset that is
// layered on top of the clip's own transform:
//   'in'   p goes 0 -> 1 over the in-duration (1 = fully arrived)
//   'out'  p goes 1 -> 0 over the out-duration (1 = still fully there)
//   'loop' p cycles 0 -> 1 repeatedly
// dx/dy are fractions of the canvas, scale multiplies, rot adds degrees,
// opacity multiplies, blur is in canvas px at 1080p, reveal (0..1) reveals text
// characters, wipe (0..1) reveals the layer left to right.

export interface AnimOffset {
  dx: number; dy: number; scale: number; rot: number; opacity: number; blur: number; reveal: number; wipe: number | null;
  /** How text is revealed (default 'chars' = typewriter, the text is cut). See layout.ts drawText. */
  revealStyle?: 'chars' | 'words' | 'rise' | 'fade';
}
export const NO_OFFSET: AnimOffset = { dx: 0, dy: 0, scale: 1, rot: 0, opacity: 1, blur: 0, reveal: 1, wipe: null };

export type AnimKind = 'in' | 'out' | 'loop';
export interface AnimationDef {
  id: string;
  name: string;
  kinds: AnimKind[];
  textOnly?: boolean;
  at: (p: number, kind: AnimKind) => Partial<AnimOffset>;
}

const outCubic = (x: number) => 1 - Math.pow(1 - x, 3);
const outBack = (x: number) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const outElastic = (x: number) => x === 0 || x === 1 ? x : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
const TAU = Math.PI * 2;

export const ANIMATIONS: AnimationDef[] = [
  { id: 'fade', name: 'Fade', kinds: ['in', 'out'], at: (p) => ({ opacity: p }) },
  { id: 'zoom-in', name: 'Zoom in', kinds: ['in', 'out'], at: (p) => ({ scale: 0.5 + 0.5 * outCubic(p), opacity: Math.min(1, p * 2) }) },
  { id: 'zoom-out', name: 'Zoom out', kinds: ['in', 'out'], at: (p) => ({ scale: 1.6 - 0.6 * outCubic(p), opacity: Math.min(1, p * 2) }) },
  { id: 'pop', name: 'Pop', kinds: ['in', 'out'], at: (p) => ({ scale: Math.max(0.01, outBack(p)), opacity: Math.min(1, p * 3) }) },
  { id: 'bounce', name: 'Bounce', kinds: ['in'], at: (p) => ({ scale: Math.max(0.01, outElastic(p)) }) },
  { id: 'slide-left', name: 'Slide left', kinds: ['in', 'out'], at: (p) => ({ dx: 0.6 * (1 - outCubic(p)), opacity: Math.min(1, p * 2) }) },
  { id: 'slide-right', name: 'Slide right', kinds: ['in', 'out'], at: (p) => ({ dx: -0.6 * (1 - outCubic(p)), opacity: Math.min(1, p * 2) }) },
  { id: 'slide-up', name: 'Slide up', kinds: ['in', 'out'], at: (p) => ({ dy: 0.4 * (1 - outCubic(p)), opacity: Math.min(1, p * 2) }) },
  { id: 'slide-down', name: 'Slide down', kinds: ['in', 'out'], at: (p) => ({ dy: -0.4 * (1 - outCubic(p)), opacity: Math.min(1, p * 2) }) },
  { id: 'spin', name: 'Spin', kinds: ['in', 'out'], at: (p) => ({ rot: -180 * (1 - outCubic(p)), scale: 0.3 + 0.7 * outCubic(p), opacity: Math.min(1, p * 2) }) },
  { id: 'blur', name: 'Blur', kinds: ['in', 'out'], at: (p) => ({ blur: 40 * (1 - p), opacity: Math.min(1, p * 1.5) }) },
  { id: 'wipe', name: 'Wipe', kinds: ['in', 'out'], at: (p) => ({ wipe: outCubic(p) }) },
  { id: 'drop', name: 'Drop', kinds: ['in'], at: (p) => ({ dy: -0.5 * (1 - outElastic(p)), opacity: Math.min(1, p * 4) }) },
  { id: 'rise', name: 'Rise', kinds: ['in', 'out'], at: (p) => ({ dy: 0.08 * (1 - outCubic(p)), opacity: outCubic(p) }) },
  { id: 'typewriter', name: 'Typewriter', kinds: ['in', 'out'], textOnly: true, at: (p) => ({ reveal: p }) },
  { id: 'word-reveal', name: 'Word by word', kinds: ['in', 'out'], textOnly: true, at: (p) => ({ reveal: p, revealStyle: 'words' }) },
  { id: 'letters-rise', name: 'Letters rise', kinds: ['in', 'out'], textOnly: true, at: (p) => ({ reveal: p, revealStyle: 'rise' }) },
  { id: 'letters-fade', name: 'Letters fade', kinds: ['in', 'out'], textOnly: true, at: (p) => ({ reveal: p, revealStyle: 'fade' }) },
  // Loops
  { id: 'pulse', name: 'Pulse', kinds: ['loop'], at: (p) => ({ scale: 1 + 0.06 * Math.sin(p * TAU) }) },
  { id: 'float', name: 'Float', kinds: ['loop'], at: (p) => ({ dy: 0.015 * Math.sin(p * TAU) }) },
  { id: 'sway', name: 'Sway', kinds: ['loop'], at: (p) => ({ rot: 4 * Math.sin(p * TAU) }) },
  { id: 'shake', name: 'Shake', kinds: ['loop'], at: (p) => ({ dx: 0.006 * Math.sin(p * TAU * 7), dy: 0.006 * Math.cos(p * TAU * 5) }) },
  { id: 'flicker', name: 'Flicker', kinds: ['loop'], at: (p) => ({ opacity: 0.75 + 0.25 * Math.abs(Math.sin(p * TAU * 3)) }) },
  { id: 'heartbeat', name: 'Heartbeat', kinds: ['loop'], at: (p) => ({ scale: 1 + 0.08 * Math.max(0, Math.sin(p * TAU * 2)) ** 8 }) },
  { id: 'rotate', name: 'Rotate', kinds: ['loop'], at: (p) => ({ rot: p * 360 }) },
];

export const animationsFor = (kind: AnimKind, isText: boolean) =>
  ANIMATIONS.filter((a) => a.kinds.includes(kind) && (isText || !a.textOnly));
