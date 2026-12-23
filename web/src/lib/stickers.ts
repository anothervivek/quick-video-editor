// Built-in stickers. Emoji are drawn with the system emoji font; shapes are
// our own SVG. Each renders to a square canvas the compositor uses as a texture.

import { SHAPE_NAMES, parseShape, shapePixels, shapeSvg } from './shapes';

export interface StickerDef { id: string; name: string; category: string; emoji?: string; svg?: string; /** Raster size (default a square). */ px?: [number, number] }

function emojiSet(category: string, emoji: string[]): StickerDef[] {
  return emoji.map((e, i) => ({ id: `${category.toLowerCase()}-${i}`, name: e, category, emoji: e }));
}

const shape = (id: string, name: string, body: string, category = 'Shapes'): StickerDef => ({
  id: 'shape-' + id, name, category,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`,
});

// Our own art: simple flat shapes with a dark outline so they read on any footage.
const F = 'font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-weight="800" text-anchor="middle"';
const OUT = 'stroke="#111" stroke-width="3" stroke-linejoin="round"';
const art = (category: string) => (id: string, name: string, body: string) => shape(id, name, body, category);
const arrow = art('Arrows');
const callout = art('Callouts');
const badge = art('Badges');
const doodle = art('Doodles');
const mark = art('Emphasis');
const frame = art('Frames');

const OUR_ART: StickerDef[] = [
  // ---- Arrows
  arrow('arrow-down', 'Arrow down', `<path d="M38 8h24v46h18L50 92 20 54h18z" fill="#ffd60a" ${OUT}/>`),
  arrow('arrow-double', 'Double arrow', `<path d="M4 50l22-22v13h48V28l22 22-22 22V59H26v13z" fill="#fff" ${OUT}/>`),
  arrow('arrow-bent', 'Bent arrow', `<path d="M14 20h40a22 22 0 0 1 22 22v18h14L68 88 46 60h14V44a6 6 0 0 0-6-6H14z" fill="#20d0da" ${OUT}/>`),
  arrow('arrow-hand', 'Hand-drawn arrow', '<path d="M10 70c16-4 30-14 44-28 8-8 16-16 30-22" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path d="M70 14l16 6-8 15" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'),
  arrow('arrow-loop', 'Loop arrow', '<path d="M12 80c10-2 22-10 26-24 3-12-6-22-14-16-9 7 2 24 20 24 20 0 34-16 42-34" fill="none" stroke="#ffd60a" stroke-width="6" stroke-linecap="round"/><path d="M76 20l12 10-14 8" fill="none" stroke="#ffd60a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'),
  arrow('arrow-chevrons', 'Chevrons', `<path d="M6 28h14l18 22-18 22H6l18-22zM34 28h14l18 22-18 22H34l18-22zM62 28h14l18 22-18 22H62l18-22z" fill="#ff3b30" ${OUT}/>`),
  arrow('arrow-pointer', 'Pointer', `<path d="M24 10l56 40-26 6 16 30-12 6-16-30-18 18z" fill="#fff" ${OUT}/>`),
  arrow('arrow-swipe-up', 'Swipe up', '<path d="M50 88V24" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M28 44l22-22 22 22" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M34 62l16-16 16 16" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>'),

  // ---- Callouts
  callout('bubble-round', 'Round bubble', `<path d="M50 12c24 0 42 14 42 32S74 76 50 76c-5 0-10-1-14-2L16 88l6-18C12 63 8 54 8 44c0-18 18-32 42-32z" fill="#fff" ${OUT}/>`),
  callout('bubble-shout', 'Shout bubble', `<path d="M50 6l8 14 16-8 2 16 18 2-10 14 12 12-18 4 4 18-16-6-8 16-10-14-16 10-2-18-18-2 10-14L8 38l18-6-4-18 16 6z" fill="#ffd60a" ${OUT}/><text x="50" y="58" font-size="20" ${F} fill="#111">WOW</text>`),
  callout('label-omg', 'OMG', `<rect x="8" y="28" width="84" height="44" rx="22" fill="#ff2d55" ${OUT}/><text x="50" y="60" font-size="26" ${F} fill="#fff">OMG</text>`),
  callout('label-lol', 'LOL', `<rect x="10" y="28" width="80" height="44" rx="10" fill="#20d0da" ${OUT} transform="rotate(-6 50 50)"/><text x="50" y="61" font-size="28" ${F} fill="#111" transform="rotate(-6 50 50)">LOL</text>`),
  callout('label-wait', 'Wait for it', `<rect x="4" y="34" width="92" height="32" rx="16" fill="#111"/><text x="50" y="55.5" font-size="13" ${F} fill="#fff" textLength="74" lengthAdjust="spacingAndGlyphs">WAIT FOR IT…</text>`),
  callout('label-link', 'Link in bio', `<rect x="6" y="32" width="88" height="36" rx="18" fill="#fff" ${OUT}/><text x="50" y="55" font-size="12.5" ${F} fill="#111">LINK IN BIO</text>`),
  callout('label-before', 'Before', `<rect x="14" y="32" width="72" height="36" rx="6" fill="#111" opacity=".85"/><text x="50" y="56.5" font-size="17" ${F} fill="#fff" textLength="56" lengthAdjust="spacingAndGlyphs">BEFORE</text>`),
  callout('label-after', 'After', `<rect x="14" y="32" width="72" height="36" rx="6" fill="#20d0da"/><text x="50" y="56.5" font-size="17" ${F} fill="#00282b" textLength="50" lengthAdjust="spacingAndGlyphs">AFTER</text>`),
  callout('label-follow', 'Follow', `<rect x="8" y="30" width="84" height="40" rx="20" fill="#2f6bff"/><text x="50" y="55.5" font-size="14" ${F} fill="#fff">+ FOLLOW</text>`),

  // ---- Badges
  badge('check', 'Check', `<circle cx="50" cy="50" r="40" fill="#30d158" ${OUT}/><path d="M30 52l13 13 27-29" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`),
  badge('cross', 'Cross', `<circle cx="50" cy="50" r="40" fill="#ff3b30" ${OUT}/><path d="M34 34l32 32M66 34L34 66" stroke="#fff" stroke-width="9" stroke-linecap="round"/>`),
  badge('seal', 'Seal', `<path d="M50 4l9 9 12-4 3 12 12 3-4 12 9 9-9 9 4 12-12 3-3 12-12-4-9 9-9-9-12 4-3-12-12-3 4-12-9-9 9-9-4-12 12-3 3-12 12 4z" fill="#ffd60a" ${OUT}/><text x="50" y="47" font-size="13" ${F} fill="#111">TOP</text><text x="50" y="64" font-size="13" ${F} fill="#111">PICK</text>`),
  badge('live', 'Live', `<rect x="12" y="32" width="76" height="36" rx="8" fill="#ff2d55"/><circle cx="30" cy="50" r="6" fill="#fff"/><text x="60" y="58" font-size="20" ${F} fill="#fff">LIVE</text>`),
  badge('ribbon', 'Ribbon', `<path d="M30 56l-10 38 16-8 10 12 4-40zM70 56l10 38-16-8-10 12-4-40z" fill="#ff3b30" ${OUT}/><circle cx="50" cy="40" r="30" fill="#ffd60a" ${OUT}/><path d="M50 24l5 10 11 2-8 8 2 11-10-5-10 5 2-11-8-8 11-2z" fill="#fff"/>`),
  badge('rating', 'Five stars', `${[1, 20.5, 40, 59.5, 79].map((x) => `<path transform="translate(${x} 40) scale(.2)" d="M50 6l12.4 27.6 30 3.2-22.4 20.2 6.3 29.6L50 71.5 23.7 86.6 30 57 7.6 36.8l30-3.2z" fill="#ffd60a" stroke="#111" stroke-width="10" stroke-linejoin="round"/>`).join('')}`),
  badge('percent', '100%', `<circle cx="50" cy="50" r="42" fill="none" stroke="#ff3b30" stroke-width="6" stroke-dasharray="4 3"/><circle cx="50" cy="50" r="34" fill="none" stroke="#ff3b30" stroke-width="3"/><text x="50" y="58.5" font-size="22" ${F} fill="#ff3b30" textLength="50" lengthAdjust="spacingAndGlyphs" transform="rotate(-12 50 50)">100%</text>`),
  badge('limited', 'Limited', `<path d="M6 36h88l-8 14 8 14H6l8-14z" fill="#111"/><text x="50" y="56" font-size="15" ${F} fill="#ffd60a">LIMITED</text>`),

  // ---- Doodles
  doodle('sparkle', 'Sparkle', '<path d="M50 6c4 26 18 40 44 44-26 4-40 18-44 44-4-26-18-40-44-44 26-4 40-18 44-44z" fill="#fff"/><path d="M82 10c1 7 5 11 12 12-7 1-11 5-12 12-1-7-5-11-12-12 7-1 11-5 12-12z" fill="#ffd60a"/>'),
  doodle('squiggle', 'Squiggle', '<path d="M6 54c8-16 16-16 22 0s14 16 22 0 14-16 22 0 14 16 22 0" fill="none" stroke="#ff2d55" stroke-width="7" stroke-linecap="round"/>'),
  doodle('swirl', 'Swirl', '<path d="M52 50c0-4-6-4-6 0 0 8 12 8 12 0 0-12-18-12-18 0 0 16 24 16 24 0 0-20-30-20-30 0 0 24 36 24 36 0 0-28-42-28-42 0" fill="none" stroke="#20d0da" stroke-width="3" stroke-linecap="round" transform="translate(50 50) scale(1.9) translate(-50 -50)"/>'),
  doodle('hearts', 'Little hearts', `${[[30, 60, 1], [62, 36, 0.8], [70, 70, 0.6]].map(([x, y, k]) => `<path transform="translate(${x} ${y}) scale(${(k as number) * 0.4}) translate(-50 -50)" d="M50 86S10 62 10 34c0-13 10-22 21-22 9 0 15 5 19 12 4-7 10-12 19-12 11 0 21 9 21 22 0 28-40 52-40 52z" fill="#ff2d55" stroke="#111" stroke-width="6"/>`).join('')}`),
  doodle('bolt', 'Lightning', `<path d="M58 4L18 56h26l-8 40 46-56H54z" fill="#ffd60a" ${OUT}/>`),
  doodle('crown', 'Crown', `<path d="M10 74l-2-46 22 20 20-30 20 30 22-20-2 46z" fill="#ffd60a" ${OUT}/><circle cx="50" cy="60" r="6" fill="#ff2d55"/>`),
  doodle('zigzag', 'Zigzag', '<path d="M6 60l12-20 12 20 12-20 12 20 12-20 12 20 12-20" fill="none" stroke="#ffd60a" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'),
  doodle('smile', 'Smile', '<circle cx="50" cy="50" r="40" fill="none" stroke="#fff" stroke-width="6"/><circle cx="36" cy="40" r="5" fill="#fff"/><circle cx="64" cy="40" r="5" fill="#fff"/><path d="M30 58c10 16 30 16 40 0" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/>'),

  // ---- Emphasis
  mark('action-lines', 'Action lines', '<path d="M50 8v18M80 20l-12 13M92 50H74M20 20l12 13M8 50h18" stroke="#fff" stroke-width="7" stroke-linecap="round"/>'),
  mark('exclaim', 'Exclamation', `<path d="M40 8h20l-4 56H44z" fill="#ff3b30" ${OUT}/><circle cx="50" cy="82" r="9" fill="#ff3b30" ${OUT}/>`),
  mark('question', 'Question', `<text x="50" y="82" font-size="84" ${F} fill="#ffd60a" stroke="#111" stroke-width="3">?</text>`),
  mark('highlight', 'Marker swipe', '<path d="M6 44c30-6 60-6 88-2l-2 20c-30-4-58-4-86 2z" fill="#ffd60a" opacity=".85"/>'),
  mark('double-underline', 'Double underline', '<path d="M8 46c28-6 56-6 84-2M12 60c26-5 52-5 78-1" fill="none" stroke="#ff2d55" stroke-width="6" stroke-linecap="round"/>'),
  mark('x-mark', 'Cross out', '<path d="M14 16c22 22 50 48 72 68M86 14C64 38 38 62 14 86" fill="none" stroke="#ff3b30" stroke-width="9" stroke-linecap="round"/>'),
  mark('box-scribble', 'Box', '<path d="M12 18c26-3 52-3 78 0 3 22 3 44 0 66-26 3-52 3-78 0-3-22-3-44 0-64 10-2 22-2 32-1" fill="none" stroke="#20d0da" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'),
  mark('pop-lines', 'Pop lines', '<path d="M22 30l-12-8M18 50H4M22 70l-12 8M78 30l12-8M82 50h14M78 70l12 8" stroke="#ffd60a" stroke-width="6" stroke-linecap="round"/>'),

  // ---- Frames
  frame('viewfinder', 'Viewfinder', '<path d="M8 28V8h20M72 8h20v20M92 72v20H72M28 92H8V72" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="50" cy="50" r="3" fill="#ff3b30"/><circle cx="80" cy="16" r="3.5" fill="#ff3b30"/>'),
  frame('polaroid', 'Instant photo', '<path fill-rule="evenodd" d="M10 6h80v88H10zM16 12v62h68V12z" fill="#fbfaf6" stroke="#d8d4c8" stroke-width="1"/>'),
  frame('film', 'Film strip', `<path fill-rule="evenodd" d="M4 14h92v72H4zM10 24v52h80V24z" fill="#111"/><rect x="10" y="24" width="80" height="52" fill="none" stroke="#333" stroke-width="1"/>${[...Array(9)].map((_, i) => `<rect x="${8 + i * 10}" y="16" width="5" height="5" rx="1" fill="#eee"/><rect x="${8 + i * 10}" y="79" width="5" height="5" rx="1" fill="#eee"/>`).join('')}`),
  frame('dotted', 'Dotted frame', '<rect x="8" y="8" width="84" height="84" rx="12" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="0.5 9" stroke-linecap="round"/>'),
  frame('rounded', 'Rounded frame', '<rect x="6" y="6" width="88" height="88" rx="18" fill="none" stroke="#20d0da" stroke-width="6"/>'),
  frame('brackets', 'Brackets', '<path d="M28 10H12v80h16M72 10h16v80H72" fill="none" stroke="#ffd60a" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'),
];

export const STICKERS: StickerDef[] = [
  ...emojiSet('Faces', ['😀', '😂', '🥹', '😍', '🤩', '😎', '🥳', '😭', '😱', '🤯', '😴', '🤔', '🙄', '😤', '🥶', '🤡', '👻', '💀', '🙈', '🤖']),
  ...emojiSet('Hands', ['👍', '👎', '👏', '🙌', '🙏', '👌', '✌️', '🤞', '🤙', '👉', '👈', '👆', '👇', '💪', '🫶', '✍️']),
  ...emojiSet('Love', ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💖', '💔', '💯', '💋']),
  ...emojiSet('Fun', ['🔥', '✨', '⭐', '🌟', '⚡', '💥', '🎉', '🎊', '🎈', '🎁', '🏆', '🥇', '🚀', '🌈', '☀️', '🌙', '❄️', '💎', '👑', '🎵', '🎬', '📸', '💡', '⏰']),
  ...emojiSet('Food', ['🍕', '🍔', '🍟', '🌮', '🍣', '🍩', '🍦', '🍓', '🍉', '🥑', '☕', '🧋']),
  ...emojiSet('Travel', ['✈️', '🏝️', '🏔️', '🗽', '🗼', '🚗', '🛵', '🚲', '🧳', '🗺️', '📍', '🏕️']),
  shape('arrow-right', 'Arrow', '<path d="M8 42h58V24l28 26-28 26V58H8z" fill="#fff" stroke="#000" stroke-width="3" stroke-linejoin="round"/>', 'Arrows'),
  shape('arrow-curve', 'Curved arrow', '<path d="M14 78C18 40 46 22 74 26" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/><path d="M66 12l16 15-18 13" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>', 'Arrows'),
  shape('circle', 'Circle', '<circle cx="50" cy="50" r="40" fill="none" stroke="#ff3b30" stroke-width="7"/>'),
  shape('scribble-circle', 'Hand-drawn circle', '<path d="M50 12C24 10 8 30 12 54s30 36 52 32 28-28 22-48C80 18 58 8 36 16" fill="none" stroke="#ffd60a" stroke-width="6" stroke-linecap="round"/>', 'Emphasis'),
  shape('underline', 'Underline', '<path d="M6 60c20-8 40 6 60-2s20-6 28-4" fill="none" stroke="#20d0da" stroke-width="8" stroke-linecap="round"/>', 'Emphasis'),
  shape('star', 'Star', '<path d="M50 6l12.4 27.6 30 3.2-22.4 20.2 6.3 29.6L50 71.5 23.7 86.6 30 57 7.6 36.8l30-3.2z" fill="#ffd60a" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('heart', 'Heart', '<path d="M50 86S10 62 10 34c0-13 10-22 21-22 9 0 15 5 19 12 4-7 10-12 19-12 11 0 21 9 21 22 0 28-40 52-40 52z" fill="#ff2d55"/>'),
  shape('speech', 'Speech bubble', '<path d="M12 18h76a6 6 0 0 1 6 6v38a6 6 0 0 1-6 6H44L26 86V68H12a6 6 0 0 1-6-6V24a6 6 0 0 1 6-6z" fill="#fff" stroke="#000" stroke-width="3" stroke-linejoin="round"/>', 'Callouts'),
  shape('thought', 'Thought bubble', '<ellipse cx="54" cy="40" rx="40" ry="28" fill="#fff" stroke="#000" stroke-width="3"/><circle cx="24" cy="76" r="7" fill="#fff" stroke="#000" stroke-width="3"/><circle cx="12" cy="90" r="4" fill="#fff" stroke="#000" stroke-width="3"/>', 'Callouts'),
  shape('burst', 'Burst', '<path d="M50 4l9 20 20-12-4 22 22 3-17 14 14 17-22 1 3 22-20-11-5 21-9-20-17 14 1-22-21 4 13-18-19-11 21-7-9-20 21 6z" fill="#ff9f0a" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('subscribe', 'Subscribe', '<rect x="4" y="30" width="92" height="40" rx="8" fill="#ff0033"/><text x="50" y="57" font-family="Helvetica, Arial" font-weight="700" font-size="16" fill="#fff" text-anchor="middle" textLength="78" lengthAdjust="spacingAndGlyphs">SUBSCRIBE</text>', 'Badges'),
  shape('new', 'New badge', '<circle cx="50" cy="50" r="42" fill="#20d0da"/><text x="50" y="58" font-family="Helvetica, Arial" font-weight="800" font-size="24" fill="#002" text-anchor="middle">NEW</text>', 'Badges'),
  shape('sale', 'Sale tag', '<path d="M10 20h52l30 30-30 30H10z" fill="#ffd60a" stroke="#000" stroke-width="3" stroke-linejoin="round"/><text x="44" y="57" font-family="Helvetica, Arial" font-weight="800" font-size="19" fill="#000" text-anchor="middle">SALE</text>', 'Badges'),
  shape('frame', 'Frame', '<rect x="6" y="6" width="88" height="88" rx="4" fill="none" stroke="#fff" stroke-width="5"/><rect x="13" y="13" width="74" height="74" rx="2" fill="none" stroke="#fff" stroke-width="1.5"/>', 'Frames'),
  ...OUR_ART,
  ...emojiSet('Animals', ['🐶', '🐱', '🦊', '🐻', '🐼', '🐨', '🦁', '🐯', '🐸', '🐵', '🦄', '🐝', '🦋', '🐢', '🐙', '🐳', '🐧', '🦉']),
  ...emojiSet('Nature', ['🌸', '🌻', '🌹', '🌷', '🍀', '🌿', '🌵', '🌴', '🍁', '🌊', '⛰️', '🌋', '☁️', '🌧️', '⛈️', '🌪️', '🌤️', '🌕']),
  ...emojiSet('Objects', ['📱', '💻', '🎧', '🎤', '📷', '🎥', '📚', '✏️', '📌', '🔑', '🛒', '💰', '💸', '📦', '🧲', '🔔', '⌛', '🧭']),
  ...emojiSet('Symbols', ['✅', '❌', '⚠️', '❓', '❗', '💬', '💭', '🔴', '🟢', '🔵', '⬆️', '⬇️', '➡️', '⬅️', '🔁', '🆕', '🆒', '♻️']),
  ...emojiSet('Sports', ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏓', '🥊', '🏋️', '🚴', '🏄', '⛷️', '🏊', '🧘', '🎯', '🎮', '🎲', '🏁']),
  ...emojiSet('Party', ['🥂', '🍾', '🍰', '🎂', '🕯️', '🪩', '🎆', '🎇', '🧨', '🎀', '🪅', '🎶', '💃', '🕺', '🎤', '🎸']),
];

const ORDER = ['Faces', 'Hands', 'Love', 'Fun', 'Arrows', 'Callouts', 'Badges', 'Emphasis', 'Doodles', 'Shapes', 'Frames', 'Animals', 'Nature', 'Food', 'Travel', 'Objects', 'Symbols', 'Sports', 'Party'];
const rank = (c: string) => { const i = ORDER.indexOf(c); return i < 0 ? ORDER.length : i; };
export const STICKER_CATEGORIES = [...new Set(STICKERS.map((s) => s.category))].sort((a, b) => rank(a) - rank(b));
/** A built-in sticker, or a template shape ('qs:' id, see shapes.ts). */
export const stickerById = (id: string): StickerDef | undefined => {
  const shape = parseShape(id);
  if (shape) return { id, name: SHAPE_NAMES[shape.k] ?? 'Shape', category: 'Shapes', svg: shapeSvg(shape), px: shapePixels(shape) };
  return STICKERS.find((s) => s.id === id);
};

export const STICKER_PX = 512;
const cache = new Map<string, HTMLCanvasElement | Promise<HTMLCanvasElement>>();

/** The sticker drawn on a STICKER_PX square canvas (resolves when SVGs have loaded). */
export function stickerCanvas(id: string): HTMLCanvasElement | null {
  const hit = cache.get(id);
  if (hit instanceof HTMLCanvasElement) return hit;
  if (hit) return null;
  const def = stickerById(id);
  const c = document.createElement('canvas');
  c.width = c.height = STICKER_PX;
  if (def?.px) [c.width, c.height] = def.px;
  const ctx = c.getContext('2d')!;
  if (!def) return null;
  if (def.emoji) {
    ctx.font = `${STICKER_PX * 0.8}px "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(def.emoji, STICKER_PX / 2, STICKER_PX * 0.54);
    cache.set(id, c);
    return c;
  }
  const p = new Promise<HTMLCanvasElement>((resolve) => {
    const img = new Image();
    img.onload = () => { ctx.drawImage(img, 0, 0, c.width, c.height); cache.set(id, c); resolve(c); window.dispatchEvent(new Event('qve:asset-loaded')); };
    img.onerror = () => { cache.set(id, c); resolve(c); };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(def.svg!);
  });
  cache.set(id, p);
  return null;
}

/** Wait until a sticker can be drawn (export). */
export async function loadSticker(id: string): Promise<HTMLCanvasElement | null> {
  const c = stickerCanvas(id);
  if (c) return c;
  const p = cache.get(id);
  return p instanceof Promise ? p : null;
}
