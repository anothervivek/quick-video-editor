// Shapes for title templates: bars, boxes, pills, lines, frames and accents in
// any size and color. A shape is a sticker clip whose id is `qs:` + JSON of a
// ShapeSpec, so it renders through the normal sticker path (preview and export
// alike) and is edited by changing the spec. Sizes are px on a 1080 short side,
// like text sizes, so a 960×120 bar is 960 px wide on a 1080p canvas.

export interface ShapeSpec {
  k: 'rect' | 'ellipse' | 'frame' | 'slant' | 'tri' | 'ring';
  w: number;
  h: number;
  fill: string;
  /** Second color: a gradient from `fill` to `fill2` at `angle` degrees. */
  fill2?: string;
  angle?: number;
  /** Corner radius, px (rect / frame / slant). */
  r?: number;
  /** Outline (frame / ring: the stroke width). */
  sw?: number;
  stroke?: string;
  /** 0..1 */
  op?: number;
  /** Slant: horizontal offset of the top edge, px. */
  skew?: number;
}

export const SHAPE_PREFIX = 'qs:';
export const isShapeId = (id: string | undefined): id is string => !!id && id.startsWith(SHAPE_PREFIX);
export const shapeId = (s: ShapeSpec) => SHAPE_PREFIX + JSON.stringify(s);

const parsed = new Map<string, ShapeSpec | null>();
export function parseShape(id: string | undefined): ShapeSpec | null {
  if (!isShapeId(id)) return null;
  let s = parsed.get(id);
  if (s !== undefined) return s;
  try {
    const raw = JSON.parse(id.slice(SHAPE_PREFIX.length));
    s = raw && typeof raw === 'object' && raw.w > 0 && raw.h > 0 ? (raw as ShapeSpec) : null;
  } catch { s = null; }
  parsed.set(id, s);
  if (parsed.size > 500) parsed.delete(parsed.keys().next().value!);
  return s;
}

/** Natural size in canvas px. */
export function shapeSize(id: string, canvas: { w: number; h: number }): { w: number; h: number } | null {
  const s = parseShape(id);
  if (!s) return null;
  const u = Math.min(canvas.w, canvas.h) / 1080;
  return { w: s.w * u, h: s.h * u };
}

/** Raster size of the shape's texture (long side up to `max` px, keeping its shape). */
export function shapePixels(s: ShapeSpec, max = 1600): [number, number] {
  const k = max / Math.max(s.w, s.h);
  return [Math.max(2, Math.round(s.w * k)), Math.max(2, Math.round(s.h * k))];
}

const esc = (c: string) => c.replace(/[^#a-zA-Z0-9(),.%\s-]/g, '');

export function shapeSvg(s: ShapeSpec): string {
  const { w, h } = s;
  const op = s.op ?? 1;
  let defs = '';
  let fill = esc(s.fill);
  if (s.fill2) {
    const a = ((s.angle ?? 0) * Math.PI) / 180;
    const x = Math.cos(a) / 2, y = Math.sin(a) / 2;
    defs = `<defs><linearGradient id="g" x1="${0.5 - x}" y1="${0.5 - y}" x2="${0.5 + x}" y2="${0.5 + y}"><stop offset="0" stop-color="${esc(s.fill)}"/><stop offset="1" stop-color="${esc(s.fill2)}"/></linearGradient></defs>`;
    fill = 'url(#g)';
  }
  const sw = s.sw ?? 0;
  const strokeAttr = sw > 0 && s.stroke && s.k !== 'frame' && s.k !== 'ring' ? ` stroke="${esc(s.stroke)}" stroke-width="${sw}"` : '';
  const ins = s.k === 'frame' || s.k === 'ring' ? sw / 2 : sw > 0 && s.stroke ? sw / 2 : 0;
  const r = Math.max(0, Math.min(s.r ?? 0, Math.min(w, h) / 2 - ins));
  let body = '';
  switch (s.k) {
    case 'ellipse':
      body = `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2 - ins}" ry="${h / 2 - ins}" fill="${fill}"${strokeAttr}/>`;
      break;
    case 'ring':
      body = `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2 - ins}" ry="${h / 2 - ins}" fill="none" stroke="${fill}" stroke-width="${sw || 8}"/>`;
      break;
    case 'frame':
      body = `<rect x="${ins}" y="${ins}" width="${w - 2 * ins}" height="${h - 2 * ins}" rx="${r}" fill="none" stroke="${fill}" stroke-width="${sw || 8}"/>`;
      break;
    case 'slant': {
      const k = Math.max(-w / 2, Math.min(w / 2, s.skew ?? h * 0.35));
      const pts = k >= 0 ? [[k, ins], [w - ins, ins], [w - k, h - ins], [ins, h - ins]] : [[ins, ins], [w + k, ins], [w - ins, h - ins], [-k, h - ins]];
      body = `<polygon points="${pts.map((p) => p.join(',')).join(' ')}" fill="${fill}"${strokeAttr} stroke-linejoin="round"/>`;
      break;
    }
    case 'tri':
      body = `<polygon points="${w / 2},${ins} ${w - ins},${h - ins} ${ins},${h - ins}" fill="${fill}"${strokeAttr} stroke-linejoin="round"/>`;
      break;
    default:
      body = `<rect x="${ins}" y="${ins}" width="${w - 2 * ins}" height="${h - 2 * ins}" rx="${r}" fill="${fill}"${strokeAttr}/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" opacity="${op}">${defs}${body}</svg>`;
}

export const SHAPE_NAMES: Record<ShapeSpec['k'], string> = {
  rect: 'Box', ellipse: 'Circle', frame: 'Frame', slant: 'Slanted bar', tri: 'Triangle', ring: 'Ring',
};
