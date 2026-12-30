// Text layers and layer geometry. The preview texture, the on-canvas handles
// and the exported frames all come from these functions, so they line up.

import type { MediaItem } from './api';
import { Box, Canvas, Clip, TextStyle, layerBox } from './project';
import { shapeSize } from './shapes';
import { needFont, onFont } from './fonts';

const SF = '-apple-system, "SF Pro Display", "Helvetica Neue", sans-serif';

/** Fonts that ship with macOS. */
export const FONTS = [
  { label: 'SF Pro', value: SF },
  { label: 'SF Pro Rounded', value: 'ui-rounded, "SF Pro Rounded", -apple-system, sans-serif' },
  { label: 'New York', value: 'ui-serif, "New York", Georgia, serif' },
  { label: 'Helvetica Neue', value: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { label: 'Avenir Next', value: '"Avenir Next", Avenir, sans-serif' },
  { label: 'Avenir Next Condensed', value: '"Avenir Next Condensed", "Avenir Next", sans-serif' },
  { label: 'Futura', value: 'Futura, "Trebuchet MS", sans-serif' },
  { label: 'Gill Sans', value: '"Gill Sans", "Gill Sans MT", sans-serif' },
  { label: 'Seravek', value: 'Seravek, "Gill Sans", sans-serif' },
  { label: 'Optima', value: 'Optima, "Gill Sans", sans-serif' },
  { label: 'Arial Rounded', value: '"Arial Rounded MT Bold", "Arial Rounded", ui-rounded, sans-serif' },
  { label: 'Arial Black', value: '"Arial Black", Impact, sans-serif' },
  { label: 'Impact', value: 'Impact, "Arial Black", sans-serif' },
  { label: 'DIN Condensed', value: '"DIN Condensed", "Avenir Next Condensed", sans-serif' },
  { label: 'DIN Alternate', value: '"DIN Alternate", "Avenir Next", sans-serif' },
  { label: 'Phosphate', value: 'Phosphate, Impact, sans-serif' },
  { label: 'Copperplate', value: 'Copperplate, "Copperplate Gothic Light", serif' },
  { label: 'Rockwell', value: 'Rockwell, "Courier New", serif' },
  { label: 'Superclarendon', value: 'Superclarendon, Rockwell, serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Didot', value: 'Didot, "Bodoni 72", serif' },
  { label: 'Bodoni', value: '"Bodoni 72", Didot, serif' },
  { label: 'Baskerville', value: 'Baskerville, "Times New Roman", serif' },
  { label: 'Big Caslon', value: '"Big Caslon", Baskerville, serif' },
  { label: 'Hoefler Text', value: '"Hoefler Text", Baskerville, serif' },
  { label: 'Palatino', value: 'Palatino, "Palatino Linotype", serif' },
  { label: 'Charter', value: 'Charter, Georgia, serif' },
  { label: 'Iowan Old Style', value: '"Iowan Old Style", Georgia, serif' },
  { label: 'American Typewriter', value: '"American Typewriter", "Courier New", serif' },
  { label: 'Courier New', value: '"Courier New", Courier, monospace' },
  { label: 'SF Mono', value: '"SF Mono", Menlo, monospace' },
  { label: 'Chalkboard', value: '"Chalkboard SE", Chalkboard, "Comic Sans MS", sans-serif' },
  { label: 'Marker Felt', value: '"Marker Felt", "Comic Sans MS", cursive' },
  { label: 'Noteworthy', value: 'Noteworthy, "Marker Felt", cursive' },
  { label: 'Chalkduster', value: 'Chalkduster, "Marker Felt", cursive' },
  { label: 'Bradley Hand', value: '"Bradley Hand", "Marker Felt", cursive' },
  { label: 'SignPainter', value: 'SignPainter, "SignPainter-HouseScript", "Snell Roundhand", cursive' },
  { label: 'Snell Roundhand', value: '"Snell Roundhand", "Apple Chancery", cursive' },
  { label: 'Savoye', value: '"Savoye LET", "Snell Roundhand", cursive' },
  { label: 'Zapfino', value: 'Zapfino, "Snell Roundhand", cursive' },
  { label: 'Luminari', value: 'Luminari, Papyrus, fantasy' },
  { label: 'Trattatello', value: 'Trattatello, Luminari, fantasy' },
  { label: 'Herculanum', value: 'Herculanum, Papyrus, fantasy' },
  { label: 'Skia', value: 'Skia, Optima, sans-serif' },
];

export const fontByLabel = (label: string) => FONTS.find((f) => f.label === label)?.value ?? SF;

/** A character placed on a curved line (canvas px, relative to the block's top-left). */
export interface Glyph { ch: string; x: number; y: number; rot: number; line: number; word: number; i: number }

export interface TextLayout {
  w: number; // canvas px
  h: number;
  lines: string[];
  fontPx: number;
  lineH: number;
  pad: number;
  strokePx: number;
  /** Space outside the background box, for a glow that reaches past it. */
  margin: number;
  /** Advance width of each line. */
  lineW: number[];
  /** Number of words (runs of non-space characters), counted across lines. */
  words: number;
  /** Curved text: every character on its arc, and the arcs themselves. */
  glyphs: Glyph[] | null;
  arc: { cx: number; cy: number; dir: 1 | -1; lines: { r: number; a0: number; a1: number }[] } | null;
}

/** How the renderer reveals text during a text animation (see animations.ts). */
export type RevealStyle = 'chars' | 'words' | 'rise' | 'fade';

export interface TextDrawOpts {
  /** Karaoke: index of the word being spoken (-1 = none). */
  activeWord?: number;
  /** 0..1 of the text revealed by an animation, drawn with `revealStyle`. */
  reveal?: number;
  revealStyle?: RevealStyle;
}

const measureCtx = document.createElement('canvas').getContext('2d')!;

const fontString = (s: TextStyle, px: number) => `${s.italic ? 'italic ' : ''}${s.bold ? 700 : 400} ${px}px ${s.font}`;

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = (str: string): string[] => (segmenter ? Array.from(segmenter.segment(str), (x) => x.segment) : Array.from(str));

/** The text as drawn (with the caps setting applied). */
export function displayText(s: TextStyle): string {
  const t = s.content || ' ';
  const caps = s.caps ?? 'none';
  return caps === 'upper' ? t.toUpperCase() : caps === 'lower' ? t.toLowerCase() : t;
}

// Defaults keep older projects' text exactly as it was.
const num = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const lineHeightOf = (s: TextStyle) => num(s.lineHeight, 122) / 100;
const bgPadOf = (s: TextStyle) => num(s.bgPad, 38) / 100;
const bgRadiusOf = (s: TextStyle) => num(s.bgRadius, 22) / 100;
const shadowBlurOf = (s: TextStyle) => num(s.shadowBlur, 12) / 100;
const shadowDistOf = (s: TextStyle) => num(s.shadowDist, 4) / 100;

/** Glow radius in canvas px. */
const glowBlur = (s: TextStyle, fontPx: number) => (num(s.glow, 0) > 0 ? fontPx * (0.06 + 0.45 * Math.min(1, s.glow / 100)) : 0);

/** How far the drop shadow reaches past the letters (canvas px). */
const shadowExtent = (s: TextStyle, fontPx: number) =>
  s.shadow ? fontPx * (((num(s.shadowBlur, 12) + num(s.shadowDist, 4)) * 0.75) / 100) : 0;

const MAX_ARC = Math.PI * 1.7; // curve 100 bends the widest line through 306°

const layoutCache = new Map<string, TextLayout>();
onFont(() => layoutCache.clear()); // measured with the font it had to do without

/** Text size in canvas px. Font size is defined on a 1080p short side. */
export function textLayout(s: TextStyle, canvas: Pick<Canvas, 'w' | 'h'>): TextLayout {
  const unit = Math.min(canvas.w, canvas.h) / 1080;
  const key = JSON.stringify([
    s.content, s.font, s.size, s.bold, s.italic, s.align, s.stroke, s.background, s.shadow, s.spacing, s.underline,
    s.lineHeight, s.shadowBlur, s.shadowDist, s.glow, s.bgPad, s.curve, s.caps, unit, s.highlight?.mode, s.outline2?.width, s.depth?.size,
  ]);
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const L = computeLayout(s, unit);
  layoutCache.set(key, L);
  if (layoutCache.size > 300) layoutCache.delete(layoutCache.keys().next().value!);
  return L;
}

/** Canvas px of a length given on a 1080p canvas, for a text already laid out. */
const pxOf = (s: TextStyle, L: TextLayout, v: number) => (v * L.fontPx) / Math.max(1e-6, s.size);
/** Both outlines together. */
const outerStroke = (s: TextStyle, L: TextLayout) => L.strokePx + (s.outline2?.width ? pxOf(s, L, s.outline2.width) : 0);

/** How far swashes, slanted letters and tall capitals reach past the lines they are set in. */
function overhang(lines: string[], lineW: number[], lineH: number, fontPx: number): number {
  const was = measureCtx.textBaseline;
  measureCtx.textBaseline = 'middle'; // as they are drawn
  let over = 0;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const m = measureCtx.measureText(line);
    over = Math.max(over, num(m.actualBoundingBoxLeft, 0), num(m.actualBoundingBoxRight, 0) - lineW[i]);
    if (i === 0) over = Math.max(over, num(m.actualBoundingBoxAscent, 0) - lineH / 2);
    if (i === lines.length - 1) over = Math.max(over, num(m.actualBoundingBoxDescent, 0) - lineH / 2);
  });
  measureCtx.textBaseline = was;
  return Math.min(over + fontPx * 0.02, fontPx * 2);
}

function computeLayout(s: TextStyle, unit: number): TextLayout {
  needFont(s);
  const fontPx = Math.max(1, s.size * unit);
  const strokePx = s.stroke * unit;
  const lines = displayText(s).split('\n');
  measureCtx.font = fontString(s, fontPx);
  measureCtx.letterSpacing = `${(s.spacing / 100) * fontPx}px`;
  const lineW = lines.map((l) => measureCtx.measureText(l || ' ').width);
  const textW = Math.max(...lineW);
  const lineH = fontPx * lineHeightOf(s);
  const over = overhang(lines, lineW, lineH, fontPx);
  const glow = glowBlur(s, fontPx);
  const edge = strokePx + num(s.outline2?.width, 0) * unit + (num(s.depth?.size, 0) / 100) * fontPx;
  const reach = Math.max(edge, shadowExtent(s, fontPx), glow > 0 ? glow + strokePx : 0);
  // Karaoke pop / box reach a little past the letters.
  // A popped word also pushes its line apart by 8% of its width on each side.
  const popPush = s.highlight?.mode === 'pop'
    ? 0.08 * Math.max(0, ...lines.flatMap((l) => l.split(/\s+/)).map((w) => measureCtx.measureText(w).width)) : 0;
  const hlReach = s.highlight?.mode === 'pop' || s.highlight?.mode === 'box' ? fontPx * 0.16 + popPush : 0;
  const pad = s.background ? Math.max(fontPx * bgPadOf(s), hlReach) : reach + Math.max(fontPx * 0.06, over) + hlReach;
  const margin = s.background
    ? Math.max(0, Math.max(edge, glow > 0 ? glow + strokePx : 0) + Math.max(fontPx * 0.06, over) - pad, shadowExtent(s, fontPx))
    : 0;
  const words = lines.reduce((n, l) => n + (l.match(/\S+/g)?.length ?? 0), 0);
  const base = { lines, fontPx, lineH, pad, strokePx, margin, lineW, words };

  const curve = num(s.curve, 0);
  if (Math.abs(curve) < 0.5) {
    return {
      ...base, glyphs: null, arc: null,
      w: Math.ceil(textW + pad * 2 + margin * 2),
      h: Math.ceil(lineH * lines.length + pad * 2 + margin * 2),
    };
  }

  // Curved: lay every character on concentric arcs around a center below (arch) or above (smile).
  const dir: 1 | -1 = curve > 0 ? 1 : -1;
  const n = lines.length;
  const theta = Math.max(0.02, (Math.abs(curve) / 100) * MAX_ARC);
  const R = Math.max(textW / theta, (n / 2) * lineH + fontPx * 0.8);
  const glyphs: Glyph[] = [];
  const arcs: { r: number; a0: number; a1: number }[] = [];
  const half = fontPx * 0.6;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const extend = (x: number, y: number) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  // Position on line radius r at arc length sArc from the top (dir 1) or bottom (dir -1) of the circle.
  const at = (r: number, phi: number) => ({ x: r * Math.sin(phi), y: dir > 0 ? -r * Math.cos(phi) : r * Math.cos(phi) });
  let word = -1, idx = 0;
  lines.forEach((line, li) => {
    const r = R - dir * (li - (n - 1) / 2) * lineH;
    const w = lineW[li];
    const offset = s.align === 'left' ? -textW / 2 : s.align === 'right' ? textW / 2 - w : -w / 2;
    let prev = 0;
    let inWord = false;
    const chars = graphemes(line);
    let acc = '';
    for (const ch of chars) {
      acc += ch;
      const adv = measureCtx.measureText(acc).width;
      const cw = adv - prev;
      const space = /^\s+$/.test(ch);
      if (!space && !inWord) word++;
      inWord = !space;
      const phi = (offset + prev + cw / 2) / r;
      const p = at(r, phi);
      const rot = dir * phi;
      if (!space) {
        glyphs.push({ ch, x: p.x, y: p.y, rot, line: li, word, i: idx });
        // Corners of the character cell, rotated.
        const c = Math.cos(rot), sn = Math.sin(rot);
        for (const [ux, uy] of [[-cw / 2, -half], [cw / 2, -half], [-cw / 2, half], [cw / 2, half]]) extend(p.x + ux * c - uy * sn, p.y + ux * sn + uy * c);
      }
      idx++;
      prev = adv;
    }
    const a = (phi: number) => (dir > 0 ? phi - Math.PI / 2 : Math.PI / 2 - phi);
    arcs.push({ r, a0: a(offset / r), a1: a((offset + w) / r) });
    if (s.underline) {
      const ru = r - dir * fontPx * 0.36;
      for (let k = 0; k <= 8; k++) { const q = at(ru, (offset + (w * k) / 8) / r); extend(q.x, q.y); }
    }
  });
  if (!glyphs.length) extend(0, 0);
  const ox = pad + margin - minX, oy = pad + margin - minY;
  for (const g of glyphs) { g.x += ox; g.y += oy; }
  return {
    ...base,
    glyphs,
    arc: { cx: ox, cy: oy, dir, lines: arcs },
    w: Math.ceil(maxX - minX + pad * 2 + margin * 2),
    h: Math.ceil(maxY - minY + pad * 2 + margin * 2),
  };
}

/** Index of the word being spoken at `local` seconds into the clip, or -1. */
export function activeWordAt(s: TextStyle, local: number): number {
  const words = s.highlight?.words;
  if (!words?.length) return -1;
  for (let i = 0; i < words.length; i++) if (local >= words[i].t0 && local < words[i].t1) return i;
  // Box, pop, fill and dim hold the last spoken word through short pauses (no flicker).
  const mode = s.highlight?.mode ?? 'color';
  if (mode !== 'color') { for (let i = words.length - 1; i >= 0; i--) if (local >= words[i].t0) return i; }
  return -1;
}

/** '#rrggbb' (55% shadow) or '#rrggbbaa' as rgba(). */
export function shadowRGBA(hex: string | undefined): string {
  const h = (hex || '#000000').replace('#', '');
  const full = h.length === 3 || h.length === 4 ? h.split('').map((c) => c + c).join('') : h;
  const v = (i: number) => parseInt(full.slice(i, i + 2), 16) || 0;
  const a = full.length >= 8 ? Math.round((v(6) / 255) * 1000) / 1000 : 0.55;
  return `rgba(${v(0)},${v(2)},${v(4)},${a})`;
}

interface Piece { line: number; t: string; x: number; y: number; rot: number; align: CanvasTextAlign; a: number; dy: number; word: number; /** Grow around the piece's center (karaoke pop). */ sc?: number; w?: number }

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const outCubic = (x: number) => 1 - Math.pow(1 - x, 3);

/** Left edge of a straight line. */
function lineStart(s: TextStyle, L: TextLayout, i: number) {
  const inner = L.margin + L.pad;
  return s.align === 'left' ? inner : s.align === 'right' ? L.w - inner - L.lineW[i] : L.w / 2 - L.lineW[i] / 2;
}

/** The text split into the pieces we draw: whole lines, words or characters. */
function pieces(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, split: 'lines' | 'words' | 'chars'): Piece[] {
  const out: Piece[] = [];
  if (L.glyphs) {
    for (const g of L.glyphs) out.push({ line: g.line, t: g.ch, x: g.x, y: g.y, rot: g.rot, align: 'center', a: 1, dy: 0, word: g.word });
    return out;
  }
  const yOf = (i: number) => L.margin + L.pad + L.lineH * (i + 0.5);
  if (split === 'lines') {
    const x = s.align === 'left' ? L.margin + L.pad : s.align === 'right' ? L.w - L.margin - L.pad : L.w / 2;
    L.lines.forEach((line, i) => out.push({ line: i, t: line, x, y: yOf(i), rot: 0, align: s.align, a: 1, dy: 0, word: -1 }));
    return out;
  }
  let word = 0;
  L.lines.forEach((line, i) => {
    const x0 = lineStart(s, L, i), y = yOf(i);
    if (split === 'words') {
      for (const m of line.matchAll(/\S+/g)) {
        const x = x0 + (m.index ? ctx.measureText(line.slice(0, m.index)).width : 0);
        out.push({ line: i, t: m[0], x, y, rot: 0, align: 'left', a: 1, dy: 0, word: word++ });
      }
      return;
    }
    let acc = '', inWord = false;
    for (const ch of graphemes(line)) {
      const x = x0 + (acc ? ctx.measureText(acc).width : 0);
      acc += ch;
      const space = /^\s+$/.test(ch);
      if (space) { if (inWord) word++; inWord = false; continue; }
      inWord = true;
      out.push({ line: i, t: ch, x, y, rot: 0, align: 'left', a: 1, dy: 0, word });
    }
    if (inWord) word++;
  });
  return out;
}

/** Fade / move pieces for a reveal animation. */
function applyReveal(ps: Piece[], L: TextLayout, reveal: number, style: RevealStyle) {
  if (style === 'words') {
    const W = Math.max(1, L.words);
    for (const p of ps) {
      const a = clamp01((reveal * W - p.word) * 2.5);
      p.a = a;
      p.dy = (1 - outCubic(a)) * L.fontPx * 0.2;
    }
    return;
  }
  const N = ps.length;
  const spread = Math.max(1, Math.min(6, N * 0.5));
  ps.forEach((p, i) => {
    const a = clamp01((reveal * (N + spread) - i) / spread);
    p.a = a;
    if (style === 'rise') p.dy = (1 - outCubic(a)) * L.fontPx * 0.55;
  });
}

function put(ctx: CanvasRenderingContext2D, p: Piece, op: 'fill' | 'stroke') {
  if (p.sc && p.sc !== 1 && p.w && !p.rot) {
    ctx.save();
    ctx.translate(p.x + p.w / 2, p.y + p.dy);
    ctx.scale(p.sc, p.sc);
    ctx.textAlign = 'left';
    if (op === 'fill') ctx.fillText(p.t, -p.w / 2, 0); else ctx.strokeText(p.t, -p.w / 2, 0);
    ctx.restore();
    return;
  }
  ctx.textAlign = p.align;
  if (p.rot) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    if (op === 'fill') ctx.fillText(p.t, 0, p.dy); else ctx.strokeText(p.t, 0, p.dy);
    ctx.restore();
  } else if (op === 'fill') ctx.fillText(p.t, p.x, p.y + p.dy);
  else ctx.strokeText(p.t, p.x, p.y + p.dy);
}

/** The letters' own color: plain, or a gradient over their line, in the coordinates `put` draws the piece in. */
function letterFill(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, p: Piece): string | CanvasGradient {
  if (!s.gradient) return s.color;
  let cx = lineStart(s, L, p.line) + L.lineW[p.line] / 2, cy = p.y + p.dy, w = L.lineW[p.line];
  if (L.glyphs) { w = L.fontPx * 0.7; cx = p.rot ? 0 : p.x; cy = p.rot ? p.dy : p.y + p.dy; }
  else if (p.sc && p.sc !== 1 && p.w) { cx -= p.x + p.w / 2; cy = 0; }
  const a = (s.gradient.angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
  const r = (Math.abs(dx) * w + Math.abs(dy) * L.fontPx * 0.74) / 2;
  const g = ctx.createLinearGradient(cx - dx * r, cy - dy * r, cx + dx * r, cy + dy * r);
  g.addColorStop(0, s.color);
  g.addColorStop(1, s.gradient.color);
  return g;
}

/** What lies under the letters and their outline: the block they stand on and the second outline. True if anything was drawn. */
function drawUnder(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, k: number, ps: Piece[], setShadow: (() => void) | null): boolean {
  const size = (num(s.depth?.size, 0) / 100) * L.fontPx, outer = outerStroke(s, L), second = outer > L.strokePx + 1e-6;
  if (size <= 0 && !second) return false;
  if (setShadow) setShadow();
  if (size > 0) {
    const a = (s.depth!.angle * Math.PI) / 180;
    const steps = Math.min(60, Math.max(1, Math.ceil(size * k)));
    ctx.fillStyle = ctx.strokeStyle = s.depth!.color;
    ctx.lineWidth = outer * 2;
    for (let n = steps; n >= 1; n--) {
      ctx.save();
      ctx.translate((Math.cos(a) * size * n) / steps, (Math.sin(a) * size * n) / steps);
      for (const p of ps) {
        ctx.globalAlpha = p.a;
        if (outer > 0) put(ctx, p, 'stroke');
        put(ctx, p, 'fill');
      }
      ctx.restore();
      ctx.shadowColor = 'transparent'; // only the far end casts the shadow
    }
  }
  if (second) {
    ctx.strokeStyle = s.outline2!.color;
    ctx.lineWidth = outer * 2;
    for (const p of ps) { ctx.globalAlpha = p.a; put(ctx, p, 'stroke'); }
  }
  ctx.shadowColor = 'transparent';
  ctx.globalAlpha = 1;
  return true;
}

/** The background: one box, or one per line of text joined into a single shape. */
function boxPath(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, inset = 0) {
  const m = L.margin, r = Math.max(0, L.fontPx * bgRadiusOf(s) - inset);
  ctx.beginPath();
  if (s.bgMode !== 'lines' || L.glyphs) { ctx.roundRect(m + inset, m + inset, L.w - (m + inset) * 2, L.h - (m + inset) * 2, r); return; }
  const over = L.pad * 0.45;
  L.lines.forEach((line, i) => {
    if (!line.trim()) return;
    ctx.roundRect(lineStart(s, L, i) - L.pad + inset, m + L.pad + L.lineH * i - over + inset, L.lineW[i] + (L.pad - inset) * 2, L.lineH + (over - inset) * 2, r);
  });
}

/** Draw the text block with its top-left at (0,0), `k` device px per canvas px. */
export function drawText(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, k: number, opts: TextDrawOpts = {}) {
  ctx.save();
  ctx.scale(k, k);
  const setShadow = () => {
    const d = L.fontPx * shadowDistOf(s);
    const ang = (num(s.shadowAngle, 90) * Math.PI) / 180;
    const ox = Math.cos(ang) * d, oy = Math.sin(ang) * d;
    ctx.shadowColor = shadowRGBA(s.shadowColor);
    ctx.shadowBlur = L.fontPx * shadowBlurOf(s) * k;
    ctx.shadowOffsetX = Math.abs(ox) < 1e-9 ? 0 : ox * k;
    ctx.shadowOffsetY = Math.abs(oy) < 1e-9 ? 0 : oy * k;
  };
  if (s.background) {
    // With a background box the box casts the shadow, not the letters.
    if (s.shadow) setShadow();
    ctx.globalAlpha = s.bgOpacity / 100;
    ctx.fillStyle = s.bgColor;
    boxPath(ctx, s, L);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.shadowColor = 'transparent';
    if (s.bgLine?.width) {
      const w = pxOf(s, L, s.bgLine.width);
      boxPath(ctx, s, L, w / 2);
      ctx.strokeStyle = s.bgLine.color;
      ctx.lineWidth = w;
      ctx.stroke();
    }
  }
  ctx.font = fontString(s, L.fontPx);
  ctx.letterSpacing = `${(s.spacing / 100) * L.fontPx}px`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = s.align;
  ctx.lineJoin = 'round';

  const fillA = clamp01(num(s.opacity, 100) / 100);
  const hlColor = s.highlight?.color;
  const active = hlColor && (opts.activeWord ?? -1) >= 0 ? opts.activeWord! : -1;
  const reveal = opts.reveal ?? 1;
  const revealStyle = reveal < 1 && opts.revealStyle && opts.revealStyle !== 'chars' ? opts.revealStyle : null;
  const split = revealStyle === 'rise' || revealStyle === 'fade' ? 'chars' : revealStyle === 'words' || active >= 0 ? 'words' : 'lines';
  const ps = pieces(ctx, s, L, split);
  if (revealStyle) applyReveal(ps, L, reveal, revealStyle);
  const visible = ps.filter((p) => p.a > 0.001);

  let doShadow = s.shadow && !s.background;

  // Outer glow: only the shadow of copies drawn off to the side lands on the canvas.
  const glow = glowBlur(s, L.fontPx);
  if (glow > 0) {
    const off = L.w + L.h + 1000;
    ctx.save();
    ctx.translate(-off, 0);
    ctx.shadowColor = s.glowColor || '#ffffff';
    ctx.shadowBlur = glow * k;
    ctx.shadowOffsetX = off * k;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = ctx.strokeStyle = s.glowColor || '#ffffff';
    ctx.lineWidth = L.strokePx * 2;
    const passes = s.glow > 66 ? 3 : 2;
    for (let n = 0; n < passes; n++) {
      for (const p of visible) {
        ctx.globalAlpha = p.a;
        if (L.strokePx > 0) put(ctx, p, 'stroke');
        put(ctx, p, 'fill');
      }
    }
    ctx.restore();
  }

  // The popped word of a karaoke line is placed below, so its pieces go down then.
  const popping = active >= 0 && s.highlight?.mode === 'pop' && !L.glyphs;
  const under = () => { if (drawUnder(ctx, s, L, k, visible, doShadow ? setShadow : null)) doShadow = false; };
  if (!popping) under();

  if (split === 'lines' && !L.glyphs) {
    // Line by line, as the text has always been drawn.
    for (const p of visible) {
      if (doShadow) setShadow();
      if (L.strokePx > 0) {
        ctx.strokeStyle = s.strokeColor;
        ctx.lineWidth = L.strokePx * 2;
        put(ctx, p, 'stroke');
        ctx.shadowColor = 'transparent';
      }
      ctx.fillStyle = letterFill(ctx, s, L, p);
      ctx.globalAlpha = fillA;
      put(ctx, p, 'fill');
      ctx.globalAlpha = 1;
      ctx.shadowColor = 'transparent';
    }
  } else {
    // Karaoke modes (see HighlightMode).
    const mode = active >= 0 ? s.highlight?.mode ?? 'color' : 'color';
    const said = (p: Piece) => p.word >= 0 && p.word <= active;
    if (active >= 0 && (mode === 'pop' || mode === 'box') && !L.glyphs) {
      for (const p of visible) if (p.word === active) p.w = ctx.measureText(p.t).width;
    }
    if (mode === 'pop') {
      const POP = 1.16;
      const hot = visible.filter((p) => p.word === active && p.w);
      for (const p of hot) p.sc = POP;
      // Push the rest of that line apart so the bigger word keeps its spaces.
      if (hot.length) {
        const y = hot[0].y, x0 = Math.min(...hot.map((p) => p.x)), x1 = Math.max(...hot.map((p) => p.x + p.w!));
        const ext = ((POP - 1) * (x1 - x0)) / 2;
        for (const p of visible) {
          if (Math.abs(p.y - y) > 1 || p.word === active) continue;
          p.x += p.word < active ? -ext : ext;
        }
      }
    }
    if (mode === 'dim') for (const p of visible) if (!said(p)) p.a *= 0.42;
    if (mode === 'box' && !L.glyphs) {
      for (const p of visible) {
        if (p.word !== active || !p.w) continue;
        const padX = L.fontPx * 0.1, h = L.fontPx * 1.16;
        ctx.save();
        ctx.globalAlpha = p.a;
        ctx.fillStyle = hlColor!;
        ctx.beginPath();
        ctx.roundRect(p.x - padX, p.y + p.dy - h / 2, p.w - (s.spacing / 100) * L.fontPx + padX * 2, h, L.fontPx * 0.22);
        ctx.fill();
        ctx.restore();
      }
    }
    if (popping) under();
    const wordColor = (p: Piece) => {
      if (active < 0) return s.color;
      if (mode === 'box') return p.word === active ? s.highlight?.textColor || s.color : s.color;
      if (mode === 'fill') return said(p) ? hlColor! : s.color;
      if (mode === 'dim') return p.word === active ? hlColor! : s.color;
      return p.word === active ? hlColor! : s.color;
    };
    // Pieces overlap: every outline first, then every fill.
    if (L.strokePx > 0) {
      ctx.strokeStyle = s.strokeColor;
      ctx.lineWidth = L.strokePx * 2;
      for (const p of visible) {
        if (doShadow) setShadow();
        ctx.globalAlpha = p.a;
        put(ctx, p, 'stroke');
        ctx.shadowColor = 'transparent';
      }
    }
    for (const p of visible) {
      if (doShadow && L.strokePx <= 0) setShadow();
      const own = wordColor(p);
      ctx.fillStyle = own === s.color ? letterFill(ctx, s, L, p) : own;
      ctx.globalAlpha = fillA * p.a;
      put(ctx, p, 'fill');
      ctx.shadowColor = 'transparent';
    }
    ctx.globalAlpha = 1;
  }

  if (s.underline) drawUnderline(ctx, s, L, k, fillA * (revealStyle ? reveal : 1), doShadow ? setShadow : null);
  ctx.restore();
}

function drawUnderline(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, k: number, alpha: number, setShadow: (() => void) | null) {
  const th = Math.max(1 / k, L.fontPx * 0.06);
  const trail = (s.spacing / 100) * L.fontPx; // letter spacing after the last character
  const draw = (stroke: boolean) => {
    if (L.arc) {
      const { cx, cy, dir } = L.arc;
      L.arc.lines.forEach((a) => {
        ctx.beginPath();
        ctx.arc(cx, cy, a.r - dir * L.fontPx * 0.36, a.a0, a.a1, dir < 0);
        ctx.lineWidth = th + (stroke ? L.strokePx * 2 : 0);
        ctx.strokeStyle = stroke ? s.strokeColor : s.color;
        ctx.lineCap = 'butt';
        ctx.stroke();
      });
      return;
    }
    L.lines.forEach((_, i) => {
      const x0 = lineStart(s, L, i);
      const w = Math.max(0, L.lineW[i] - trail);
      const y = L.margin + L.pad + L.lineH * (i + 0.5) + L.fontPx * 0.36;
      if (stroke) {
        ctx.strokeStyle = s.strokeColor;
        ctx.lineWidth = L.strokePx * 2;
        ctx.strokeRect(x0, y - th / 2, w, th);
      } else {
        ctx.fillStyle = s.color;
        ctx.fillRect(x0, y - th / 2, w, th);
      }
    });
  };
  ctx.save();
  ctx.globalAlpha = alpha;
  if (setShadow) setShadow();
  if (L.strokePx > 0) { draw(true); ctx.shadowColor = 'transparent'; }
  draw(false);
  ctx.restore();
}

/** The text block as its own canvas, `k` device px per canvas px. */
export function renderTextCanvas(s: TextStyle, canvas: Pick<Canvas, 'w' | 'h'>, k: number, opts?: TextDrawOpts): HTMLCanvasElement {
  const L = textLayout(s, canvas);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(L.w * k));
  c.height = Math.max(1, Math.ceil(L.h * k));
  drawText(c.getContext('2d')!, s, L, k, opts);
  return c;
}

/** Uncropped natural size of a clip's picture: media pixels, the text block, or a sticker, in canvas px. */
export function rawSourceSize(c: Clip, canvas: Canvas, media: MediaItem[]): { w: number; h: number } {
  if (c.kind === 'text' && c.text) {
    const L = textLayout(c.text, canvas);
    return { w: L.w, h: L.h };
  }
  if (c.kind === 'sticker') {
    const shape = c.sticker ? shapeSize(c.sticker, canvas) : null;
    if (shape) return shape;
    const s = Math.min(canvas.w, canvas.h) * 0.3;
    return { w: s, h: s };
  }
  // Drawn on the whole canvas: a generated picture, a 3D model, a compound clip.
  if (c.kind === 'shader' || c.kind === 'model' || c.kind === 'compound') return { w: canvas.w, h: canvas.h };
  const m = media.find((i) => i.name === c.media);
  return m && m.width ? { w: m.width, h: m.height } : { w: canvas.w, h: canvas.h };
}

/** Natural size after the clip's crop. */
export function sourceSize(c: Clip, canvas: Canvas, media: MediaItem[]): { w: number; h: number } {
  const { w, h } = rawSourceSize(c, canvas, media);
  const cr = c.crop;
  if (!cr || (c.kind !== 'video' && c.kind !== 'image')) return { w, h };
  return { w: Math.max(1, w * (1 - cr.l - cr.r)), h: Math.max(1, h * (1 - cr.t - cr.b)) };
}

export function clipBox(c: Clip, canvas: Canvas, media: MediaItem[]): Box {
  const { w, h } = sourceSize(c, canvas, media);
  return layerBox(c, canvas, w, h);
}
