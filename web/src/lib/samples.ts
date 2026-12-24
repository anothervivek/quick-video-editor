// The stock photos every filter, look, effect and transition card is drawn on
// (web/public/samples, all CC0; sources in its CREDITS.md). Each card gets a
// photo that suits it, always the same one.

const ALL = ['lake', 'sunset', 'peaks', 'lavender', 'coffee', 'dunes', 'night', 'valley', 'camp'] as const;
export type SampleId = (typeof ALL)[number];

/** Photos that suit a category; anything else picks from all of them. */
const SUITS: [RegExp, SampleId[]][] = [
  [/night|low light|glitch|retro/i, ['night', 'camp', 'sunset']],
  [/moody/i, ['valley', 'night', 'peaks', 'coffee']],
  [/portrait|beauty|soft|bright/i, ['dunes', 'coffee', 'sunset', 'lavender', 'peaks']],
  [/warm/i, ['dunes', 'coffee', 'sunset', 'lake']],
  [/cool/i, ['peaks', 'camp', 'lake', 'sunset']],
  [/b&w|black|mono/i, ['dunes', 'peaks', 'coffee', 'valley']],
];

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h ^ (h >>> 13)) >>> 0; };

export function sampleFor(key: string, category = ''): SampleId {
  const pool = SUITS.find(([re]) => re.test(category))?.[1] ?? ALL;
  return pool[hash(key) % pool.length];
}

const images = new Map<SampleId, Promise<HTMLImageElement>>();
export function sampleImage(id: SampleId): Promise<HTMLImageElement> {
  let p = images.get(id);
  if (!p) {
    const img = new Image();
    img.src = `/samples/${id}.jpg`;
    p = img.decode().then(() => img);
    p.catch(() => images.delete(id));
    images.set(id, p);
  }
  return p;
}
export const allSamples = () => Promise.all(ALL.map(async (id) => [id, await sampleImage(id)] as const));

const small = new Map<SampleId, Promise<ImageData>>();
/** A photo at card size, for the thumbnails drawn on the CPU (filters and looks). */
export function sampleThumb(id: SampleId): Promise<ImageData> {
  let p = small.get(id);
  if (!p) {
    p = sampleImage(id).then((img) => {
      const w = 240, h = 150;
      const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, w, h);
      return g.getImageData(0, 0, w, h);
    });
    p.catch(() => small.delete(id));
    small.set(id, p);
  }
  return p;
}
