// Built-in stickers. Emoji are drawn with the system emoji font; shapes are
// our own SVG. Each renders to a square canvas the compositor uses as a texture.

export interface StickerDef { id: string; name: string; category: string; emoji?: string; svg?: string }

function emojiSet(category: string, emoji: string[]): StickerDef[] {
  return emoji.map((e, i) => ({ id: `${category.toLowerCase()}-${i}`, name: e, category, emoji: e }));
}

const shape = (id: string, name: string, body: string): StickerDef => ({
  id: 'shape-' + id, name, category: 'Shapes',
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`,
});

export const STICKERS: StickerDef[] = [
  ...emojiSet('Faces', ['😀', '😂', '🥹', '😍', '🤩', '😎', '🥳', '😭', '😱', '🤯', '😴', '🤔', '🙄', '😤', '🥶', '🤡', '👻', '💀', '🙈', '🤖']),
  ...emojiSet('Hands', ['👍', '👎', '👏', '🙌', '🙏', '👌', '✌️', '🤞', '🤙', '👉', '👈', '👆', '👇', '💪', '🫶', '✍️']),
  ...emojiSet('Love', ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💖', '💔', '💯', '💋']),
  ...emojiSet('Fun', ['🔥', '✨', '⭐', '🌟', '⚡', '💥', '🎉', '🎊', '🎈', '🎁', '🏆', '🥇', '🚀', '🌈', '☀️', '🌙', '❄️', '💎', '👑', '🎵', '🎬', '📸', '💡', '⏰']),
  ...emojiSet('Food', ['🍕', '🍔', '🍟', '🌮', '🍣', '🍩', '🍦', '🍓', '🍉', '🥑', '☕', '🧋']),
  ...emojiSet('Travel', ['✈️', '🏝️', '🏔️', '🗽', '🗼', '🚗', '🛵', '🚲', '🧳', '🗺️', '📍', '🏕️']),
  shape('arrow-right', 'Arrow', '<path d="M8 42h58V24l28 26-28 26V58H8z" fill="#fff" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('arrow-curve', 'Curved arrow', '<path d="M14 78C18 40 46 22 74 26" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/><path d="M66 12l16 15-18 13" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>'),
  shape('circle', 'Circle', '<circle cx="50" cy="50" r="40" fill="none" stroke="#ff3b30" stroke-width="7"/>'),
  shape('scribble-circle', 'Hand-drawn circle', '<path d="M50 12C24 10 8 30 12 54s30 36 52 32 28-28 22-48C80 18 58 8 36 16" fill="none" stroke="#ffd60a" stroke-width="6" stroke-linecap="round"/>'),
  shape('underline', 'Underline', '<path d="M6 60c20-8 40 6 60-2s20-6 28-4" fill="none" stroke="#20d0da" stroke-width="8" stroke-linecap="round"/>'),
  shape('star', 'Star', '<path d="M50 6l12.4 27.6 30 3.2-22.4 20.2 6.3 29.6L50 71.5 23.7 86.6 30 57 7.6 36.8l30-3.2z" fill="#ffd60a" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('heart', 'Heart', '<path d="M50 86S10 62 10 34c0-13 10-22 21-22 9 0 15 5 19 12 4-7 10-12 19-12 11 0 21 9 21 22 0 28-40 52-40 52z" fill="#ff2d55"/>'),
  shape('speech', 'Speech bubble', '<path d="M12 18h76a6 6 0 0 1 6 6v38a6 6 0 0 1-6 6H44L26 86V68H12a6 6 0 0 1-6-6V24a6 6 0 0 1 6-6z" fill="#fff" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('thought', 'Thought bubble', '<ellipse cx="54" cy="40" rx="40" ry="28" fill="#fff" stroke="#000" stroke-width="3"/><circle cx="24" cy="76" r="7" fill="#fff" stroke="#000" stroke-width="3"/><circle cx="12" cy="90" r="4" fill="#fff" stroke="#000" stroke-width="3"/>'),
  shape('burst', 'Burst', '<path d="M50 4l9 20 20-12-4 22 22 3-17 14 14 17-22 1 3 22-20-11-5 21-9-20-17 14 1-22-21 4 13-18-19-11 21-7-9-20 21 6z" fill="#ff9f0a" stroke="#000" stroke-width="3" stroke-linejoin="round"/>'),
  shape('subscribe', 'Subscribe', '<rect x="4" y="30" width="92" height="40" rx="8" fill="#ff0033"/><text x="50" y="57" font-family="Helvetica, Arial" font-weight="700" font-size="17" fill="#fff" text-anchor="middle">SUBSCRIBE</text>'),
  shape('new', 'New badge', '<circle cx="50" cy="50" r="42" fill="#20d0da"/><text x="50" y="58" font-family="Helvetica, Arial" font-weight="800" font-size="24" fill="#002" text-anchor="middle">NEW</text>'),
  shape('sale', 'Sale tag', '<path d="M10 20h52l30 30-30 30H10z" fill="#ffd60a" stroke="#000" stroke-width="3" stroke-linejoin="round"/><text x="44" y="57" font-family="Helvetica, Arial" font-weight="800" font-size="19" fill="#000" text-anchor="middle">SALE</text>'),
  shape('frame', 'Frame', '<rect x="6" y="6" width="88" height="88" rx="4" fill="none" stroke="#fff" stroke-width="5"/><rect x="13" y="13" width="74" height="74" rx="2" fill="none" stroke="#fff" stroke-width="1.5"/>'),
];

export const STICKER_CATEGORIES = [...new Set(STICKERS.map((s) => s.category))];
export const stickerById = (id: string) => STICKERS.find((s) => s.id === id);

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
    img.onload = () => { ctx.drawImage(img, 0, 0, STICKER_PX, STICKER_PX); cache.set(id, c); resolve(c); };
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
