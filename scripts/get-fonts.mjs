// Fetches the free fonts the editor comes with into web/public/fonts, with
// each family's licence, and writes web/src/lib/font-list.json.
//
//   node scripts/get-fonts.mjs          only what is missing
//   node scripts/get-fonts.mjs --all    everything again
//
// The files are Fontsource's packages of the Google Fonts releases, latin and
// latin-ext only: other scripts use the computer's own fonts. A family is
// taken only when its licence is the OFL, Apache 2.0 or the Ubuntu licence.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = path.join(ROOT, 'web/public/fonts');
const LIST = path.join(ROOT, 'web/src/lib/font-list.json');
const CDN = 'https://cdn.jsdelivr.net/npm/@fontsource';
const LICENCES = { 'OFL-1.1': 'OFL-1.1', 'Apache-2.0': 'Apache-2.0', 'UFL-1.0': 'UFL-1.0' };
const SUBSETS = ['latin', 'latin-ext'];

// Category: families. A weight after ":" makes an entry of its own ("Montserrat Black").
const FAMILIES = {
  sans: 'Inter, Inter:900, Montserrat, Montserrat:900, Poppins, Poppins:900, Hanken Grotesk, Space Grotesk, DM Sans, Manrope, Outfit, Sora, Urbanist, Lexend, Plus Jakarta Sans, Syne, Hammersmith One, Secular One, Kosugi Maru, Barlow, Josefin Sans, Raleway, Rubik, Work Sans',
  bold: 'Anton, Bebas Neue, Archivo Black, Oswald, League Gothic, League Spartan, Barlow Condensed, Big Shoulders Display, Teko, Saira Condensed, Fjalla One, Staatliches, Passion One, Alfa Slab One, Black Ops One, Germania One, Londrina Solid, Unbounded, Dela Gothic One, Rubik Mono One, Bowlby One, Sigmar One, Paytone One, Ultra, Russo One, Racing Sans One, Gravitas One',
  fun: 'Bangers, Luckiest Guy, Titan One, Lilita One, Chewy, Fredoka, Baloo 2, Bungee, Bungee Inline, Bungee Shade, Bungee Hairline, Rammetto One, Chango, Modak, Shrikhand, Knewave, Righteous, Frijole, Emilys Candy, Mystery Quest, Rubik Bubbles, Rubik Glitch, Rubik Wet Paint, Rubik Dirt, Rubik Scribble, Rubik Spray Paint, Londrina Outline, Londrina Shadow, Cabin Sketch, Fredericka the Great',
  serif: 'Playfair Display, DM Serif Display, Abril Fatface, Instrument Serif, Bodoni Moda, Cormorant Garamond, EB Garamond, Lora, Merriweather, Libre Baskerville, Fraunces, Yeseva One, Gloock, Prata, Marcellus, Cinzel, Cinzel Decorative, Italiana, Rozha One, Limelight, Poiret One',
  hand: 'Permanent Marker, Caveat, Caveat Brush, Shadows Into Light Two, Patrick Hand, Kalam, Indie Flower, Gloria Hallelujah, Rock Salt, Reenie Beanie, Covered By Your Grace, Nothing You Could Do, Homemade Apple, Sedgwick Ave Display, Finger Paint',
  script: 'Pacifico, Lobster, Dancing Script, Great Vibes, Allura, Satisfy, Kaushan Script, Yellowtail, Damion, Cookie, Alex Brush, Parisienne, Sacramento, Mr Dafoe',
  retro: 'Orbitron, Audiowide, Michroma, Monoton, Faster One, Atomic Age, Press Start 2P, VT323, Silkscreen, Pixelify Sans, Train One, Zen Tokyo Zoo, Rye, Sancreek, Ewert, UnifrakturMaguntia, Pirata One, New Rocker, Metal Mania, Creepster, Nosifer, Butcherman, Eater',
  mono: 'JetBrains Mono, Space Mono, Google Sans Code, Courier Prime, Special Elite, Cutive Mono',
};
const WEIGHT_NAME = { 800: 'ExtraBold', 900: 'Black' };

const all = process.argv.includes('--all');
const get = async (url) => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${r.status} for ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i === 3) throw e;
      await new Promise((ok) => setTimeout(ok, 500 * 2 ** i));
    }
  }
};

async function one({ cat, family, weight }) {
  const id = family.toLowerCase().replace(/\s+/g, '-');
  const meta = JSON.parse(await get(`${CDN}/${id}/metadata.json`) ?? 'null');
  if (!meta) return { problem: `${family}: not found` };
  const pkg = JSON.parse(await get(`${CDN}/${id}/package.json`));
  const licence = LICENCES[pkg.license];
  if (!licence) return { problem: `${family}: licence "${pkg.license}" is not one we take` };
  const have = meta.weights.map(Number);
  const near = (w) => have.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a));
  const weights = weight ? [near(weight)] : [...new Set([near(400), near(700)])].sort((a, b) => a - b);
  const files = [];
  for (const w of weights) for (const sub of SUBSETS) {
    if (!meta.subsets.includes(sub)) continue;
    const name = `${id}-${sub}-${w}.woff2`, to = path.join(OUT, name);
    if (all || !fs.existsSync(to)) {
      const data = await get(`${CDN}/${id}@${pkg.version}/files/${id}-${sub}-${w}-normal.woff2`);
      if (!data) { if (sub === 'latin') return { problem: `${family}: no ${w} file` }; continue; }
      if (data.subarray(0, 4).toString('latin1') !== 'wOF2') return { problem: `${family}: ${name} is not a woff2 font` };
      fs.writeFileSync(to, data);
    }
    files.push(name);
  }
  const text = path.join(OUT, `${id}.LICENSE.txt`);
  if (all || !fs.existsSync(text)) {
    const data = await get(`${CDN}/${id}@${pkg.version}/LICENSE`);
    if (!data) return { problem: `${family}: no licence text` };
    fs.writeFileSync(text, data);
  }
  return {
    font: {
      name: weight ? `${family} ${WEIGHT_NAME[weights[0]] ?? weights[0]}` : family, id, cat, weights, licence,
      ...(files.some((x) => x.includes('-latin-ext-')) ? { ext: true } : {}),
    },
  };
}

fs.mkdirSync(OUT, { recursive: true });
const wanted = Object.entries(FAMILIES).flatMap(([cat, names]) => names.split(',').map((n) => {
  const [family, weight] = n.trim().split(':');
  return { cat, family, weight: weight ? Number(weight) : 0 };
}));
const results = new Array(wanted.length);
let next = 0;
await Promise.all(Array.from({ length: 10 }, async () => {
  while (next < wanted.length) {
    const i = next++;
    results[i] = await one(wanted[i]).catch((e) => ({ problem: `${wanted[i].family}: ${e.message}` }));
  }
}));
const fonts = results.flatMap((r) => (r.font ? [r.font] : []));
const problems = results.flatMap((r) => (r.problem ? [r.problem] : []));
fs.writeFileSync(LIST, `[\n${fonts.map((f) => `  ${JSON.stringify(f)}`).join(',\n')}\n]\n`);
const size = fs.readdirSync(OUT).reduce((n, f) => n + fs.statSync(path.join(OUT, f)).size, 0);
console.log(`${fonts.length} fonts, ${(size / 1e6).toFixed(1)} MB in web/public/fonts`);
if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
