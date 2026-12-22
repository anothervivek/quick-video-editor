// Text layers and layer geometry. The preview texture, the on-canvas handles
// and the exported PNGs all come from these functions, so they line up.

import type { MediaItem } from './api';
import { Box, Canvas, Clip, TextStyle, layerBox } from './project';

export const FONTS = [
  { label: 'SF Pro', value: '-apple-system, "SF Pro Display", "Helvetica Neue", sans-serif' },
  { label: 'Helvetica Neue', value: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { label: 'Avenir Next', value: '"Avenir Next", Avenir, sans-serif' },
  { label: 'Futura', value: 'Futura, "Trebuchet MS", sans-serif' },
  { label: 'Gill Sans', value: '"Gill Sans", "Gill Sans MT", sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Didot', value: 'Didot, "Bodoni 72", serif' },
  { label: 'Baskerville', value: 'Baskerville, "Times New Roman", serif' },
  { label: 'American Typewriter', value: '"American Typewriter", "Courier New", serif' },
  { label: 'SF Mono', value: '"SF Mono", Menlo, monospace' },
  { label: 'Impact', value: 'Impact, "Arial Black", sans-serif' },
  { label: 'Marker Felt', value: '"Marker Felt", "Comic Sans MS", cursive' },
  { label: 'Snell Roundhand', value: '"Snell Roundhand", "Apple Chancery", cursive' },
];

export interface TextLayout {
  w: number; // canvas px
  h: number;
  lines: string[];
  fontPx: number;
  lineH: number;
  pad: number;
  strokePx: number;
}

const measureCtx = document.createElement('canvas').getContext('2d')!;

const fontString = (s: TextStyle, px: number) => `${s.italic ? 'italic ' : ''}${s.bold ? 700 : 400} ${px}px ${s.font}`;

/** Text size in canvas px. Font size is defined on a 1080p short side. */
export function textLayout(s: TextStyle, canvas: Canvas): TextLayout {
  const unit = Math.min(canvas.w, canvas.h) / 1080;
  const fontPx = Math.max(1, s.size * unit);
  const strokePx = s.stroke * unit;
  const lines = (s.content || ' ').split('\n');
  measureCtx.font = fontString(s, fontPx);
  measureCtx.letterSpacing = `${(s.spacing / 100) * fontPx}px`;
  const textW = Math.max(...lines.map((l) => measureCtx.measureText(l || ' ').width));
  const lineH = fontPx * 1.22;
  const pad = s.background ? fontPx * 0.38 : Math.max(strokePx, s.shadow ? fontPx * 0.12 : 0) + fontPx * 0.06;
  return { w: Math.ceil(textW + pad * 2), h: Math.ceil(lineH * lines.length + pad * 2), lines, fontPx, lineH, pad, strokePx };
}

/** Draw the text block with its top-left at (0,0), `k` device px per canvas px. */
export function drawText(ctx: CanvasRenderingContext2D, s: TextStyle, L: TextLayout, k: number) {
  ctx.save();
  ctx.scale(k, k);
  if (s.background) {
    ctx.globalAlpha = s.bgOpacity / 100;
    ctx.fillStyle = s.bgColor;
    ctx.beginPath();
    ctx.roundRect(0, 0, L.w, L.h, L.fontPx * 0.22);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.font = fontString(s, L.fontPx);
  ctx.letterSpacing = `${(s.spacing / 100) * L.fontPx}px`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = s.align;
  ctx.lineJoin = 'round';
  const x = s.align === 'left' ? L.pad : s.align === 'right' ? L.w - L.pad : L.w / 2;
  L.lines.forEach((line, i) => {
    const y = L.pad + L.lineH * (i + 0.5);
    if (s.shadow && !s.background) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = L.fontPx * 0.12 * k;
      ctx.shadowOffsetY = L.fontPx * 0.04 * k;
    }
    if (L.strokePx > 0) {
      ctx.strokeStyle = s.strokeColor;
      ctx.lineWidth = L.strokePx * 2;
      ctx.strokeText(line, x, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = s.color;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
}

/** The text block as its own canvas, `k` device px per canvas px. */
export function renderTextCanvas(s: TextStyle, canvas: Canvas, k: number): HTMLCanvasElement {
  const L = textLayout(s, canvas);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(L.w * k));
  c.height = Math.max(1, Math.ceil(L.h * k));
  drawText(c.getContext('2d')!, s, L, k);
  return c;
}

/** Uncropped natural size of a clip's picture: media pixels, the text block, or a sticker, in canvas px. */
export function rawSourceSize(c: Clip, canvas: Canvas, media: MediaItem[]): { w: number; h: number } {
  if (c.kind === 'text' && c.text) {
    const L = textLayout(c.text, canvas);
    return { w: L.w, h: L.h };
  }
  if (c.kind === 'sticker') {
    const s = Math.min(canvas.w, canvas.h) * 0.3;
    return { w: s, h: s };
  }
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
