// The edit: a canvas plus tracks of clips. Tracks are ordered top to bottom,
// and the first track is the top layer. Times are in seconds on the timeline;
// positions are normalized to the canvas (0..1, center of the layer).
// Everything here is pure so the timeline, preview and exporter agree.

import { DEFAULT_PARAMS, type GradeParams } from './grade';
import { readPieces } from './model/chunks';
import { normalizeShaders, type InputRef, type ShaderDef } from './shaders';

export type TrackType = 'media' | 'text' | 'audio' | 'effect';
export type ClipKind = 'video' | 'image' | 'text' | 'audio' | 'sticker' | 'effect' | 'compound' | 'shader' | 'model';

export interface TextStyle {
  content: string;
  font: string;
  size: number; // px on a 1080p canvas (scales with the canvas' short side)
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  color: string;
  stroke: number; // outline width, px on a 1080p canvas
  strokeColor: string;
  background: boolean;
  bgColor: string;
  bgOpacity: number; // 0..100
  shadow: boolean;
  spacing: number; // letter spacing, % of font size
  underline: boolean;
  lineHeight: number; // % of font size (122 = default)
  opacity: number; // text fill 0..100
  shadowColor: string;
  shadowBlur: number; // % of font size
  shadowDist: number; // % of font size
  shadowAngle: number; // degrees, 90 = straight down
  glow: number; // 0..100
  glowColor: string;
  bgRadius: number; // % of font size
  bgPad: number; // % of font size
  curve: number; // -100..100 arc
  /** Letters run from `color` to this one. Degrees: 90 = top to bottom, 0 = left to right. */
  gradient?: { color: string; angle: number };
  /** A second outline around the first. Width in px on a 1080p canvas. */
  outline2?: { width: number; color: string };
  /** Letters stand out of the picture like a block. Size in % of font size, degrees as for the shadow. */
  depth?: { size: number; color: string; angle: number };
  /** One box behind the whole text (default), or one behind every line. */
  bgMode?: 'block' | 'lines';
  /** A line around the background box. Width in px on a 1080p canvas. */
  bgLine?: { width: number; color: string };
  caps: 'none' | 'upper' | 'lower';
  preset?: string; // style preset id that produced this look
  /** Karaoke-style word highlight (captions). */
  highlight?: {
    color: string;
    words?: { t0: number; t1: number }[];
    /** How the spoken word stands out (default 'color'): see layout.ts drawText. */
    mode?: HighlightMode;
    /** Text color of the spoken word in 'box' mode (default: the text color). */
    textColor?: string;
  };
}

/**
 * t: s from clip start (timeline time). `ease` shapes the motion to the next keyframe;
 * 'custom' uses `bez` = [x1, y1, x2, y2], a CSS-style cubic bezier over the segment
 * (x = 0..1 of the time between the keys, y = 0..1 of the value change; y may overshoot).
 */
/** color: the spoken word changes color · box: a box behind it · pop: it grows · fill: words color in as they're said · dim: words not yet said are faded. */
export type HighlightMode = 'color' | 'box' | 'pop' | 'fill' | 'dim';

export interface Keyframe { t: number; v: number; ease: Ease; bez?: Bezier }
export type Ease = 'linear' | 'in' | 'out' | 'inout' | 'hold' | 'custom';
export type Bezier = [number, number, number, number];

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'colordodge' | 'colorburn'
  | 'hardlight' | 'softlight' | 'difference' | 'exclusion' | 'add' | 'subtract' | 'linearburn';

export type MaskShape = 'none' | 'linear' | 'mirror' | 'circle' | 'rect' | 'heart' | 'star';
export interface Mask { shape: MaskShape; cx: number; cy: number; w: number; h: number; rot: number; feather: number; round: number; invert: boolean }
export interface Chroma { on: boolean; color: string; strength: number; shadow: number }
export interface Crop { l: number; t: number; r: number; b: number } // fraction of the source cut from each side
/** `inputs`: extra pictures for a custom shader, by input key (docs/FX.md). */
/** `res`: a custom shader is drawn at this part of the picture's size and enlarged (0.5, 0.25): lighter. */
export interface EffectRef { id: string; params: Record<string, number>; inputs?: Record<string, InputRef>; res?: number }
export interface AnimRef { id: string; dur: number }
export interface ClipAnim { in?: AnimRef; out?: AnimRef; loop?: { id: string; speed: number } }
/** `align`: share of the window before the cut (0.5 = centred, 1 = ends on the cut). Params animate with keyframes at 'transition.params.<key>'. */
export interface Transition { id: string; dur: number; align?: number; params?: Record<string, number>; inputs?: Record<string, InputRef>; res?: number }
export interface SpeedPoint { x: number; y: number } // x: 0..1 of the clip, y: speed multiplier
export interface ClipAdjust {
  brightness: number; contrast: number; saturation: number; exposure: number; temperature: number; tint: number;
  highlights: number; shadows: number; vibrance: number; hue: number; sharpen: number; fade: number; vignette: number;
  lut: { id: string | null; intensity: number };
  // Color tools (round 3). Optional so older files and partial objects still type-check; normalizeProject fills them.
  whites?: number; blacks?: number;
  wheels?: GradeParams['wheels'];
  curves?: GradeParams['curves'];
  hsl?: GradeParams['hsl'];
}
/** One effect in a clip's audio rack (catalog in shared/audiofx.js). */
export interface SoftClip { on: boolean; drive: number; ceiling: number }
export interface AudioFx { id: string; on: boolean; params: Record<string, number> }
export type AudioRole = 'auto' | 'dialogue' | 'music' | 'sfx' | 'ambience';
export interface AudioDuck { on: boolean; amount: number; attack: number; release: number; /** What it dips under: speech (default), hits (each sfx clip as it starts), or both. */ under?: 'dialogue' | 'sfx' | 'both' } // dB, s, s
export interface ClipAudio {
  denoise: boolean; // classic noise reduction switch (round 1)
  normalize: boolean; // level to `lufs` (or `peak`), measured and applied as gain
  voice: string;
  gain: number; // dB, on top of volume
  pan: number; // -100 (left) .. 100 (right); keyframe path 'audio.pan'
  mute: boolean;
  role: AudioRole;
  fx: AudioFx[];
  normMode: 'loudness' | 'peak';
  lufs: number; // loudness target
  peak: number; // peak target, dBFS
  duck: AudioDuck; // music / ambience: quieter under dialogue
}
/** Smooth slow motion for clips slowed below 1x: generated in-between frames (server/smooth.js). */
export type SmoothMode = 'off' | 'blend' | 'flow';
/**
 * AI object cutout (lib/ai/cutout.ts): points clicked on the object, in source
 * coordinates (0..1 of the whole, uncropped and unflipped frame) at clip-local
 * time t. `track` (filled by the follow pass) moves the points with the object:
 * samples at local time t with one [x, y] per point (NaN = lost).
 */
export interface CutoutPoint { x: number; y: number; t: number; add: boolean }
export interface ObjectCutout { on: boolean; points: CutoutPoint[]; track?: { t: number; p: number[] }[]; trackKey?: string }

/** How a cutout (AI, clicks or a matte file) is used and finished. */
export interface MatteOpts {
  use?: 'effects'; // the whole picture stays; only effects get to know where the subject is
  best?: boolean; // the slower, cleaner model for people
  shrink?: number; // edge: -100 (wider) .. 100 (tighter)
  soften?: number; // edge: 0..100
  steady?: number; // over time: 0..100
  strokes?: MatteStroke[]; // fixed by hand
}
/** A brush stroke on a cutout: points x, y, x, y… (0..1 of the source picture) painted at source time t; `track` moves them along. */
export interface MatteStroke { id: string; add: boolean; r: number; t: number; p: number[]; track?: { t: number; p: number[] }[] }

/** The clip moves as if a hand held the camera. All 0..100 but speed: shakes per second. */
export interface CameraShake { strength: number; speed: number; rotation: number; fade?: number }

/** Copies of a clip that follow it, each `delay` s later, behind it. */
export interface EchoCopies {
  count: number; // 1..12
  delay: number; // s between two of them
  fade?: number; // 0..100: how much weaker the last one is (default 80)
  color?: string; // #rrggbb tint
  size?: number; // each copy, % of the one before (default 100)
  glow?: boolean; // they add light instead of covering what is below
}

export const DEFAULT_MASK: Mask = { shape: 'none', cx: 0.5, cy: 0.5, w: 0.5, h: 0.5, rot: 0, feather: 0, round: 0, invert: false };
export const DEFAULT_CHROMA: Chroma = { on: false, color: '#00ff00', strength: 40, shadow: 20 };
export const DEFAULT_CROP: Crop = { l: 0, t: 0, r: 0, b: 0 };
export const DEFAULT_ADJUST: ClipAdjust = {
  brightness: 0, contrast: 0, saturation: 0, exposure: 0, temperature: 0, tint: 0,
  highlights: 0, shadows: 0, vibrance: 0, hue: 0, sharpen: 0, fade: 0, vignette: 0,
  lut: { id: null, intensity: 100 },
  whites: 0, blacks: 0, wheels: DEFAULT_PARAMS.wheels, curves: DEFAULT_PARAMS.curves, hsl: DEFAULT_PARAMS.hsl,
};
export const DEFAULT_DUCK: AudioDuck = { on: false, amount: 12, attack: 0.4, release: 0.8 };
export const DEFAULT_CLIP_AUDIO: ClipAudio = {
  denoise: false, normalize: false, voice: 'none', gain: 0, pan: 0, mute: false, role: 'auto', fx: [],
  normMode: 'loudness', lufs: -16, peak: -1, duck: DEFAULT_DUCK,
};

export interface Marker { id: string; t: number; color: string; note: string }

/** Stabilization strength. Stronger levels are steadier but zoom in more. */
export type StabLevel = 'off' | 'minimal' | 'recommended' | 'max';

export const STAB_LEVELS: { value: Exclude<StabLevel, 'off'>; label: string; hint: string }[] = [
  { value: 'minimal', label: 'Minimal crop', hint: 'Light smoothing, keeps most of the frame' },
  { value: 'recommended', label: 'Recommended', hint: 'Balanced smoothing and crop' },
  { value: 'max', label: 'Most stable', hint: 'Strongest smoothing, crops the most' },
];

export interface Clip {
  id: string;
  track: string;
  kind: ClipKind;
  media?: string; // file name in media/
  start: number; // position on the timeline
  in: number; // source in point (0 for text/images)
  out: number; // source out point; duration = out - in
  x: number; // layer center, 0..1 of the canvas
  y: number;
  scale: number; // %
  rotation: number; // degrees clockwise
  opacity: number; // 0..100
  fit: 'contain' | 'cover';
  flipH: boolean;
  flipV: boolean;
  graded: boolean; // apply the look to this layer
  volume: number; // %
  fadeIn: number; // s, picture and sound
  fadeOut: number;
  stabilize: StabLevel; // videos only
  text?: TextStyle;

  // Time
  speed: number; // constant speed; timeline duration = (out - in) / speed
  curve: SpeedPoint[] | null; // speed curve, overrides speed when set
  reverse: boolean;
  preservePitch: boolean;
  freeze: boolean; // still of the source frame at `in`
  smooth?: SmoothMode; // in-between frames when slowed down

  // Motion
  kf: Record<string, Keyframe[]>; // keyframes by property path
  anim: ClipAnim;
  transition: Transition | null; // into this clip from the previous adjacent clip on its track

  // Look
  blend: BlendMode;
  crop: Crop;
  mask: Mask;
  chroma: Chroma;
  removeBg: boolean;
  cutout?: ObjectCutout;
  matte?: MatteOpts;
  adjust: ClipAdjust;
  effects: EffectRef[];

  audio: ClipAudio;
  sticker?: string; // sticker id (kind 'sticker')
  effect?: EffectRef; // kind 'effect': applies to everything below; kind 'shader': the generator that draws the clip
  model?: ModelLook; // kind 'model': how the 3D file in `media` is shown (docs/FX.md)
  /** Motion blur of the clip's own movement (keyframes): shutter, share of a frame, 0 = off. */
  shutter?: number;
  /** Echo copies (ghosts). */
  echo?: EchoCopies;
  /** The picture goes on mirrored past its edges, over the whole canvas. */
  mirrorEdges?: boolean;
  shake?: CameraShake;
  /** One of those copies: made while drawing (lib/timing.ts), never saved. */
  ghost?: { opacity: number; size: number; color?: string };
  /** A ready-made matte: a gray video or image with the same timing as `media` (white = keep). */
  matteMedia?: string;
  linkedTo?: string; // follows this main-track clip when it moves

  // Editing (lib/groups.ts, lib/compound.ts, lib/track-tools.ts)
  group?: string; // clips sharing a group id move, trim and delete together
  disabled?: boolean; // skipped in the preview and the export
  color?: string; // color label id (track-tools.ts CLIP_COLORS)
  nest?: string; // kind 'compound': id of its sequence in project.compounds; in/out are times inside it

  /** Part of a multicam clip (lib/multicam): which group, and which of its sources this piece shows / plays. */
  mc?: { group: string; source: number };

  /**
   * A piece of a longer clip (docs/FX.md): seconds of it before this clip starts and after it ends, and the id its
   * noise is made from. What runs by itself (shaders, effects, loop animations) goes on over a cut instead of starting again.
   */
  clock?: { at: number; after: number; id: string };
}

/** A source of a multicam clip: its media and where its time 0 sits on the group's time (group time = source time + zero). */
export interface MulticamSource { media: string; zero: number; label: string; kind: 'video' | 'audio' }
/** A multicam clip: synced sources; video pieces show one angle each, audio pieces play `audio`. */
export interface MulticamGroup { id: string; name: string; sources: MulticamSource[]; audio: number }
/** Manual speaker tags of the transcript (lib/transcript): source-time ranges of a media file. */
export interface SpeakerTag { media: string; t0: number; t1: number; speaker: number }
export interface TranscriptMeta { speakers: SpeakerTag[]; names: string[] }

/** A 3D clip. Angles in degrees; every number can be keyframed ('model.yaw', 'model.break', ...). */
export interface ModelLook {
  yaw: number; pitch: number; roll: number; // + turns right, tips forward, rolls clockwise
  dist: number; // camera distance in model radii
  fov: number; // degrees across the shorter side of the canvas
  material: 'original' | 'chrome' | 'xray' | 'clay' | 'wire';
  break: number; // 0 whole .. 1 flown apart
  spin: number; // extra turns of the pieces while they fly
  seed: number;
  light: number; // 0..1000 %, 100 = normal
  env?: InputRef; // what a chrome model reflects
  // The rest is optional (MODEL_MORE has the values used without them). Places are in model
  // radii from the model's middle: x right, y up, z to the viewer. Colors are #rrggbb.
  shiftX?: number; // -1..1 of the canvas: moves the model in its frame, not cut at the frame's old edge
  shiftY?: number; // + down
  studio?: 'soft' | 'dark'; // dark: hard contrast, black where no light is, lit as if from far away
  envTurn?: number; // degrees the reflections are turned
  clayColor?: string; // empty: the studio's own
  key?: number; // a colored light for clay and original, 0 = off
  keyColor?: string;
  keyAt?: Place3; // where it shines from
  part?: ModelPart; // what bends
  bend?: number; // degrees the part is turned
  bendAt?: Place3; // its hinge
  bendAxis?: Place3; // the line it turns around
  cracks?: number; // 0..1, glowing borders between the pieces
  crackWidth?: number; // 1 = normal
  crackColor?: string;
  inner?: number; // light inside, 1 = normal
  innerColor?: string;
  innerAt?: Place3;
  pieces?: ModelPieces; // how it breaks, instead of by seed
}
export interface Place3 { x: number; y: number; z: number }
/** Triangles whose middle is in one of the boxes, or that belong to a named object of the file. */
export interface ModelPart { names?: string[]; boxes?: PartBox[] }
/** A side left out is open. `tilt` raises y1 by that much per z from z0 (0 without one). */
export interface PartBox { x0?: number; x1?: number; y0?: number; y1?: number; z0?: number; z1?: number; tilt?: number }
/** Places in the coordinates of the .glb file. A triangle goes with the seed nearest to its middle. */
export interface ModelPieces {
  seeds: number[][];
  /** Per seed, and per side of the bent part: middle, random numbers 0..1 (turn axis and speed; way and speed; when it cracks), way it flies. */
  pieces?: { seed: number; part?: boolean; center?: number[]; rand?: number[]; dir?: number[] }[];
}
export const DEFAULT_MODEL: ModelLook = { yaw: 0, pitch: 0, roll: 0, dist: 3.6, fov: 35, material: 'original', break: 0, spin: 1, seed: 1, light: 100 };
/** What the optional fields are when a clip doesn't have them. */
export const MODEL_MORE = {
  shiftX: 0, shiftY: 0, studio: 'soft' as 'soft' | 'dark', envTurn: 0, clayColor: '', key: 0, keyColor: '#ff5914', keyAt: { x: 1, y: 0.1, z: -0.35 },
  bend: 0, bendAt: { x: 0, y: 0, z: 0 }, bendAxis: { x: 1, y: 0, z: 0 },
  cracks: 0, crackWidth: 1, crackColor: '#ffcc7a', inner: 0, innerColor: '#ffdb9e', innerAt: { x: 0, y: 0, z: 0 },
};

/** The nested timeline of a compound clip. */
export interface Sequence { id: string; name: string; tracks: Track[]; clips: Clip[] }

export interface Track {
  id: string;
  type: TrackType;
  name: string;
  hidden: boolean;
  muted: boolean;
  volume?: number; // dB fader (0 = unchanged)
  pan?: number; // -100..100
  solo?: boolean;
  locked?: boolean; // clips can't be selected or edited
  height?: number; // px, custom row height
}

export interface Canvas {
  w: number;
  h: number;
  fps: number;
  background: string;
  auto: boolean; // follow the first clip until the user picks a size
  /** 'transparent': nothing (alpha 0) where no layer covers the canvas; kept by alpha exports (ProRes 4444, WebM, PNG). */
  bgMode: 'color' | 'blur' | 'image' | 'transparent';
  bgBlur: number; // 0..100
  bgImage: string | null; // media name
  /** Composite in 16-bit float: light brighter than white survives until the end, so glows and flashes roll off instead of clipping. */
  hdr?: boolean;
  /** Song tempo for the beat ruler, beat snapping and beat times in the tools: beat n is at offset + n * 60 / bpm. */
  beat?: { bpm: number; offset: number };
}

export interface Project {
  name?: string; // shown in the top bar, used for saved project files
  /**
   * Files imported into this project (names in media/); what the Media panel shows,
   * with the ones its clips use. Undo steps of a project share this one array and
   * lib/editor.ts changes it in place, so undoing an edit never loses an import.
   */
  media?: string[];
  canvas: Canvas;
  tracks: Track[];
  clips: Clip[];
  markers: Marker[];
  /** Master fader, dB. */
  masterVolume?: number;
  /** Soft clip after the master fader (dB): rounds off peaks at `ceiling`; `drive` pushes the mix into it. */
  softClip?: SoftClip;
  /**
   * Clips whose media file is missing (moved, renamed or deleted). They are kept
   * out of `clips` so nothing tries to play them, and saved with the project so
   * "Relink media" (lib/versions/relink.ts) can bring them back.
   */
  offline?: Clip[];
  /** Nested timelines of compound clips, by id. */
  compounds?: Record<string, Sequence>;
  /** Set on the view of a compound clip opened in the timeline (lib/compound.ts): the id of its sequence. Never saved. */
  nestOf?: string;
  /** Custom shaders of this project, by id ('sh:...'), so the file opens the same anywhere (docs/FX.md). */
  shaders?: Record<string, ShaderDef>;
  /** Multicam clips (lib/multicam). */
  multicams?: MulticamGroup[];
  /** Transcript speaker tags and names (lib/transcript). */
  transcript?: TranscriptMeta;
  /** Review notes pinned to a time (lib/review/comments.ts). */
  comments?: ReviewComment[];
  /** The brief or script for this edit (lib/review/script.ts); assistants read it over MCP. */
  brief?: string;
  /** 2: speed curves are measured exactly (see avgSpeed). Files without it get their curves rescaled so the clips keep their length. */
  timing?: number;
}

/** A review note at a timeline time; an assistant (or you) addresses it and can reply. */
export interface ReviewComment {
  id: string;
  t: number;
  text: string;
  author: string;
  at: number;
  status: 'open' | 'addressed';
  reply?: string;
  replyBy?: string;
}

export const DEFAULT_CANVAS: Canvas = { w: 1920, h: 1080, fps: 30, background: '#000000', auto: true, bgMode: 'color', bgBlur: 50, bgImage: null };
const TIMING = 2;
export const EMPTY_PROJECT: Project = { canvas: DEFAULT_CANVAS, tracks: [], clips: [], markers: [], timing: TIMING };

export const DEFAULT_TEXT: TextStyle = {
  content: 'Your text',
  font: '-apple-system, "SF Pro Display", "Helvetica Neue", sans-serif',
  size: 72,
  bold: true,
  italic: false,
  align: 'center',
  color: '#ffffff',
  stroke: 0,
  strokeColor: '#000000',
  background: false,
  bgColor: '#000000',
  bgOpacity: 60,
  shadow: true,
  spacing: 0,
  underline: false,
  lineHeight: 122,
  opacity: 100,
  shadowColor: '#000000',
  shadowBlur: 12,
  shadowDist: 4,
  shadowAngle: 90,
  glow: 0,
  glowColor: '#20d0da',
  bgRadius: 22,
  bgPad: 38,
  curve: 0,
  caps: 'none',
};

export const ASPECT_PRESETS = [
  { value: '16:9', label: '16:9', hint: 'YouTube' },
  { value: '9:16', label: '9:16', hint: 'Reels · TikTok' },
  { value: '1:1', label: '1:1', hint: 'Square' },
  { value: '4:5', label: '4:5', hint: 'Feed' },
  { value: '4:3', label: '4:3', hint: 'Classic' },
  { value: '21:9', label: '21:9', hint: 'Cinema' },
];

let counter = 0;
export const uid = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// ---------------------------------------------------------------- frames
// Edits land on whole frames of the canvas rate. A position on frame n is always the
// same number, n / fps, so it equals the time the player and the export draw that frame at.

/** The nearest whole frame to t. */
export const toFrame = (t: number, fps: number) => Math.round(t * fps) / fps;
/** The start of the frame showing at t. */
export const frameFloor = (t: number, fps: number) => Math.floor(t * fps + 1e-3) / fps;
/** The first frame that starts at t or later. */
export const frameCeil = (t: number, fps: number) => Math.ceil(t * fps - 1e-3) / fps;
export const fpsOf = (p: Pick<Project, 'canvas'>) => p.canvas.fps || 30;

/**
 * Does the picture follow time keyframes (docs/FX.md)? kf.time holds source seconds; the clip then has
 * in = 0 and out = its length on the timeline, no speed, curve, reverse or freeze, and no sound of its own.
 */
export const remapped = (c: Partial<Pick<Clip, 'kind' | 'kf'>>) => c.kind === 'video' && !!c.kf?.time?.length;
/** Does the clip play its source from in to out at its speed? (Not a still, not time keyframes.) */
export const atSpeed = (c: Clip) => (c.kind === 'video' || c.kind === 'audio') && !c.freeze && !remapped(c);

/** A clip whose own sound is never heard: a still, or time keyframes. */
export const soundless = (c: Clip) => c.freeze || remapped(c);

/** A clip with time keyframes in the one form everything expects: see remapped(). */
export function tidyRemap(c: Clip): Clip {
  if (!remapped(c) || (c.in === 0 && c.speed === 1 && !c.curve && !c.reverse && !c.freeze)) return c;
  return { ...c, in: 0, out: c.out - c.in, speed: 1, curve: null, reverse: false, freeze: false };
}

// ---------------------------------------------------------------- the clock of what runs by itself

/** Time that shaders, effects and loops count, `local` s after the clip's start: how long they have been running and how far through (0..1, unclamped) they are. */
export function clockAt(c: Clip, local: number): { time: number; progress: number; span: number } {
  const at = c.clock?.at ?? 0, span = at + clipDur(c) + (c.clock?.after ?? 0);
  return { time: local + at, progress: span > 0 ? (local + at) / span : 0, span };
}

/** Does something in the clip run by its clock? (the clips inside a compound clip have their own) */
const usesClock = (c: Clip) => c.kind === 'shader' || c.kind === 'effect' || !!c.effects?.length || !!c.anim?.loop || !!c.shake;

export function withClock(c: Clip, at: number, after: number, id = c.clock?.id ?? c.id): Clip {
  const run = usesClock(c) && c.kind !== 'audio', a = run && at > 1e-6 ? at : 0, b = run && after > 1e-6 ? after : 0;
  if (a || b || (id !== c.id && (run || c.kind === 'compound' || c.kind === 'model'))) return { ...c, clock: { at: a, after: b, id } };
  if (!c.clock) return c;
  const { clock: _c, ...rest } = c;
  return rest;
}

/** The clip after an edge moved: `head` / `tail` s were cut off (below 0: put back). Past its beginning it starts anew. */
export function trimClock(c: Clip, head: number, tail: number): Clip {
  const { at = 0, after = 0 } = c.clock ?? {};
  // The end of a whole clip is where its looks end; only a piece of a longer one keeps the length it came from.
  return withClock(c, Math.max(0, at + head), after ? Math.max(0, after + tail) : 0);
}

/** The clip played `k` times as long. */
export const scaleClock = (c: Clip, k: number): Clip => (c.clock ? { ...c, clock: { ...c.clock, at: c.clock.at * k, after: c.clock.after * k } } : c);

/** Does b go on where a ended, as pieces of one clip? */
export const clockGoesOn = (a: Clip, b: Clip): boolean => (a.clock?.id ?? a.id) === (b.clock?.id ?? b.id)
  && Math.abs(a.kind === 'compound' ? a.out - b.in : (a.clock?.at ?? 0) + clipDur(a) - (b.clock?.at ?? 0)) < 1 / 120;

/**
 * Average speed over the clip (the constant speed, or the curve's). Speed runs in a straight line
 * between curve points, and timeline time is the integral of 1 / speed: ln(b / a) / (b - a) for each
 * stretch. Exact, so the two halves of a split curve are as long as the whole.
 */
export function avgSpeed(c: Pick<Clip, 'speed' | 'curve' | 'freeze'> & Partial<Pick<Clip, 'kind' | 'kf'>>): number {
  if (c.freeze || remapped(c)) return 1;
  const pts = c.curve;
  if (!pts || pts.length < 2) return Math.max(0.01, c.speed || 1);
  let inv = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = Math.max(0.01, pts[i - 1].y), b = Math.max(0.01, pts[i].y);
    inv += (pts[i].x - pts[i - 1].x) * (Math.abs(b - a) < 1e-6 * a ? 1 / a : Math.log(b / a) / (b - a));
  }
  return 1 / Math.max(1e-3, inv);
}

/**
 * Before `timing` 2, avgSpeed measured only the curve's points. A curve from such a file,
 * scaled so that measured exactly its clip is as long as it was.
 */
function keepCurveLength(pts: SpeedPoint[]): SpeedPoint[] {
  let inv = 0;
  for (let i = 1; i < pts.length; i++) inv += (pts[i].x - pts[i - 1].x) * (1 / Math.max(0.01, pts[i - 1].y) + 1 / Math.max(0.01, pts[i].y)) / 2;
  const k = 1 / Math.max(1e-3, inv) / avgSpeed({ speed: 1, curve: pts, freeze: false });
  return Math.abs(k - 1) < 1e-9 ? pts : pts.map((q) => ({ ...q, y: q.y * k }));
}

/** Timeline duration of a clip. For video/audio this is the source span divided by its speed. */
export const clipDur = (c: Clip) => atSpeed(c) ? (c.out - c.in) / avgSpeed(c) : c.out - c.in;
export const clipEnd = (c: Clip) => c.start + clipDur(c);
/** Source span that gives a timeline duration `dur` at the clip's speed. */
export const srcSpan = (c: Clip, dur: number) => atSpeed(c) ? dur * avgSpeed(c) : dur;
export const isVisual = (c: Clip) => c.kind !== 'audio';
export const hasSource = (c: Clip) => (c.kind === 'video' || c.kind === 'audio') && !!c.media;

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function trackFor(kind: ClipKind): TrackType {
  return kind === 'text' ? 'text' : kind === 'audio' ? 'audio' : kind === 'effect' ? 'effect' : 'media';
}

export function trackAccepts(t: Track, kind: ClipKind) {
  return t.type === trackFor(kind);
}

const sortedTracks = new WeakMap<Clip[], Map<string, Clip[]>>();
const NONE: Clip[] = [];

/** A track's clips in time order. Kept per clip list, so asking about every clip or frame stays cheap: don't change the result. */
export function clipsOn(p: Pick<Project, 'clips'>, trackId: string): readonly Clip[] {
  let map = sortedTracks.get(p.clips);
  if (!map) {
    map = new Map();
    for (const c of p.clips) { const l = map.get(c.track); if (l) l.push(c); else map.set(c.track, [c]); }
    for (const l of map.values()) l.sort((a, b) => a.start - b.start);
    sortedTracks.set(p.clips, map);
  }
  return map.get(trackId) ?? NONE;
}

/** Index of the first clip in a time-ordered list starting at t or later. */
function firstFrom(list: readonly Clip[], t: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].start < t) lo = mid + 1; else hi = mid; }
  return lo;
}

const EPS = 1e-4;

/** Does [start, end) collide with another clip on the track? */
export function collides(p: Project, trackId: string, start: number, end: number, ignore: Set<string>) {
  return p.clips.some((c) => c.track === trackId && !ignore.has(c.id) && start < clipEnd(c) - EPS && end > c.start + EPS);
}

/** Nearest start time to `want` where a clip of `dur` fits on the track, or null. */
export function freeStart(p: Project, trackId: string, want: number, dur: number, ignore: Set<string>): number | null {
  const others = clipsOn(p, trackId).filter((c) => !ignore.has(c.id));
  const candidates = [Math.max(0, want), ...others.flatMap((c) => [clipEnd(c), c.start - dur])].filter((t) => t >= -EPS);
  let best: number | null = null;
  for (const t0 of candidates) {
    const t = Math.max(0, t0);
    if (collides(p, trackId, t, t + dur, ignore)) continue;
    if (best === null || Math.abs(t - want) < Math.abs(best - want)) best = t;
  }
  return best;
}

/** How much of a transition's window lies before the cut and after it (half and half unless it is aligned otherwise). */
export function transitionSpan(tr: Pick<Transition, 'dur' | 'align'> | null | undefined): { before: number; after: number } {
  if (!tr) return { before: 0, after: 0 };
  const a = tr.align === undefined ? 0.5 : Math.min(1, Math.max(0, tr.align));
  return { before: tr.dur * a, after: tr.dur * (1 - a) };
}

/** How much earlier a clip shows because of its incoming transition, and how much longer because of the next clip's. */
export function transitionPads(p: Project, c: Clip): { before: number; after: number } {
  const before = c.transition && prevAdjacent(p, c) ? transitionSpan(c.transition).before : 0;
  return { before, after: transitionSpan(nextAdjacent(p, c)?.transition).after };
}

const ADJ = 1 / 120;
export function prevAdjacent(p: Project, c: Clip): Clip | undefined {
  const list = clipsOn(p, c.track);
  for (let i = firstFrom(list, c.start + ADJ) - 1; i >= 0; i--) {
    const o = list[i];
    if (o.id === c.id) continue;
    const d = clipEnd(o) - c.start;
    if (Math.abs(d) < ADJ) return o;
    if (d < 0) return undefined; // everything before ends even earlier
  }
  return undefined;
}
export function nextAdjacent(p: Project, c: Clip): Clip | undefined {
  const list = clipsOn(p, c.track), end = clipEnd(c);
  for (let i = firstFrom(list, end - ADJ); i < list.length && list[i].start < end + ADJ; i++) if (list[i].id !== c.id && Math.abs(list[i].start - end) < ADJ) return list[i];
  return undefined;
}

/** Visual clips showing at time t (transitions included), bottom layer first. */
export function visibleAt(p: Project, t: number): Clip[] {
  const out: Clip[] = [];
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i];
    if (track.type === 'audio' || track.hidden) continue;
    const list = clipsOn(p, track.id);
    for (let k = 0; k < list.length; k++) {
      const c = list[k], next = list[k + 1];
      const before = c.transition && k && Math.abs(clipEnd(list[k - 1]) - c.start) < ADJ ? transitionSpan(c.transition).before : 0;
      if (t < c.start - before) continue; // not the end: mid-drag, a later clip's long transition can start before a short one
      let end = clipEnd(c);
      if (next && Math.abs(next.start - end) < ADJ) {
        // Touching clips can overlap by a rounding error: at the cut only the new one shows.
        end = next.transition ? end + transitionSpan(next.transition).after : Math.min(end, next.start);
      }
      if (t < end) out.push(c);
    }
  }
  return out;
}

/** Fade multiplier (0..1) for a clip at timeline time t. */
export function fadeAt(c: Clip, t: number): number {
  const local = t - c.start;
  const dur = clipDur(c);
  let f = 1;
  if (c.fadeIn > 0) f *= Math.min(1, Math.max(0, local / c.fadeIn));
  if (c.fadeOut > 0) f *= Math.min(1, Math.max(0, (dur - local) / c.fadeOut));
  return f;
}

export interface Box { cx: number; cy: number; w: number; h: number; rot: number } // canvas px

/**
 * Where a layer lands on the canvas. Media is fitted (contain/cover) first,
 * then scaled; text arrives at its natural size in canvas px (fit = none).
 */
export function layerBox(c: Clip, canvas: Canvas, srcW: number, srcH: number): Box {
  let base = 1;
  if (c.kind === 'video' || c.kind === 'image') {
    const sx = canvas.w / Math.max(1, srcW), sy = canvas.h / Math.max(1, srcH);
    base = c.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  }
  const k = base * (c.scale / 100);
  return { cx: c.x * canvas.w, cy: c.y * canvas.h, w: srcW * k, h: srcH * k, rot: c.rotation };
}

/** Is canvas point (px, py) inside a rotated box? */
export function hitBox(b: Box, px: number, py: number) {
  const a = (-b.rot * Math.PI) / 180;
  const dx = px - b.cx, dy = py - b.cy;
  const x = dx * Math.cos(a) - dy * Math.sin(a);
  const y = dx * Math.sin(a) + dy * Math.cos(a);
  return Math.abs(x) <= b.w / 2 && Math.abs(y) <= b.h / 2;
}

export function canvasFor(aspect: string, short: number): { w: number; h: number } {
  const [a, b] = aspect.split(':').map(Number);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return a >= b ? { w: even((short * a) / b), h: even(short) } : { w: even(short), h: even((short * b) / a) };
}

export function aspectOf(c: Canvas): string | null {
  const r = c.w / c.h;
  return ASPECT_PRESETS.find((p) => { const [a, b] = p.value.split(':').map(Number); return Math.abs(a / b - r) < 0.01; })?.value ?? null;
}

export function newTrack(type: TrackType, p: Project): Track {
  const base = type === 'media' ? 'Video' : type === 'text' ? 'Text' : type === 'effect' ? 'Effects' : 'Audio';
  const n = p.tracks.filter((t) => t.type === type).length + 1;
  return { id: uid('t'), type, name: `${base} ${n}`, hidden: false, muted: false };
}

/** Insert a new track where that kind of track belongs: text on top, audio at the bottom, video above other video. */
export function insertTrack(p: Project, track: Track): Project {
  const tracks = [...p.tracks];
  if (track.type === 'text' || track.type === 'effect') tracks.unshift(track);
  else if (track.type === 'audio') tracks.push(track);
  else {
    const firstMedia = tracks.findIndex((t) => t.type === 'media');
    const firstAudio = tracks.findIndex((t) => t.type === 'audio');
    const at = firstMedia >= 0 ? firstMedia : firstAudio >= 0 ? firstAudio : tracks.length;
    tracks.splice(at, 0, track);
  }
  return { ...p, tracks };
}

export function newClip(kind: ClipKind, track: string, start: number, dur: number, extra: Partial<Clip> = {}): Clip {
  return {
    id: uid('c'), track, kind, start, in: 0, out: dur,
    x: 0.5, y: 0.5, scale: 100, rotation: 0, opacity: 100, fit: 'contain', flipH: false, flipV: false,
    graded: kind === 'video' || kind === 'image', volume: 100, fadeIn: 0, fadeOut: 0, stabilize: 'off',
    speed: 1, curve: null, reverse: false, preservePitch: true, freeze: false,
    kf: {}, anim: {}, transition: null,
    blend: 'normal', crop: DEFAULT_CROP, mask: DEFAULT_MASK, chroma: DEFAULT_CHROMA, removeBg: false,
    adjust: DEFAULT_ADJUST, effects: [], audio: DEFAULT_CLIP_AUDIO,
    ...extra,
  };
}

/** Effect id of a filter layer: its look or LUT is in the clip's `adjust` (lib/filters.ts). */
export const FILTER = 'filter';
export const isFilter = (c: Clip) => c.kind === 'effect' && c.effect?.id === FILTER;

/** A readable label from a LUT file name: no extension, separators as spaces, no decoration characters. */
export function lutLabel(name: string) {
  const t = name.replace(/\.(cube|3dl|png|jpe?g)$/i, '').replace(/[_]+/g, ' ').replace(/[✿★☆♥❤]/g, '').replace(/\s+/g, ' ').trim();
  return t || name;
}

export function filterName(c: Pick<Clip, 'adjust'>): string {
  const look = (c.adjust as ClipAdjust & { look?: { name: string } }).look;
  return look?.name ?? (c.adjust.lut.id ? lutLabel(c.adjust.lut.id.split('/').pop()!) : 'Filter');
}

/** Every media file the edit uses: clips (compounds and offline ones too), multicam sources, the background picture. */
export function usedMedia(p: Partial<Project>): Set<string> {
  const clips = [...(p.clips ?? []), ...Object.values(p.compounds ?? {}).flatMap((q) => q?.clips ?? []), ...(p.offline ?? [])];
  const inputs = (r?: { inputs?: Record<string, InputRef> } | null) => Object.values(r?.inputs ?? {}).map((i) => i?.media);
  const names = [...clips.flatMap((c) => [c.media, c.matteMedia, c.model?.env?.media, ...inputs(c.effect), ...inputs(c.transition), ...(c.effects ?? []).flatMap(inputs)]), ...(p.multicams ?? []).flatMap((g) => g.sources.map((s) => s.media)), p.canvas?.bgImage];
  return new Set(names.filter((n): n is string => !!n));
}

/** Longest transition allowed between a clip and the one before it (0: nothing touches its start). */
export function maxTransitionDur(p: Project, c: Clip): number {
  const prev = prevAdjacent(p, c);
  if (!prev) return 0;
  const span = transitionSpan({ dur: 1, align: c.transition?.align });
  if (span.before === 0.5) return Math.min(clipDur(prev), clipDur(c));
  // Off centre: each side may use what the transition at the clip's other end leaves.
  const left = clipDur(prev) - transitionSpan(prev.transition).after;
  const right = clipDur(c) - transitionSpan(nextAdjacent(p, c)?.transition).before;
  return Math.max(0, Math.min(span.before > 0 ? left / span.before : Infinity, span.after > 0 ? right / span.after : Infinity));
}

/** Fades can't be longer than their clip (after an edit made it shorter). */
export function fitFades(c: Clip): Clip {
  if (!c.fadeIn && !c.fadeOut) return c;
  const dur = clipDur(c);
  return c.fadeIn > dur + EPS || c.fadeOut > dur + EPS ? { ...c, fadeIn: Math.min(c.fadeIn, dur), fadeOut: Math.min(c.fadeOut, dur) } : c;
}

/**
 * What must hold after every edit: transitions sit on a cut and fit the clips on both sides,
 * fades fit their clip, links point at clips that exist, and starts that drifted off their frame by a rounding error
 * go back on it. Returns the same project when there is nothing to fix.
 */
export function tidyProject(p: Project): Project {
  const fps = fpsOf(p);
  let ids: Set<string> | null = null;
  let changed = false;
  const clips = p.clips.map((c) => {
    let n = tidyRemap(fitFades(c));
    const onFrame = toFrame(c.start, fps);
    if (onFrame !== c.start && Math.abs(onFrame - c.start) < 1e-6) n = { ...n, start: onFrame };
    if (c.transition) {
      const max = maxTransitionDur(p, c);
      if (max <= 0) n = { ...n, transition: null };
      else if (c.transition.dur > max + EPS) n = { ...n, transition: { ...c.transition, dur: max } };
    }
    if (c.linkedTo) {
      ids ??= new Set([...p.clips, ...(p.offline ?? [])].map((x) => x.id));
      if (!ids.has(c.linkedTo)) n = { ...n, linkedTo: undefined };
    }
    if (n !== c) changed = true;
    return n;
  });
  return changed ? { ...p, clips } : p;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** A number from a file, or `def` when it is missing or broken. */
const num = (v: unknown, def: number, lo = -Infinity, hi = Infinity) => (finite(v) ? Math.min(hi, Math.max(lo, v)) : def);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v.filter((x) => isObj(x)) : []);

/** Fill in anything missing from a saved project and repair what is broken, so one bad value can't stop it from opening. */
export function normalizeProject(raw: Partial<Project> | undefined): Project {
  raw = isObj(raw) ? raw : {};
  const canvas: Canvas = { ...DEFAULT_CANVAS, ...raw.canvas };
  canvas.w = num(canvas.w, DEFAULT_CANVAS.w, 2, 16384);
  canvas.h = num(canvas.h, DEFAULT_CANVAS.h, 2, 16384);
  canvas.fps = finite(canvas.fps) && canvas.fps >= 1 ? Math.min(240, canvas.fps) : DEFAULT_CANVAS.fps;
  const oldCurves = raw.timing !== TIMING;
  const { tracks, clips } = normalizeTracks(raw.tracks, raw.clips, canvas.fps, oldCurves);
  const compounds: Record<string, Sequence> = {};
  for (const [id, seq] of Object.entries(raw.compounds ?? {})) {
    if (!seq || typeof seq !== 'object') continue;
    const inner = normalizeTracks(seq.tracks, seq.clips, canvas.fps, oldCurves);
    compounds[id] = { id, name: String(seq.name || 'Compound clip'), tracks: inner.tracks, clips: tidyProject({ canvas, ...inner, markers: [] }).clips };
  }
  const offline = list(raw.offline).map((c) => (oldCurves && Array.isArray(c.curve) && c.curve.length >= 2 ? { ...c, curve: keepCurveLength(c.curve) } : c));
  const shaders = normalizeShaders(raw.shaders);
  const multicams = list(raw.multicams).filter((g) => Array.isArray(g.sources));
  const markers = list(raw.markers).filter((m) => finite(m.t)).map((m) => ({ ...m, id: m.id || uid('m'), t: Math.max(0, m.t), color: m.color || '#20d0da', note: String(m.note ?? '') }));
  return tidyProject({
    ...(raw.name ? { name: String(raw.name) } : {}), media: [...new Set([...(Array.isArray(raw.media) ? raw.media.map(String) : []), ...usedMedia({ ...raw, clips, compounds, offline, multicams, canvas })])],
    canvas, tracks, clips, markers, masterVolume: num(raw.masterVolume, 0), timing: TIMING,
    ...(isObj(raw.softClip) ? { softClip: { on: !!raw.softClip.on, drive: num(raw.softClip.drive, 0, 0, 24), ceiling: num(raw.softClip.ceiling, -1, -24, 0) } } : {}),
    ...(Object.keys(compounds).length ? { compounds } : {}),
    ...(offline.length ? { offline } : {}),
    ...(multicams.length ? { multicams } : {}),
    ...(Object.keys(shaders).length ? { shaders } : {}),
    ...(raw.transcript ? { transcript: { speakers: raw.transcript.speakers ?? [], names: raw.transcript.names ?? [] } } : {}),
    ...(Array.isArray(raw.comments) && raw.comments.length ? { comments: raw.comments } : {}),
    ...(raw.brief ? { brief: String(raw.brief) } : {}),
  });
}

const TRACK_TYPES: TrackType[] = ['media', 'text', 'audio', 'effect'];
const CLIP_KINDS: ClipKind[] = ['video', 'image', 'text', 'audio', 'sticker', 'effect', 'compound', 'shader', 'model'];

/** Pieces of a file made elsewhere may use other names (centre, jaw): the same reading as for the assistant's tools. A list that can't be read is left out. */
function normalizeModel(raw: Partial<ModelLook> | undefined): ModelLook {
  const m: ModelLook = { ...DEFAULT_MODEL, ...raw };
  if (m.pieces) try { m.pieces = readPieces(m.pieces); } catch (e) { console.warn(`3D pieces left out: ${(e as Error).message}`); delete m.pieces; }
  return m;
}

function normalizeKeyframes(raw: unknown): Record<string, Keyframe[]> {
  if (!isObj(raw)) return {};
  const out: Record<string, Keyframe[]> = {};
  for (const [path, keys] of Object.entries(raw)) {
    const ok = list(keys as Keyframe[]).filter((k) => finite(k.t) && finite(k.v)).sort((a, b) => a.t - b.t);
    if (ok.length) out[path] = ok;
  }
  return out;
}

function normalizeTracks(rawTracks: Track[] | undefined, rawClips: Clip[] | undefined, fps: number, oldCurves: boolean): { tracks: Track[]; clips: Clip[] } {
  const trackIds = new Set<string>();
  const tracks: Track[] = [];
  for (const t of list(rawTracks)) {
    if (!t.id || trackIds.has(t.id) || !TRACK_TYPES.includes(t.type)) continue;
    trackIds.add(t.id);
    tracks.push({ ...t, name: String(t.name ?? 'Track'), hidden: !!t.hidden, muted: !!t.muted, volume: num(t.volume, 0), pan: num(t.pan, 0), solo: !!t.solo });
  }
  const clipIds = new Set<string>();
  const clips: Clip[] = [];
  for (const c of list(rawClips)) {
    if (!trackIds.has(c.track) || !CLIP_KINDS.includes(c.kind)) continue;
    const from = num(c.in, 0, 0);
    const to = num(c.out, from + 3);
    if (to - from < 1e-3) continue; // nothing left to show
    const id = c.id && !clipIds.has(c.id) ? c.id : uid('c');
    clipIds.add(id);
    const base = newClip(c.kind, c.track, c.start, to - from);
    const pts = list(c.curve ?? undefined).filter((q) => finite(q.x) && finite(q.y) && q.y > 0).sort((a, b) => a.x - b.x);
    let curve = pts.length >= 2 && pts[pts.length - 1].x > pts[0].x ? pts : null;
    // Same length as when it was saved: see avgSpeed.
    if (curve && oldCurves) curve = keepCurveLength(curve);
    const tr = c.transition;
    const ck = isObj(c.clock) ? { at: num(c.clock.at, 0, 0), after: num(c.clock.after, 0, 0), id: String(c.clock.id ?? id) } : undefined;
    clips.push(tidyRemap({
      ...base, ...c, id, start: num(c.start, 0, 0), in: from, out: to, ...(c.clock !== undefined ? { clock: ck } : {}),
      x: num(c.x, 0.5), y: num(c.y, 0.5), scale: num(c.scale, 100), rotation: num(c.rotation, 0), opacity: num(c.opacity, 100, 0, 100), volume: num(c.volume, 100, 0),
      speed: finite(c.speed) && c.speed > 0 ? c.speed : 1, curve, fadeIn: num(c.fadeIn, 0, 0), fadeOut: num(c.fadeOut, 0, 0),
      transition: isObj(tr) && tr.id && finite(tr.dur) && tr.dur > 0 ? tr : null,
      ...(c.kind === 'model' ? { model: normalizeModel(c.model) } : {}),
      ...(c.shake !== undefined ? { shake: isObj(c.shake) ? { strength: num(c.shake.strength, 0, 0, 100), speed: num(c.shake.speed, 8, 0, 60), rotation: num(c.shake.rotation, 0, 0, 100), fade: num(c.shake.fade, 0, 0, 100) } : undefined } : {}),
      ...(c.echo !== undefined ? { echo: isObj(c.echo) && num(c.echo.count, 0) >= 1 ? { ...c.echo, count: Math.round(num(c.echo.count, 1, 1, 12)), delay: num(c.echo.delay, 0.08, 0.01, 1) } : undefined } : {}),
      text: c.kind === 'text' ? { ...DEFAULT_TEXT, ...c.text } : undefined,
      crop: { ...DEFAULT_CROP, ...c.crop }, mask: { ...DEFAULT_MASK, ...c.mask }, chroma: { ...DEFAULT_CHROMA, ...c.chroma },
      adjust: {
        ...DEFAULT_ADJUST, ...c.adjust, lut: { ...DEFAULT_ADJUST.lut, ...c.adjust?.lut },
        wheels: { ...DEFAULT_PARAMS.wheels, ...c.adjust?.wheels }, curves: { ...DEFAULT_PARAMS.curves, ...c.adjust?.curves }, hsl: { ...DEFAULT_PARAMS.hsl, ...c.adjust?.hsl },
      },
      audio: { ...DEFAULT_CLIP_AUDIO, ...c.audio, duck: { ...DEFAULT_DUCK, ...c.audio?.duck }, fx: list(c.audio?.fx) },
      kf: normalizeKeyframes(c.kf), anim: isObj(c.anim) ? c.anim : {}, effects: list(c.effects),
    }));
  }
  return separateOverlaps(tracks, clips, fps);
}

/**
 * Two clips can't share a place on a track. A sliver of overlap is cut off the first clip;
 * anything bigger moves the later clip to a new track just above, so both keep their time.
 */
function separateOverlaps(tracks: Track[], clips: Clip[], fps: number): { tracks: Track[]; clips: Clip[] } {
  const extra = new Map<string, Track[]>(); // new tracks above each track
  const next = new Map<string, Clip>();
  for (const t of tracks) {
    const ends = [-Infinity]; // end of the last clip on the track, then on each new one
    let last: Clip | null = null;
    for (const c of clipsOn({ clips }, t.id)) {
      const over = ends[0] - c.start;
      if (last && over > EPS && over < 1.5 / fps && clipDur(last) > 3 / fps) {
        const cut = srcSpan(last, over);
        next.set(last.id, last.reverse ? { ...last, in: last.in + cut } : { ...last, out: last.out - cut });
        ends[0] = c.start;
      }
      let row = ends.findIndex((e) => e <= c.start + EPS);
      if (row < 0) {
        row = ends.push(-Infinity) - 1;
        extra.set(t.id, [...(extra.get(t.id) ?? []), { ...t, id: uid('t'), name: `${t.name} ${row + 1}` }]);
      }
      if (row === 0) last = c;
      else next.set(c.id, { ...c, track: extra.get(t.id)![row - 1].id });
      ends[row] = clipEnd(c);
    }
  }
  if (!next.size) return { tracks, clips };
  return { tracks: tracks.flatMap((t) => [...(extra.get(t.id) ?? []).reverse(), t]), clips: clips.map((c) => next.get(c.id) ?? c) };
}

/**
 * Missing media: clips whose file isn't among `known` move to `offline` (kept,
 * saved, relinkable); offline clips whose file is back return to their track
 * when it still exists and the spot is free. Pure; used when an edit is loaded.
 */
export function sortOffline(p: Project, known: Set<string>): { project: Project; missing: number; back: number } {
  const gone = p.clips.filter((c) => c.media && !known.has(c.media));
  let clips = gone.length ? p.clips.filter((c) => !c.media || known.has(c.media)) : p.clips;
  const offline: Clip[] = [];
  let back = 0;
  for (const c of p.offline ?? []) {
    const ok = c.media && known.has(c.media) && p.tracks.some((t) => t.id === c.track)
      && !collides({ ...p, clips }, c.track, c.start, clipEnd(c), new Set());
    if (ok) { clips = [...clips, c]; back++; } else offline.push(c);
  }
  const all = [...offline, ...gone];
  if (!gone.length && !back) return { project: p, missing: 0, back: 0 };
  const { offline: _old, ...rest } = p;
  return { project: { ...rest, clips, ...(all.length ? { offline: all } : {}) }, missing: new Set(gone.map((c) => c.media)).size, back };
}
