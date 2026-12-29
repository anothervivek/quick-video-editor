// Animated title templates: groups of text + shape (+ sticker) clips with
// staggered in/out animations, inserted at the playhead as ordinary clips, so
// every part stays editable. All names, colors and designs are ours.
//
// Placement adapts to the canvas: each element is anchored to a point of the
// canvas (fractions) plus an offset in px on a 1080 short side, and aligned by
// its left edge, center or right edge, so a lower third hugs the left edge on
// 16:9 and 9:16 alike.

import { editor, setProject, toast } from './editor';
import { ClipAnim, Clip, DEFAULT_TEXT, Project, TextStyle, Track, clipEnd, collides, fpsOf, frameFloor, insertTrack, newClip, newTrack, toFrame, uid } from './project';
import { fontByLabel, renderTextCanvas, textLayout } from './layout';
import { loadFonts } from './fonts';
import { ShapeSpec, shapeId, shapeSvg } from './shapes';
import { loadSticker } from './stickers';
import { mainTrack } from './timeline-actions';
import { keys } from './platform';

type Align = 'l' | 'c' | 'r';
/** Anchor x, anchor y (0..1 of the canvas), offset x, offset y (px at 1080), horizontal alignment of the element at that point. */
type Pos = [number, number, number?, number?, Align?];

interface Base {
  pos: Pos;
  /** Anchor to an earlier element's left edge / center / right edge (and its center y) instead of the canvas. */
  rel?: [number, Align];
  at?: number; anim?: ClipAnim; rot?: number; opacity?: number;
}
export interface TplText extends Base {
  t: 'text'; style: Partial<TextStyle>;
  /** Widest it may be (px at 1080): longer words get smaller, so they stay inside their badge or button. */
  max?: number;
}
export interface TplShape extends Base {
  t: 'shape';
  shape: ShapeSpec;
  /** Size the shape around a text element of the template: [index, pad x, pad y] (px at 1080). Pad y < 0 keeps the shape's own height. */
  fit?: [number, number, number];
}
export interface TplSticker extends Base { t: 'sticker'; id: string; size: number }
export type TplEl = TplText | TplShape | TplSticker;

export type TemplateGroup = 'lower' | 'title' | 'social' | 'quote' | 'chapter' | 'info';
export interface Template { id: string; name: string; group: TemplateGroup; dur?: number; /** The words meet off-center (one is longer): center them as a pair. */ pair?: boolean; els: TplEl[] }

export const TEMPLATE_GROUPS: { id: TemplateGroup; name: string }[] = [
  { id: 'lower', name: 'Lower thirds' },
  { id: 'title', name: 'Titles' },
  { id: 'social', name: 'Call-outs' },
  { id: 'quote', name: 'Quotes' },
  { id: 'chapter', name: 'Chapters' },
  { id: 'info', name: 'Info' },
];

// ---------------------------------------------------------------- building blocks

const f = fontByLabel;
const ACCENT = '#20d0da', WARM = '#ffb340', PINK = '#ff5f7e', VIOLET = '#7c5cff', INK = '#0f1115';
const plain: Partial<TextStyle> = { shadow: false, bold: true, font: f('SF Pro') };
const soft: Partial<TextStyle> = { shadow: true, shadowBlur: 22, shadowDist: 3, shadowColor: '#00000099' };

const inA = (id: string, dur = 0.5, out = 'fade', outDur = 0.35): ClipAnim => ({ in: { id, dur }, out: { id: out, dur: outDur } });
const T = (content: string, style: Partial<TextStyle>, pos: Pos, anim: ClipAnim, at = 0, extra: Partial<TplText> = {}): TplText =>
  ({ t: 'text', style: { ...plain, content, ...style }, pos, anim, at, ...extra });
const S = (shape: ShapeSpec, pos: Pos, anim: ClipAnim, at = 0, extra: Partial<TplShape> = {}): TplShape =>
  ({ t: 'shape', shape, pos, anim, at, ...extra });
const K = (id: string, size: number, pos: Pos, anim: ClipAnim, at = 0, extra: Partial<TplSticker> = {}): TplSticker =>
  ({ t: 'sticker', id, size, pos, anim, at, ...extra });
const rect = (w: number, h: number, fill: string, r = 0, more: Partial<ShapeSpec> = {}): ShapeSpec => ({ k: 'rect', w, h, fill, r, ...more });

const LT_Y = 0.8; // lower thirds sit here
const L = 72; // left margin (px at 1080)

// ---------------------------------------------------------------- the templates

export const TEMPLATES: Template[] = [
  // ---- Lower thirds
  { id: 'lt-line', name: 'Accent line', group: 'lower', els: [
    S(rect(10, 132, ACCENT, 5), [0, LT_Y, L, 0, 'l'], inA('rise', 0.4)),
    T('Alex Rivera', { size: 58, align: 'left', ...soft }, [0, LT_Y, L + 26, -28, 'l'], inA('wipe', 0.6), 0.12),
    T('Founder · Studio North', { size: 34, bold: false, align: 'left', color: '#d9dbe3', ...soft }, [0, LT_Y, L + 26, 32, 'l'], inA('wipe', 0.6), 0.3),
  ] },
  { id: 'lt-plate', name: 'Dark plate', group: 'lower', els: [
    S(rect(660, 156, '#0d0f14', 18, { op: 0.88 }), [0, LT_Y, L, 0, 'l'], inA('wipe', 0.5), 0, { fit: [2, 64, -1] }),
    S(rect(14, 156, WARM, 0), [0, LT_Y, L, 0, 'l'], inA('rise', 0.4), 0.1),
    T('Maya Chen', { size: 54, align: 'left', color: '#ffffff' }, [0, LT_Y, L + 40, -26, 'l'], inA('rise', 0.5), 0.2),
    T('Head of Design', { size: 32, bold: false, align: 'left', color: WARM }, [0, LT_Y, L + 40, 30, 'l'], inA('rise', 0.5), 0.32),
  ] },
  { id: 'lt-twotone', name: 'Two-tone tags', group: 'lower', els: [
    S({ k: 'slant', w: 560, h: 84, fill: '#ffffff', skew: 22 }, [0, LT_Y, L, -30, 'l'], inA('wipe', 0.45), 0, { fit: [2, 40, -1] }),
    S({ k: 'slant', w: 420, h: 58, fill: ACCENT, skew: 16 }, [0, LT_Y, L + 30, 44, 'l'], inA('wipe', 0.45), 0.18, { fit: [3, 36, -1] }),
    T('JORDAN BLAKE', { size: 46, align: 'left', color: INK, spacing: 4, font: f('Avenir Next Condensed') }, [0, LT_Y, L + 32, -30, 'l'], inA('fade', 0.3), 0.25),
    T('Street photographer', { size: 30, align: 'left', color: '#00282b', bold: true }, [0, LT_Y, L + 58, 44, 'l'], inA('fade', 0.3), 0.4),
  ] },
  { id: 'lt-gradient', name: 'Gradient pill', group: 'lower', els: [
    S(rect(620, 112, VIOLET, 56, { fill2: ACCENT, angle: 0 }), [0, LT_Y, L, 0, 'l'], inA('zoom-in', 0.45), 0, { fit: [2, 70, -1] }),
    S({ k: 'ellipse', w: 72, h: 72, fill: '#ffffff', op: 0.95 }, [0, LT_Y, L + 20, 0, 'l'], inA('pop', 0.4), 0.15),
    T('Sam Okafor  ·  Host', { size: 42, align: 'left', color: '#ffffff' }, [0, LT_Y, L + 110, 0, 'l'], inA('rise', 0.45), 0.25),
  ] },
  { id: 'lt-underline', name: 'Underlined name', group: 'lower', els: [
    T('Priya Natarajan', { size: 62, align: 'left', font: f('New York'), ...soft }, [0, LT_Y, L, -26, 'l'], inA('letters-rise', 0.7)),
    S(rect(440, 5, '#ffffff', 2), [0, LT_Y, L + 4, 18, 'l'], inA('wipe', 0.6), 0.25, { fit: [0, -12, -1] }),
    T('AUTHOR & SPEAKER', { size: 26, align: 'left', spacing: 30, color: '#e7e7ee', ...soft }, [0, LT_Y, L + 2, 50, 'l'], inA('letters-fade', 0.7), 0.4),
  ] },
  { id: 'lt-glass', name: 'Glass card', group: 'lower', els: [
    S(rect(640, 164, '#ffffff', 26, { op: 0.16 }), [0, LT_Y, L, 0, 'l'], inA('fade', 0.4), 0, { fit: [4, 60, -1] }),
    S(rect(640, 164, '#ffffff', 26, { k: 'frame', sw: 2, op: 0.4 }), [0, LT_Y, L, 0, 'l'], inA('fade', 0.4), 0, { fit: [4, 60, -1] }),
    S({ k: 'ellipse', w: 18, h: 18, fill: '#32d74b' }, [0, LT_Y, L + 36, -28, 'l'], inA('pop', 0.35), 0.25, { anim: { in: { id: 'pop', dur: 0.35 }, out: { id: 'fade', dur: 0.35 }, loop: { id: 'pulse', speed: 1 } } }),
    T('LIVE NOW', { size: 26, align: 'left', spacing: 14, color: '#ffffff' }, [0, LT_Y, L + 66, -28, 'l'], inA('fade', 0.4), 0.25),
    T('Morning run, mile 3', { size: 46, align: 'left', color: '#ffffff' }, [0, LT_Y, L + 36, 26, 'l'], inA('rise', 0.5), 0.35),
  ] },

  // ---- Titles
  { id: 'ti-impact', name: 'Impact', group: 'title', els: [
    S({ k: 'slant', w: 900, h: 150, fill: PINK, skew: 50 }, [0.5, 0.5, 0, 0], inA('wipe', 0.45), 0, { fit: [1, 70, -1], rot: -4 }),
    T('MAKE IT COUNT', { size: 128, font: f('Impact'), bold: false, color: '#ffffff', spacing: 2 }, [0.5, 0.5, 0, 4], inA('pop', 0.45), 0.2, { rot: -4 }),
  ] },
  { id: 'ti-boxed', name: 'Stacked boxes', group: 'title', els: [
    S(rect(700, 130, '#ffffff', 6), [0.5, 0.5, 0, -64], inA('wipe', 0.4), 0, { fit: [2, 44, -1] }),
    S(rect(560, 110, INK, 6), [0.5, 0.5, 0, 66], inA('wipe', 0.4), 0.15, { fit: [3, 40, -1] }),
    T('WEEKEND', { size: 96, color: INK, font: f('Avenir Next Condensed'), spacing: 3 }, [0.5, 0.5, 0, -64], inA('fade', 0.3), 0.25),
    T('in the mountains', { size: 58, color: '#ffffff', font: f('Avenir Next') }, [0.5, 0.5, 0, 66], inA('fade', 0.3), 0.4),
  ] },
  { id: 'ti-cinema', name: 'Cinematic', group: 'title', dur: 5, els: [
    S(rect(520, 3, '#ffffff', 1, { op: 0.85 }), [0.5, 0.5, 0, -96], inA('wipe', 0.9), 0),
    T('THE JOURNEY', { size: 92, bold: false, font: f('Didot'), spacing: 42, color: '#ffffff', ...soft }, [0.5, 0.5, 0, -12], inA('letters-fade', 1.4, 'fade', 0.6), 0.2),
    T('a short film by Lena Hart', { size: 30, bold: false, italic: true, font: f('New York'), color: '#e8e2d6', ...soft }, [0.5, 0.5, 0, 66], inA('fade', 0.8, 'fade', 0.6), 0.9),
    S(rect(520, 3, '#ffffff', 1, { op: 0.85 }), [0.5, 0.5, 0, 118], inA('wipe', 0.9), 0),
  ] },
  { id: 'ti-neon', name: 'Neon sign', group: 'title', els: [
    S({ k: 'frame', w: 760, h: 260, fill: '#ff2bd6', sw: 7, r: 40 }, [0.5, 0.5], { in: { id: 'fade', dur: 0.3 }, out: { id: 'fade', dur: 0.35 }, loop: { id: 'flicker', speed: 0.4 } }, 0, { fit: [1, 80, 70] }),
    T('Open late', { size: 120, bold: false, font: f('SignPainter'), color: '#fff0fa', glow: 80, glowColor: '#ff2bd6' }, [0.5, 0.5, 0, 0], { in: { id: 'letters-fade', dur: 0.8 }, out: { id: 'fade', dur: 0.35 }, loop: { id: 'flicker', speed: 0.5 } }, 0.2),
  ] },
  { id: 'ti-split', name: 'Solid and hollow', group: 'title', pair: true, els: [
    T('DREAM', { size: 150, font: f('Arial Black'), bold: false, color: '#ffffff', align: 'right' }, [0.5, 0.5, -10, 0, 'r'], inA('slide-right', 0.6)),
    T('BIG', { size: 150, font: f('Arial Black'), bold: false, opacity: 0, stroke: 3.5, strokeColor: '#ffffff', align: 'left' }, [0.5, 0.5, 10, 0, 'l'], inA('slide-left', 0.6), 0.1),
    S(rect(140, 12, WARM, 6), [0.5, 0.5, 0, 112], inA('zoom-in', 0.4), 0.5),
  ] },
  { id: 'ti-sticker', name: 'Sticker title', group: 'title', els: [
    S(rect(720, 190, WARM, 34, { sw: 8, stroke: INK }), [0.5, 0.5, 0, 0], inA('pop', 0.45), 0, { fit: [1, 60, 50], rot: -3 }),
    T('Recipe time!', { size: 96, font: f('Arial Rounded'), color: INK }, [0.5, 0.5, 0, 0], inA('pop', 0.45), 0.12, { rot: -3 }),
    K('fun-1', 140, [0.5, 0.5, -10, -90],  { in: { id: 'pop', dur: 0.4 }, out: { id: 'fade', dur: 0.35 }, loop: { id: 'pulse', speed: 0.8 } }, 0.35, { rel: [0, 'r'] }),
  ] },

  // ---- Call-outs
  { id: 'so-subscribe', name: 'Subscribe button', group: 'social', els: [
    S(rect(470, 116, '#ff2d3a', 22), [0.5, 0.82, 0, 0], { in: { id: 'pop', dur: 0.45 }, out: { id: 'zoom-in', dur: 0.3 }, loop: { id: 'heartbeat', speed: 0.7 } }, 0, { fit: [1, 64, -1] }),
    T('SUBSCRIBE', { size: 50, color: '#ffffff', spacing: 3 }, [0.5, 0.82, 0, 0], { in: { id: 'pop', dur: 0.45 }, out: { id: 'zoom-in', dur: 0.3 }, loop: { id: 'heartbeat', speed: 0.7 } }, 0.05),
    K('objects-15', 110, [0.5, 0.82, -8, -50], { in: { id: 'pop', dur: 0.4 }, out: { id: 'fade', dur: 0.3 }, loop: { id: 'sway', speed: 1.5 } }, 0.35, { rel: [0, 'r'] }),
  ] },
  { id: 'so-follow', name: 'Follow for more', group: 'social', els: [
    S(rect(560, 104, '#ffffff', 52), [0.5, 0.8, 0, 0], inA('pop', 0.4), 0, { fit: [2, 66, -1] }),
    S({ k: 'ellipse', w: 76, h: 76, fill: PINK }, [0, 0, 14, 0, 'l'], inA('pop', 0.4), 0.15, { rel: [0, 'l'] }),
    T('Follow for more', { size: 44, color: INK, align: 'left' }, [0, 0, 100, 0, 'l'], inA('fade', 0.3), 0.2, { rel: [0, 'l'] }),
    T('+', { size: 64, color: '#ffffff', font: f('SF Pro Rounded') }, [0, 0, 0, -3, 'c'], inA('pop', 0.4), 0.25, { rel: [1, 'c'], max: 60 }),
  ] },
  { id: 'so-like', name: 'Like and share', group: 'social', els: [
    S(rect(520, 100, INK, 50, { op: 0.9 }), [0.5, 0.82, 30, 0], inA('rise', 0.4), 0, { fit: [2, 70, -1] }),
    K('shape-heart', 150, [0, 0, 0, -6, 'c'], { in: { id: 'bounce', dur: 0.7 }, out: { id: 'fade', dur: 0.3 }, loop: { id: 'heartbeat', speed: 0.9 } }, 0.15, { rel: [0, 'l'] }),
    T('Like & share', { size: 46, color: '#ffffff' }, [0.5, 0.82, 48, 0], inA('rise', 0.4), 0.1),
  ] },
  { id: 'so-link', name: 'Link in bio', group: 'social', els: [
    S(rect(480, 104, ACCENT, 52), [0.5, 0.76, 0, 0], inA('pop', 0.4), 0, { fit: [1, 54, -1] }),
    T('Link in bio', { size: 48, color: '#00282b' }, [0.5, 0.76, 0, 0], inA('pop', 0.4), 0.05),
    K('shape-arrow-down', 120, [0.5, 0.76, 0, 120], { in: { id: 'drop', dur: 0.6 }, out: { id: 'fade', dur: 0.3 }, loop: { id: 'float', speed: 1.6 } }, 0.3),
  ] },
  { id: 'so-new', name: 'New video', group: 'social', els: [
    S({ k: 'slant', w: 420, h: 110, fill: '#ffd60a', skew: 28 }, [0.5, 0.5, 0, -40], inA('zoom-out', 0.4), 0, { fit: [1, 50, -1], rot: -6 }),
    T('NEW VIDEO', { size: 70, font: f('Arial Black'), bold: false, color: INK }, [0.5, 0.5, 0, -40], inA('zoom-out', 0.4), 0.08, { rot: -6 }),
    T('every Friday at 6', { size: 40, color: '#ffffff', ...soft }, [0.5, 0.5, 0, 66], inA('rise', 0.4), 0.35),
  ] },
  { id: 'so-handle', name: 'Handle tag', group: 'social', els: [
    S(rect(420, 88, '#000000', 44, { op: 0.72 }), [1, 0.1, -L, 0, 'r'], inA('slide-left', 0.5), 0, { fit: [2, 62, -1] }),
    S({ k: 'ring', w: 52, h: 52, fill: ACCENT, sw: 6 }, [0, 0, 22, 0, 'l'], inA('pop', 0.4), 0.3, { rel: [0, 'l'] }),
    T('@yourhandle', { size: 38, color: '#ffffff', align: 'left' }, [0, 0, 88, 0, 'l'], inA('slide-left', 0.5), 0.05, { rel: [0, 'l'] }),
  ] },

  // ---- Quotes
  { id: 'qu-big', name: 'Big quote mark', group: 'quote', dur: 5, els: [
    T('“', { size: 300, font: f('Georgia'), color: ACCENT, bold: true }, [0.5, 0.5, 0, -170], inA('pop', 0.5, 'fade', 0.5)),
    T('Make it simple.\nMake it memorable.', { size: 66, font: f('New York'), italic: true, bold: false, color: '#ffffff', lineHeight: 130, ...soft }, [0.5, 0.5, 0, 10], inA('word-reveal', 1.2, 'fade', 0.5), 0.3),
    T('— LEO BURNETT', { size: 28, spacing: 20, color: '#cfd3dc', ...soft }, [0.5, 0.5, 0, 150], inA('fade', 0.6, 'fade', 0.5), 1.2),
  ] },
  { id: 'qu-card', name: 'Quote card', group: 'quote', dur: 5, els: [
    S(rect(820, 300, '#fbf8f2', 28), [0.5, 0.5], inA('rise', 0.5, 'fade', 0.5), 0, { fit: [2, 90, 70] }),
    S(rect(10, 170, WARM, 5), [0, 0, 44, -10, 'l'], inA('rise', 0.5, 'fade', 0.5), 0.2, { rel: [0, 'l'], fit: [2, -1, 0] }),
    T('The best way out\nis always through.', { size: 58, font: f('New York'), bold: true, color: '#1d1d1f', lineHeight: 128, align: 'left' }, [0.5, 0.5, 0, -18], inA('fade', 0.6, 'fade', 0.5), 0.25),
    T('Robert Frost', { size: 30, color: '#8a8178', bold: false, align: 'left' }, [0.5, 0.5, 0, 92], inA('fade', 0.6, 'fade', 0.5), 0.5),
  ] },
  { id: 'qu-marker', name: 'Marker quote', group: 'quote', dur: 5, els: [
    S(rect(700, 86, '#ffe14d', 4, { op: 0.95 }), [0.5, 0.5, 0, 46], inA('wipe', 0.6, 'fade', 0.5), 0.5, { fit: [2, 26, -1], rot: -1 }),
    T('Done is better', { size: 76, color: '#ffffff', ...soft }, [0.5, 0.5, 0, -44], inA('rise', 0.5, 'fade', 0.5)),
    T('than perfect.', { size: 76, color: INK }, [0.5, 0.5, 0, 46], inA('rise', 0.5, 'fade', 0.5), 0.25),
  ] },

  // ---- Chapters
  { id: 'ch-number', name: 'Chapter number', group: 'chapter', els: [
    T('01', { size: 220, font: f('Arial Black'), bold: false, opacity: 0, stroke: 3, strokeColor: '#ffffff' }, [0.5, 0.5, 0, -80], inA('zoom-out', 0.6)),
    S(rect(90, 6, ACCENT, 3), [0.5, 0.5, 0, 52], inA('zoom-in', 0.4), 0.3),
    T('Getting started', { size: 64, color: '#ffffff', ...soft }, [0.5, 0.5, 0, 120], inA('rise', 0.5), 0.4),
  ] },
  { id: 'ch-band', name: 'Chapter band', group: 'chapter', els: [
    S(rect(4000, 150, '#0d0f14', 0, { op: 0.82 }), [0.5, 0.5], inA('wipe', 0.5)),
    T('PART 2', { size: 34, spacing: 24, color: ACCENT }, [0.5, 0.5, 0, -30], inA('letters-fade', 0.6), 0.25),
    T('The plan', { size: 64, color: '#ffffff', font: f('Avenir Next') }, [0.5, 0.5, 0, 26], inA('rise', 0.5), 0.4),
  ] },
  { id: 'ch-step', name: 'Step badge', group: 'chapter', els: [
    S({ k: 'ellipse', w: 120, h: 120, fill: WARM }, [0, 0.16, L, 0, 'l'], inA('pop', 0.45)),
    T('1', { size: 72, font: f('SF Pro Rounded'), color: INK }, [0, 0.16, L + 60, -2, 'c'], inA('pop', 0.45), 0.08, { max: 92 }),
    T('Prepare the dough', { size: 56, color: '#ffffff', align: 'left', ...soft }, [0, 0.16, L + 150, -16, 'l'], inA('wipe', 0.5), 0.25),
    T('10 minutes', { size: 30, bold: false, color: '#e2e2ea', align: 'left', ...soft }, [0, 0.16, L + 150, 34, 'l'], inA('wipe', 0.5), 0.4),
  ] },

  // ---- Info
  { id: 'in-tip', name: 'Tip box', group: 'info', els: [
    S(rect(760, 150, '#fff6d6', 22), [0.5, 0.78], inA('rise', 0.45), 0, { fit: [2, 95, 34] }),
    S(rect(96, 50, WARM, 12), [0, 0, 28, 0, 'l'], inA('pop', 0.4), 0.2, { rel: [0, 'l'] }),
    T('Use natural light for softer skin tones', { size: 36, color: '#2b2620', align: 'left' }, [0, 0, 140, 0, 'l'], inA('fade', 0.4), 0.25, { rel: [0, 'l'] }),
    T('TIP', { size: 28, color: '#3b2600', spacing: 10 }, [0, 0, 0, 0, 'c'], inA('pop', 0.4), 0.25, { rel: [1, 'c'], max: 84 }),
  ] },
  { id: 'in-location', name: 'Location pin', group: 'info', els: [
    S(rect(470, 92, '#ffffff', 46, { op: 0.94 }), [0, 0.12, L, 0, 'l'], inA('slide-right', 0.5), 0, { fit: [2, 70, -1] }),
    K('travel-10', 84, [0, 0.12, L + 12, -2, 'l'], inA('drop', 0.6), 0.25),
    T('Lisbon, Portugal', { size: 40, color: INK, align: 'left' }, [0, 0.12, L + 96, 0, 'l'], inA('slide-right', 0.5), 0.05),
  ] },
  { id: 'in-ticker', name: 'News ticker', group: 'info', els: [
    S(rect(4000, 84, '#ffffff', 0), [0.5, 0.88, 0, 0], inA('wipe', 0.5)),
    S({ k: 'slant', w: 200, h: 84, fill: '#e5322d', skew: -26 }, [0, 0.88, 0, 0, 'l'], inA('slide-right', 0.4), 0.15, { fit: [3, 60, -1] }),
    T('Fresh snow closes three mountain passes overnight', { size: 34, color: INK, align: 'left' }, [0, 0, 28, 0, 'l'], inA('fade', 0.4), 0.35, { rel: [1, 'r'] }),
    T('LIVE', { size: 36, color: '#ffffff', spacing: 8 }, [0, 0, 6, 0, 'c'], inA('fade', 0.3), 0.3, { rel: [1, 'c'] }),
  ] },
  { id: 'in-poll', name: 'Question card', group: 'info', els: [
    S(rect(720, 300, '#ffffff', 34), [0.5, 0.46], inA('pop', 0.45), 0, { fit: [1, 70, 150] }),
    T('Which one would you pick?', { size: 48, color: INK }, [0.5, 0.46, 0, -60], inA('fade', 0.4), 0.2),
    S(rect(280, 84, VIOLET, 42), [0.5, 0.46, -16, 60, 'r'], inA('pop', 0.4), 0.35),
    S(rect(280, 84, ACCENT, 42), [0.5, 0.46, 16, 60, 'l'], inA('pop', 0.4), 0.45),
    T('Coffee', { size: 40, color: '#ffffff' }, [0.5, 0.46, -156, 60, 'c'], inA('pop', 0.4), 0.35, { max: 236 }),
    T('Tea', { size: 40, color: '#00282b' }, [0.5, 0.46, 156, 60, 'c'], inA('pop', 0.4), 0.45, { max: 236 }),
  ] },
];

export const TEMPLATE_PREFIX = 'tpl:';
export const isTemplateId = (id: string | undefined) => !!id && id.startsWith(TEMPLATE_PREFIX);
export const templateById = (id: string) => TEMPLATES.find((t) => t.id === id || TEMPLATE_PREFIX + t.id === id);

// ---------------------------------------------------------------- layout on a canvas

export interface Placed {
  el: TplEl;
  kind: 'text' | 'sticker';
  text?: TextStyle;
  sticker?: string;
  /** Center, 0..1 of the canvas. */
  x: number; y: number;
  /** Size in canvas px (for thumbnails). */
  w: number; h: number;
  scale: number;
}

const STICKER_BASE = 0.3; // stickers are 30% of the short side at 100% (layout.ts)

const FULL_WIDTH = 2000; // shapes wider than this are meant to run off the edges (bands, tickers)
const EDGE = 40; // px at 1080 kept free at the canvas sides

/** Place a template; scaled down as a whole when it would not fit across the canvas (tall canvases). */
export function placeTemplate(t: Template, canvas: { w: number; h: number }): Placed[] {
  const W = canvas.w;
  const place = (k: number) => {
    const out = placeScaled(t, canvas, k);
    const words = t.pair ? out.filter((p) => p.kind === 'text') : [];
    const off = words.length ? 0.5 - (Math.min(...words.map((p) => p.x - p.w / 2 / W)) + Math.max(...words.map((p) => p.x + p.w / 2 / W))) / 2 : 0;
    return off ? out.map((p) => (p.kind === 'text' ? { ...p, x: p.x + off } : p)) : out;
  };
  const first = place(1);
  let lo = Infinity, hi = -Infinity;
  for (const p of first) {
    if (p.el.t === 'shape' && p.el.shape.w > FULL_WIDTH) continue;
    lo = Math.min(lo, p.x * W - p.w / 2); hi = Math.max(hi, p.x * W + p.w / 2);
  }
  const u = Math.min(canvas.w, canvas.h) / 1080;
  const room = W - 2 * EDGE * u;
  if (!(hi - lo > room)) {
    // Fits, but an off-center group may poke out of a narrow canvas: slide it in.
    const shift = lo < EDGE * u ? EDGE * u - lo : hi > W - EDGE * u ? W - EDGE * u - hi : 0;
    return shift ? first.map((p) => ({ ...p, x: p.x + shift / W })) : first;
  }
  return place(room / (hi - lo));
}

function scaleEl(el: TplEl, k: number): TplEl {
  if (k === 1) return el;
  const [ax, ay, dx = 0, dy = 0, al] = el.pos;
  const pos: Pos = [ax, ay, dx * k, dy * k, al];
  if (el.t === 'text') {
    const st = el.style;
    return { ...el, pos, max: el.max && el.max * k, style: { ...st, size: (st.size ?? DEFAULT_TEXT.size) * k, stroke: (st.stroke ?? 0) * k } };
  }
  if (el.t === 'shape') {
    const sh = el.shape;
    const big = sh.w > FULL_WIDTH;
    const shape = { ...sh, w: big ? sh.w : sh.w * k, h: sh.h * k, r: (sh.r ?? 0) * k, sw: (sh.sw ?? 0) * k, skew: sh.skew === undefined ? undefined : sh.skew * k };
    const fit = el.fit ? [el.fit[0], el.fit[1] < 0 ? el.fit[1] : el.fit[1] * k, el.fit[2] < 0 ? el.fit[2] : el.fit[2] * k] as [number, number, number] : undefined;
    return { ...el, pos, shape, fit };
  }
  return { ...el, pos, size: el.size * k };
}

function placeScaled(t0: Template, canvas: { w: number; h: number }, k: number): Placed[] {
  const t = k === 1 ? t0 : { ...t0, els: t0.els.map((el) => scaleEl(el, k)) };
  const W = canvas.w, H = canvas.h, u = Math.min(W, H) / 1080;
  const texts = t.els.map((el) => {
    if (el.t !== 'text') return null;
    const s = { ...DEFAULT_TEXT, ...el.style } as TextStyle;
    const wide = el.max ? textLayout(s, { w: 1920, h: 1080 }).w / el.max : 1;
    return wide > 1 ? { ...s, size: s.size / wide } : s;
  });
  const textSize = (i: number) => { const s = texts[i]; if (!s) return null; const Lr = textLayout(s, { w: 1920, h: 1080 }); return { w: Lr.w, h: Lr.h }; };
  const out: Placed[] = [];
  t.els.forEach((el, i) => {
    let w: number, h: number; // px at 1080
    let sticker: string | undefined, text: TextStyle | undefined, scale = 100;
    if (el.t === 'text') {
      text = texts[i]!;
      const sz = textSize(i)!;
      w = sz.w; h = sz.h;
    } else if (el.t === 'shape') {
      let shape = el.shape;
      if (el.fit) {
        const sz = textSize(el.fit[0]);
        if (sz) shape = { ...shape, w: el.fit[1] >= 0 ? Math.round(sz.w + el.fit[1] * 2) : shape.w, h: el.fit[2] >= 0 ? Math.round(sz.h + el.fit[2] * 2) : shape.h };
      }
      sticker = shapeId(shape);
      w = shape.w; h = shape.h;
    } else {
      sticker = el.id;
      w = h = el.size;
      scale = (el.size / (1080 * STICKER_BASE)) * 100;
    }
    const [ax, ay, dx = 0, dy = 0, al = 'c'] = el.pos;
    let px = ax * W, py = ay * H;
    const ref = el.rel ? out[el.rel[0]] : undefined;
    if (ref && el.rel) {
      px = ref.x * W + (el.rel[1] === 'l' ? -ref.w / 2 : el.rel[1] === 'r' ? ref.w / 2 : 0);
      py = ref.y * H;
    }
    const cx = px + dx * u + (al === 'l' ? (w * u) / 2 : al === 'r' ? -(w * u) / 2 : 0);
    const cy = py + dy * u;
    out.push({ el, kind: el.t === 'text' ? 'text' : 'sticker', text, sticker, x: cx / W, y: cy / H, w: w * u, h: h * u, scale });
  });
  return out;
}

// ---------------------------------------------------------------- insert

export const TEMPLATE_DURATION = 4;

/** Track ids from the bottom layer up, for one track type, starting above `floor`. */
function pickTrack(p: Project, type: 'text' | 'media', floorId: string | null, start: number, end: number): { p: Project; id: string } {
  const idx = (id: string | null) => (id ? p.tracks.findIndex((t) => t.id === id) : -1);
  const fl = idx(floorId);
  // Free tracks of this type above the floor (smaller index = higher layer); take the closest.
  for (let i = (fl >= 0 ? fl : p.tracks.length) - 1; i >= 0; i--) {
    const t = p.tracks[i];
    if (t.type === type && !t.hidden && !collides(p, t.id, start, end, new Set())) return { p, id: t.id };
  }
  const track: Track = newTrack(type, p);
  if (fl >= 0) {
    const tracks = [...p.tracks];
    tracks.splice(fl, 0, track);
    return { p: { ...p, tracks }, id: track.id };
  }
  const q = insertTrack(p, track);
  return { p: q, id: track.id };
}

/** Insert a template at the playhead (or `at`). Returns the new clip ids (all selected, so they move as a group). */
export function insertTemplate(id: string, at?: { track?: string | null; start: number }, texts?: string[]): string[] {
  const t0 = templateById(id);
  if (!t0) return [];
  // Replacement words for the template's text elements, in order (MCP apply_template); shapes still fit around them.
  let n = 0;
  const t = !texts?.length ? t0 : {
    ...t0,
    els: t0.els.map((el) => {
      if (el.t !== 'text') return el;
      const word = texts[n++];
      return word === undefined ? el : { ...el, style: { ...el.style, content: word } };
    }),
  };
  const s = editor.get();
  const fps = fpsOf(s.project);
  const start = Math.max(0, at?.start === undefined ? frameFloor(s.time, fps) : toFrame(at.start, fps));
  const total = toFrame(t.dur ?? TEMPLATE_DURATION, fps);
  const placed = placeTemplate(t, s.project.canvas);
  const ids: string[] = [];
  // The template's clips form a group: they move, trim and delete together (lib/groups.ts).
  const group = placed.length > 1 ? uid('g') : undefined;
  setProject((p0) => {
    let p = p0;
    // Shapes and stickers go above the main video track; text tracks are always above media tracks.
    let floor: Record<'text' | 'media', string | null> = { text: null, media: mainTrack(p)?.id ?? null };
    if (!floor.media) {
      // An empty edit: give the template its own overlay track over a main track.
      const main = newTrack('media', p);
      p = insertTrack(p, main);
      floor = { ...floor, media: main.id };
    }
    const clips: Clip[] = [];
    for (const pl of placed) {
      const el = pl.el;
      const at0 = toFrame(Math.max(0, Math.min(el.at ?? 0, total - 0.5)), fps);
      const t0 = start + at0, dur = total - at0;
      const type = pl.kind === 'text' ? 'text' : 'media';
      const pick = pickTrack({ ...p, clips: [...p.clips, ...clips] }, type, floor[type], t0, t0 + dur);
      p = { ...pick.p, clips: p.clips };
      floor[type] = pick.id;
      const anim = el.anim ?? {};
      const base = { x: +pl.x.toFixed(5), y: +pl.y.toFixed(5), rotation: el.rot ?? 0, opacity: el.opacity ?? 100, anim, ...(group ? { group } : {}) };
      const clip = pl.kind === 'text'
        ? newClip('text', pick.id, t0, dur, { ...base, text: { ...pl.text!, preset: 'tpl:' + t.id } })
        : newClip('sticker', pick.id, t0, dur, { ...base, sticker: pl.sticker, scale: +pl.scale.toFixed(3), graded: false });
      clips.push(clip);
      ids.push(clip.id);
    }
    return { ...p, clips: [...p.clips, ...clips] };
  });
  editor.set({ selection: ids, rightTab: 'clip' });
  toast(ids.length > 1 ? `Added “${t.name}” as a group of ${ids.length} clips. ${keys('⌥-click')} a part to edit it on its own.` : `Added “${t.name}”. Edit the words in the inspector.`);
  return ids;
}

/** Last end time of a set of clips (for tests and the inspector). */
export const groupEnd = (clips: Clip[]) => clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);

// ---------------------------------------------------------------- thumbnails

const thumbs = new Map<string, Promise<string>>();
const svgImages = new Map<string, Promise<HTMLImageElement | null>>();

function svgImage(svg: string): Promise<HTMLImageElement | null> {
  let p = svgImages.get(svg);
  if (!p) {
    p = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
    svgImages.set(svg, p);
  }
  return p;
}

/** The template's finished look drawn on a transparent canvas of the given aspect, as a data URL. */
export function templateThumb(t: Template, cw = 320, ch = 180): Promise<string> {
  const key = `${t.id}:${cw}x${ch}`;
  let p = thumbs.get(key);
  if (p) return p;
  p = (async () => {
    const canvas = cw >= ch ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 };
    await loadFonts(placeTemplate(t, canvas).flatMap((pl) => (pl.text ? [pl.text] : [])));
    const k = cw / canvas.w;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cv = document.createElement('canvas');
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    const ctx = cv.getContext('2d')!;
    ctx.scale(dpr * k, dpr * k);
    for (const pl of placeTemplate(t, canvas)) {
      let src: CanvasImageSource | null = null;
      let w = pl.w, h = pl.h;
      if (pl.kind === 'text') {
        src = renderTextCanvas(pl.text!, canvas, k * dpr);
      } else if (pl.sticker?.startsWith('qs:')) {
        const { parseShape } = await import('./shapes');
        const spec = parseShape(pl.sticker);
        src = spec ? await svgImage(shapeSvg(spec)) : null;
      } else if (pl.sticker) {
        src = await loadSticker(pl.sticker);
        w = h = Math.min(canvas.w, canvas.h) * STICKER_BASE * (pl.scale / 100);
      }
      if (!src) continue;
      ctx.save();
      ctx.globalAlpha = (pl.el.opacity ?? 100) / 100;
      ctx.translate(pl.x * canvas.w, pl.y * canvas.h);
      if (pl.el.rot) ctx.rotate((pl.el.rot * Math.PI) / 180);
      ctx.drawImage(src, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
    return cv.toDataURL('image/png');
  })();
  thumbs.set(key, p);
  return p;
}
