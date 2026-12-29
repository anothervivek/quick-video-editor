// Text looks (one-click styles) and title templates. All ours: names, colors
// and combinations. A look is a partial TextStyle plus a default animation;
// a title is one or more text clips with their own words and placement.

import { ClipAnim, DEFAULT_TEXT, HighlightMode, TextStyle } from './project';
import { fontByLabel } from './layout';
import { fontValue } from './fonts';
import { PACK, TREATMENTS } from './text-style-pack';

export interface TextLook {
  id: string;
  name: string;
  /** Words shown on the preview card and used for a new clip. */
  sample: string;
  style: Partial<TextStyle>;
  anim?: ClipAnim;
  group: string;
}

const f = fontByLabel;
const fadeIn = (dur = 0.4): ClipAnim => ({ in: { id: 'fade', dur } });
const inAnim = (id: string, dur = 0.5): ClipAnim => ({ in: { id, dur } });
const inOut = (id: string, out: string, dur = 0.5): ClipAnim => ({ in: { id, dur }, out: { id: out, dur: 0.35 } });

/** Visual fields a look may change. Content, size, alignment and karaoke timing stay with the clip. */
const NO_SHADOW = { shadow: false };
const HARD = (color: string, dist = 8, angle = 90) => ({ shadow: true, shadowColor: color, shadowBlur: 0, shadowDist: dist, shadowAngle: angle });

const CLASSIC: TextLook[] = [
  // Basic
  { id: 'clean', name: 'Clean', group: 'basic', sample: 'Clean', style: { font: f('SF Pro'), bold: true }, anim: fadeIn() },
  { id: 'soft-shadow', name: 'Soft shadow', group: 'basic', sample: 'Soft', style: { font: f('Avenir Next'), bold: true, shadowBlur: 36, shadowDist: 10, shadowColor: '#000000b3' }, anim: inAnim('rise', 0.6) },
  { id: 'headline', name: 'Headline', group: 'basic', sample: 'HEADLINE', style: { font: f('Avenir Next Condensed'), bold: true, caps: 'upper', spacing: 3, size: 110 }, anim: inAnim('letters-rise', 0.7) },
  { id: 'elegant', name: 'Elegant', group: 'basic', sample: 'Elegant', style: { font: f('Didot'), bold: false, italic: true, spacing: 4, shadowColor: '#000000a6', shadowBlur: 22, shadowDist: 3 }, anim: inAnim('letters-fade', 1) },
  { id: 'wide', name: 'Wide spaced', group: 'basic', sample: 'WIDE', style: { font: f('Futura'), bold: true, caps: 'upper', spacing: 45, size: 60, shadowColor: '#000000a6', shadowBlur: 22, shadowDist: 3 }, anim: inAnim('letters-fade', 0.9) },
  { id: 'underlined', name: 'Underlined', group: 'basic', sample: 'Notes', style: { font: f('New York'), bold: true, underline: true }, anim: inAnim('wipe', 0.6) },
  { id: 'typed', name: 'Typed', group: 'basic', sample: 'typed...', style: { font: f('American Typewriter'), bold: true, color: '#f4f1e8', shadowColor: '#000000b3', shadowBlur: 14, shadowDist: 3 }, anim: inAnim('typewriter', 1.2) },

  // Bold
  { id: 'bold-outline', name: 'Bold outline', group: 'bold', sample: 'BOLD', style: { font: f('Impact'), bold: false, stroke: 6, strokeColor: '#000000', ...NO_SHADOW }, anim: inAnim('pop', 0.4) },
  { id: 'chunky', name: 'Chunky', group: 'bold', sample: 'Chunky', style: { font: f('Arial Rounded'), bold: true, color: '#ffd60a', stroke: 8, strokeColor: '#111111', ...HARD('#111111ff', 9) }, anim: inAnim('bounce', 0.7) },
  { id: 'hollow', name: 'Hollow', group: 'bold', sample: 'HOLLOW', style: { font: f('Impact'), bold: false, opacity: 0, stroke: 3, strokeColor: '#ffffff', ...NO_SHADOW, spacing: 4 }, anim: inAnim('zoom-out', 0.6) },
  { id: 'pop-shadow', name: 'Pop shadow', group: 'bold', sample: 'POP', style: { font: f('Arial Black'), bold: false, caps: 'upper', ...HARD('#ff3b6bff', 10, 135) }, anim: inAnim('slide-up', 0.5) },
  { id: 'comic', name: 'Comic', group: 'bold', sample: 'WOW!', style: { font: f('Chalkboard'), bold: true, caps: 'upper', color: '#ffe14d', stroke: 7, strokeColor: '#1b1b1b', ...HARD('#1b1b1bff', 12, 120) }, anim: inAnim('pop', 0.45) },
  { id: 'bubble', name: 'Bubble', group: 'bold', sample: 'bubble', style: { font: f('SF Pro Rounded'), bold: true, color: '#ffffff', stroke: 10, strokeColor: '#ff5fa2', ...HARD('#8c2357ff', 7) }, anim: inAnim('bounce', 0.8) },
  { id: 'retro', name: 'Retro', group: 'bold', sample: 'Retro', style: { font: f('Futura'), bold: true, italic: true, color: '#ffcc33', stroke: 3, strokeColor: '#d9480f', ...HARD('#5c1a00ff', 11, 135) }, anim: inAnim('slide-right', 0.5) },
  { id: 'stamp', name: 'Stamp', group: 'bold', sample: 'STAMP', style: { font: f('Rockwell'), bold: true, caps: 'upper', color: '#f2e6d0', spacing: 6, stroke: 2.5, strokeColor: '#2b1d14', ...HARD('#2b1d14e6', 6, 45) }, anim: inAnim('zoom-out', 0.35) },

  // Glow
  { id: 'neon', name: 'Neon', group: 'glow', sample: 'Neon', style: { font: f('Avenir Next'), bold: true, color: '#effcff', glow: 70, glowColor: '#22d3ee', ...NO_SHADOW }, anim: { in: { id: 'fade', dur: 0.4 }, loop: { id: 'flicker', speed: 0.5 } } },
  { id: 'neon-pink', name: 'Neon pink', group: 'glow', sample: 'Night', style: { font: f('SignPainter'), bold: false, size: 110, color: '#fff0fa', glow: 80, glowColor: '#ff2bd6', ...NO_SHADOW }, anim: inAnim('letters-fade', 0.8) },
  { id: 'synth', name: 'Synthwave', group: 'glow', sample: 'SYNTH', style: { font: f('Futura'), bold: true, italic: true, caps: 'upper', color: '#ff7ae9', stroke: 2, strokeColor: '#ffffff', glow: 45, glowColor: '#7b2ff7', ...NO_SHADOW }, anim: inAnim('slide-left', 0.5) },
  { id: 'fire', name: 'Fire', group: 'glow', sample: 'Fire', style: { font: f('Impact'), bold: false, color: '#fff3b0', stroke: 4, strokeColor: '#ff7a00', glow: 60, glowColor: '#ff3b00', ...NO_SHADOW }, anim: inAnim('zoom-in', 0.5) },
  { id: 'ice', name: 'Ice', group: 'glow', sample: 'Ice', style: { font: f('Avenir Next'), bold: true, color: '#e8f7ff', stroke: 2.5, strokeColor: '#5ac8fa', glow: 40, glowColor: '#5ac8fa', ...NO_SHADOW }, anim: inAnim('blur', 0.6) },
  { id: 'gold', name: 'Gold', group: 'glow', sample: 'Gold', style: { font: f('Didot'), bold: true, color: '#ffd970', stroke: 2.5, strokeColor: '#5a3a00', glow: 14, glowColor: '#ffcf6b', shadowColor: '#000000b3', shadowBlur: 16, shadowDist: 4 }, anim: inAnim('letters-fade', 0.8) },

  // Boxed
  { id: 'boxed', name: 'Boxed', group: 'boxed', sample: 'Boxed', style: { font: f('SF Pro'), bold: true, background: true, bgColor: '#000000', bgOpacity: 70, ...NO_SHADOW }, anim: inAnim('rise', 0.4) },
  { id: 'pill', name: 'Pill', group: 'boxed', sample: 'Pill', style: { font: f('SF Pro Rounded'), bold: true, color: '#111111', background: true, bgColor: '#ffffff', bgOpacity: 100, bgRadius: 100, bgPad: 42, ...NO_SHADOW }, anim: inAnim('pop', 0.4) },
  { id: 'sticker', name: 'Sticker', group: 'boxed', sample: 'sticker', style: { font: f('Arial Rounded'), bold: true, color: '#1d1d1f', background: true, bgColor: '#ffffff', bgOpacity: 100, bgRadius: 30, bgPad: 30, ...NO_SHADOW }, anim: { in: { id: 'pop', dur: 0.45 }, loop: { id: 'sway', speed: 0.5 } } },
  { id: 'highlighter', name: 'Highlighter', group: 'boxed', sample: 'Marked', style: { font: f('SF Pro'), bold: true, color: '#111111', background: true, bgColor: '#ffe14d', bgOpacity: 100, bgRadius: 6, bgPad: 22, ...NO_SHADOW }, anim: inAnim('wipe', 0.5) },
  { id: 'alert', name: 'Alert', group: 'boxed', sample: 'ALERT', style: { font: f('DIN Condensed'), bold: true, caps: 'upper', spacing: 4, color: '#ffffff', background: true, bgColor: '#e5322d', bgOpacity: 100, bgRadius: 4, bgPad: 30, ...NO_SHADOW }, anim: inAnim('slide-right', 0.4) },
  { id: 'frosted', name: 'Glass', group: 'boxed', sample: 'Glass', style: { font: f('Avenir Next'), bold: true, color: '#ffffff', background: true, bgColor: '#141a22', bgOpacity: 42, bgRadius: 45, bgPad: 40, shadowColor: '#00000066', shadowBlur: 10, shadowDist: 2 }, anim: fadeIn(0.5) },
  { id: 'label', name: 'Label', group: 'boxed', sample: 'LABEL', style: { font: f('SF Mono'), bold: true, caps: 'upper', spacing: 8, color: '#20d0da', background: true, bgColor: '#0b1f24', bgOpacity: 90, bgRadius: 10, bgPad: 30, ...NO_SHADOW }, anim: inAnim('typewriter', 0.8) },

  // Captions
  { id: 'karaoke', name: 'Karaoke', group: 'caption', sample: 'sing it loud', style: { font: f('SF Pro'), bold: true, caps: 'upper', size: 62, stroke: 6, strokeColor: '#000000', ...NO_SHADOW, highlight: { color: '#ffd60a' } }, anim: inAnim('pop', 0.25) },
  { id: 'karaoke-green', name: 'Spoken green', group: 'caption', sample: 'word by word', style: { font: f('Avenir Next'), bold: true, size: 56, background: true, bgColor: '#000000', bgOpacity: 55, bgRadius: 18, bgPad: 30, ...NO_SHADOW, highlight: { color: '#32d74b' } }, anim: fadeIn(0.2) },
  { id: 'caption-clean', name: 'Clean caption', group: 'caption', sample: 'Clean caption', style: { font: f('SF Pro'), bold: true, size: 52, shadowBlur: 20, shadowDist: 3, shadowColor: '#000000cc' } },
  { id: 'caption-word', name: 'Word pop', group: 'caption', sample: 'one word at a time', style: { font: f('Arial Rounded'), bold: true, size: 58, stroke: 5, strokeColor: '#111111', ...NO_SHADOW, highlight: { color: '#ff6bd6' } }, anim: inAnim('word-reveal', 0.8) },

  // Fancy
  { id: 'arc', name: 'Arc', group: 'fancy', sample: 'ON THE ROAD', style: { font: f('Futura'), bold: true, caps: 'upper', spacing: 6, color: '#ffd60a', stroke: 4, strokeColor: '#111111', curve: 45, ...NO_SHADOW }, anim: inAnim('pop', 0.5) },
  { id: 'smile', name: 'Smile', group: 'fancy', sample: 'have fun', style: { font: f('SF Pro Rounded'), bold: true, color: '#ffffff', curve: -24, glow: 20, glowColor: '#ffffff', shadowColor: '#00000080', shadowBlur: 16, shadowDist: 3 }, anim: inAnim('letters-rise', 0.7) },
  { id: 'script', name: 'Script', group: 'fancy', sample: 'Sunday', style: { font: f('Snell Roundhand'), bold: true, size: 110, shadowColor: '#000000a6', shadowBlur: 22, shadowDist: 3 }, anim: inAnim('wipe', 0.8) },
  { id: 'chalk', name: 'Chalk', group: 'fancy', sample: 'Lesson 1', style: { font: f('Chalkduster'), bold: false, color: '#f4f4ee', opacity: 94, shadowColor: '#000000a6', shadowBlur: 18, shadowDist: 2 }, anim: inAnim('typewriter', 1) },
];

const MODES: Record<string, HighlightMode> = { box: 'box', pop: 'pop', fill: 'fill', dim: 'dim' };

/** One line of the style pack as a look (the format is described in text-style-pack.ts). */
function packLook(row: string, group: string): TextLook {
  const [name, font, treatment, colors, sample, anim, extras = ''] = row.split('|');
  const p = colors.split(',');
  const style: Partial<TextStyle> = { font: fontValue(font), bold: false, color: '#' + p[0], ...TREATMENTS[treatment](p) };
  const hl: Partial<NonNullable<TextStyle['highlight']>> = {};
  for (const x of extras.split(' ').filter(Boolean)) {
    const [k, v] = x.split('=');
    if (k === 'caps') style.caps = 'upper';
    else if (k === 'lower') style.caps = 'lower';
    else if (k === 'b') style.bold = true;
    else if (k === 'i') style.italic = true;
    else if (k === 'sp') style.spacing = +v;
    else if (k === 'sz') style.size = +v;
    else if (k === 'cv') style.curve = +v;
    else if (k === 'r') style.bgRadius = +v;
    else if (k === 'hl') hl.color = '#' + v;
    else if (k === 'm') hl.mode = MODES[v];
    else if (k === 'ht') hl.textColor = '#' + v;
  }
  if (hl.color) style.highlight = hl as TextStyle['highlight'];
  const slow = /^(letters|wipe|typewriter|blur|rise-blur)/.test(anim);
  return {
    id: 'p-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, group, sample: sample.replace(/\\n/g, '\n').replace(/\\\\/g, '\\'), style,
    anim: { in: { id: anim, dur: group === 'spoken' ? 0.2 : slow ? 0.8 : 0.45 } },
  };
}

export const TEXT_LOOKS: TextLook[] = [...CLASSIC, ...PACK.flatMap((g) => g.rows.trim().split('\n').map((row) => packLook(row, g.id)))];

export const LOOK_GROUPS: { id: string; name: string }[] = [
  { id: 'basic', name: 'Basic' },
  { id: 'bold', name: 'Bold' },
  { id: 'glow', name: 'Glow' },
  { id: 'boxed', name: 'Boxed' },
  { id: 'caption', name: 'Captions' },
  { id: 'fancy', name: 'Fancy' },
  ...PACK.map((g) => ({ id: g.id, name: g.name })),
];

const byId = new Map(TEXT_LOOKS.map((l) => [l.id, l]));
export const lookById = (id: string | undefined) => (id === undefined ? undefined : byId.get(id));
/** Looks meant for spoken words sit low, like captions. */
const isCaption = (l: TextLook) => l.group === 'caption' || l.group === 'spoken';

/** Fields that belong to the words, not the look. */
const KEEP: (keyof TextStyle)[] = ['content', 'size', 'align'];

/**
 * Restyle text with a look: every visual field resets to the default and then
 * takes the look's value, so nothing from the previous look lingers. The words,
 * size, alignment and karaoke timing stay.
 */
export function applyLook(t: TextStyle, look: TextLook): TextStyle {
  const next: TextStyle = { ...DEFAULT_TEXT, ...look.style, preset: look.id };
  for (const k of KEEP) (next as unknown as Record<string, unknown>)[k] = t[k];
  const words = t.highlight?.words;
  next.highlight = look.style.highlight ? { ...look.style.highlight, words } : t.highlight ? { ...t.highlight, words } : undefined;
  if (!next.highlight) delete next.highlight;
  return next;
}

/** A look's style for a new clip (the look's own size and sample words). */
export function lookStyle(look: TextLook, content = look.sample): TextStyle {
  return { ...DEFAULT_TEXT, ...look.style, content, preset: look.id };
}

/** Copy one text's look onto another, keeping that text's words and karaoke timing. */
export function copyLook(from: TextStyle, to: TextStyle): TextStyle {
  const words = to.highlight?.words;
  const next: TextStyle = { ...from, content: to.content };
  if (from.highlight) next.highlight = { ...from.highlight, words };
  else if (to.highlight) next.highlight = { ...to.highlight, words };
  else delete next.highlight;
  return next;
}

// ---------------------------------------------------------------- titles

export interface TitleClip {
  look: string;
  style?: Partial<TextStyle>;
  x?: number;
  y?: number;
  /** Seconds after the drop point. */
  at?: number;
  dur?: number;
  anim?: ClipAnim;
}

export interface TitleTemplate {
  id: string;
  name: string;
  clips: TitleClip[];
}

export const TITLES: TitleTemplate[] = [
  { id: 'lower-simple', name: 'Lower third', clips: [{ look: 'soft-shadow', style: { content: 'Alex Rivera\nFounder & Director', size: 46, align: 'left', lineHeight: 130 }, x: 0.26, y: 0.82, anim: inOut('slide-right', 'fade') }] },
  { id: 'lower-bar', name: 'Lower third bar', clips: [{ look: 'alert', style: { content: 'Sam Patel · Producer', size: 40, align: 'left', caps: 'none', bgColor: '#20d0da', color: '#00282b', spacing: 1 }, x: 0.24, y: 0.84, anim: inOut('wipe', 'wipe') }] },
  { id: 'lower-pill', name: 'Name tag', clips: [{ look: 'pill', style: { content: '@yourhandle', size: 42 }, x: 0.2, y: 0.86, anim: inOut('pop', 'zoom-in', 0.4) }] },
  { id: 'chapter', name: 'Chapter', clips: [{ look: 'wide', style: { content: 'CHAPTER ONE\nThe beginning', size: 64, caps: 'none', spacing: 24, lineHeight: 150 }, anim: inOut('letters-fade', 'fade', 1) }] },
  { id: 'quote', name: 'Quote card', clips: [{ look: 'frosted', style: { content: '“Small steps,\nevery single day.”\n— Your name', size: 60, italic: true, font: fontByLabel('New York'), lineHeight: 135, bgPad: 60, bgRadius: 30, bgColor: '#000000', bgOpacity: 45 }, anim: inOut('rise', 'fade', 0.7), dur: 4 }] },
  { id: 'big-news', name: 'Big announcement', clips: [{ look: 'pop-shadow', style: { content: 'BIG NEWS\nyou will want to see this', size: 120, lineHeight: 112 }, anim: inOut('zoom-out', 'fade', 0.5) }] },
  { id: 'location', name: 'Location', clips: [{ look: 'label', style: { content: '📍 Somewhere, Earth', caps: 'none', size: 40, spacing: 2 }, x: 0.22, y: 0.12, anim: inOut('typewriter', 'fade', 0.9) }] },
  { id: 'date', name: 'Date stamp', clips: [{ look: 'stamp', style: { content: 'DAY 01 · 23 DEC', size: 54, font: fontByLabel('Courier New'), color: '#ffb340' }, x: 0.78, y: 0.88, anim: inAnim('fade', 0.3) }] },
  { id: 'question', name: 'Question', clips: [{ look: 'chunky', style: { content: 'Did you know?', size: 96 }, y: 0.3, anim: inOut('bounce', 'zoom-in', 0.7) }] },
  { id: 'end', name: 'The end', clips: [{ look: 'script', style: { content: 'The End', size: 150 }, anim: inOut('letters-fade', 'fade', 1.2), dur: 4 }] },
  { id: 'thanks', name: 'Thanks for watching', clips: [{ look: 'clean', style: { content: 'Thanks for watching\nsee you in the next one', size: 70, lineHeight: 140 }, anim: inOut('word-reveal', 'fade', 1.2), dur: 4 }] },
  { id: 'countdown', name: 'Countdown 3 2 1', clips: ['3', '2', '1'].map((n, i) => ({ look: 'chunky', style: { content: n, size: 320 }, at: i, dur: 1, anim: inOut('pop', 'zoom-in', 0.3) })) },
  { id: 'ready-go', name: 'Ready? Go!', clips: [
    { look: 'headline', style: { content: 'Ready?', size: 140, caps: 'none' }, at: 0, dur: 1.2, anim: inAnim('pop', 0.3) },
    { look: 'fire', style: { content: 'GO!', size: 220 }, at: 1.2, dur: 1, anim: inOut('zoom-out', 'zoom-in', 0.3) },
  ] },
];

export const titleById = (id: string) => TITLES.find((t) => t.id === id);

/** Resolved clip spec for a title (full TextStyle, placement, timing). */
export interface TextClipSpec { text: TextStyle; x: number; y: number; at: number; dur: number; anim: ClipAnim }

export function titleClips(t: TitleTemplate, defaultDur: number): TextClipSpec[] {
  return t.clips.map((c) => {
    const look = lookById(c.look);
    const base = look ? lookStyle(look) : { ...DEFAULT_TEXT };
    return {
      text: { ...base, ...c.style },
      x: c.x ?? 0.5, y: c.y ?? 0.5, at: c.at ?? 0, dur: c.dur ?? defaultDur,
      anim: c.anim ?? look?.anim ?? {},
    };
  });
}

/** Clips to add for a look id or a title id (null if neither). */
export function textClipsFor(id: string, defaultDur: number): TextClipSpec[] | null {
  const look = lookById(id);
  if (look) return [{ text: lookStyle(look), x: 0.5, y: isCaption(look) ? 0.82 : 0.5, at: 0, dur: defaultDur, anim: look.anim ?? {} }];
  const title = titleById(id);
  return title ? titleClips(title, defaultDur) : null;
}
