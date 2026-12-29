// "Send to your editing app": the timeline as an FCPXML (Final Cut Pro, DaVinci
// Resolve) or a Final Cut 7 XML / xmeml (Premiere Pro, DaVinci Resolve) that
// links to the original media files. Cuts, tracks, timing and clip volume carry
// over; looks (effects, color, text, transitions, speed changes) stay here.

import { editor, rootProject } from './editor';
import { MediaItem } from './api';
import { Clip, Project, clipDur, clipEnd, soundless } from './project';
import { trackAudible } from './audio/mix';
import { flattenProject } from './compound';
import { sourceSpan } from './anim';

export type NleFormat = 'fcpxml' | 'xmeml';
export const NLE_FORMATS: { value: NleFormat; label: string; apps: string; ext: string }[] = [
  { value: 'fcpxml', label: 'FCPXML', apps: 'Final Cut Pro, DaVinci Resolve', ext: '.fcpxml' },
  { value: 'xmeml', label: 'XML (Premiere)', apps: 'Premiere Pro, DaVinci Resolve', ext: '.xml' },
];

// eslint-disable-next-line no-control-regex
const esc = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Windows folders (C:\Users\...) become /C:/Users/... */
const fileUrl = (dir: string, name: string) => {
  const d = (/^[a-z]:[\\/]/i.test(dir) ? '/' + dir.replace(/\\/g, '/') : dir).replace(/\/$/, '');
  return 'file://' + encodeURI(`${d}/${name}`).replace(/#/g, '%23').replace(/\?/g, '%3F');
};

interface Timebase { fps: number; num: number; den: number; ntsc: boolean; base: number }
function timebase(fps: number): Timebase {
  const r = Math.round(fps);
  const ntsc = Math.abs(fps - r * 1000 / 1001) < 0.01 && Math.abs(fps - r) > 0.001;
  return ntsc ? { fps, num: 1001, den: r * 1000, ntsc, base: r } : { fps: r, num: 1, den: r, ntsc: false, base: r };
}

/** s, d, src: timeline start, length and source start, in frames. see / hear: is its picture / sound on in the edit. db: its level. */
interface Item { c: Clip; m: MediaItem; lane: number; video: boolean; s: number; d: number; src: number; see: boolean; hear: boolean; db: number }

/** What goes into the file, and what doesn't. */
export interface NleReport { clips: number; tracks: number; skipped: string[]; notes: string[] }

function collect(p: Project, media: MediaItem[], fr: (t: number) => number): { items: Item[]; report: NleReport; videoTracks: string[]; audioTracks: string[] } {
  const flat = flattenProject(p);
  const skipped = new Map<string, number>();
  const notes = new Set<string>();
  const items: Item[] = [];
  // Our tracks are top layer first; editing apps count from the bottom.
  const videoTracks = flat.tracks.filter((t) => t.type !== 'audio').map((t) => t.id).reverse();
  const audioTracks = flat.tracks.filter((t) => t.type === 'audio').map((t) => t.id);
  for (const c of flat.clips) {
    if (c.disabled) continue;
    const m = c.media ? media.find((x) => x.name === c.media) : undefined;
    if (!m || !(c.kind === 'video' || c.kind === 'image' || c.kind === 'audio')) {
      const what = c.kind === 'text' ? 'text' : c.kind === 'sticker' ? 'stickers' : c.kind === 'effect' ? 'adjustment layers' : 'other clips';
      skipped.set(what, (skipped.get(what) ?? 0) + 1);
      continue;
    }
    if (c.speed !== 1 || c.curve || c.reverse || soundless(c)) notes.add('Speed changes, time remaps, reverse and freeze frames are not carried over (the clips keep their length on the timeline, as far as the file reaches).');
    if (c.effects.length || c.transition || Object.keys(c.kf ?? {}).length) notes.add('Effects, transitions and keyframes stay in Quick Video Editor.');
    const video = c.kind !== 'audio';
    const lane = video ? videoTracks.indexOf(c.track) : audioTracks.indexOf(c.track);
    // Both ends are rounded, not start and length: neighbours then still touch when a cut falls between
    // two frames (fr leans a hair up, so the same moment worked out two ways can't round apart).
    const s = fr(c.start);
    let d = Math.max(1, fr(clipEnd(c)) - s), src = c.kind === 'image' ? 0 : fr(sourceSpan(c).from);
    if (c.kind !== 'image' && m.duration) {
      // A slowed clip is longer here than the piece of file it plays.
      const have = Math.max(1, Math.floor(m.duration * p.canvas.fps + 1e-6));
      d = Math.min(d, have);
      src = Math.min(src, have - d);
    }
    const track = flat.tracks.find((t) => t.id === c.track);
    const sounds = c.kind === 'audio' || (c.kind === 'video' && m.hasAudio);
    items.push({
      c, m, lane, video, s, d, src, see: video && !track?.hidden,
      hear: sounds && !soundless(c) && !c.audio?.mute && trackAudible(flat, track),
      db: 20 * Math.log10(Math.max(1e-4, c.volume / 100)) + (c.audio?.gain ?? 0) + (track?.volume ?? 0),
    });
  }
  notes.add('Color, text and stickers stay in Quick Video Editor; export them as a video with a transparent background to lay over the edit.');
  return {
    items, videoTracks, audioTracks,
    report: { clips: items.length, tracks: new Set(items.map((i) => i.c.track)).size, skipped: [...skipped].map(([k, n]) => `${n} ${k}`), notes: [...notes] },
  };
}

// ---------------------------------------------------------------- FCPXML

export function toFcpxml(p: Project, media: MediaItem[], mediaDir: string, name: string): { xml: string; report: NleReport } {
  const tb = timebase(p.canvas.fps || 30);
  const fr = (t: number) => Math.max(0, Math.round(t * tb.fps + 1e-6));
  const { items, report, videoTracks } = collect(p, media, fr);
  const T = (frames: number) => (frames === 0 ? '0s' : `${frames * tb.num}/${tb.den}s`);
  const formats = new Map<string, string>();
  const fmtId = (w: number, h: number) => {
    const k = `${w}x${h}`;
    if (!formats.has(k)) formats.set(k, `r${formats.size + 1}`);
    return formats.get(k)!;
  };
  const seqFmt = fmtId(p.canvas.w, p.canvas.h);
  const assets = new Map<string, string>();
  let rid = 100;
  const assetXml: string[] = [];
  for (const it of items) {
    if (assets.has(it.m.name)) continue;
    const id = `r${rid++}`;
    assets.set(it.m.name, id);
    const vid = it.m.kind !== 'audio';
    const f = vid ? fmtId(it.m.width || p.canvas.w, it.m.height || p.canvas.h) : '';
    const dur = it.m.kind === 'image' ? '0s' : T(fr(it.m.duration));
    assetXml.push(`    <asset id="${id}" name="${esc(it.m.name)}" start="0s" duration="${dur}" hasVideo="${vid ? 1 : 0}"${vid ? ` format="${f}"` : ''} hasAudio="${it.m.hasAudio || it.m.kind === 'audio' ? 1 : 0}" audioSources="1" audioChannels="2" audioRate="48000">\n      <media-rep kind="original-media" src="${esc(fileUrl(mediaDir, it.m.name))}"/>\n    </asset>`);
  }
  const fmtXml = [...formats].map(([k, id]) => {
    const [w, h] = k.split('x');
    return `    <format id="${id}" frameDuration="${tb.num}/${tb.den}s" width="${w}" height="${h}" colorSpace="1-1-1 (Rec. 709)"/>`;
  });

  const clipXml = (it: Item, offset: number, lane: number | null, indent: string, kids: string[] = []) => {
    const ln = lane === null ? '' : ` lane="${lane}"`;
    const nm = esc(it.m.name);
    // Switched off here (muted, hidden track): still there, but off.
    const off = !it.see && !it.hear ? ' enabled="0"' : it.c.kind !== 'video' || !it.m.hasAudio || (it.see && it.hear) ? '' : ` srcEnable="${it.see ? 'video' : 'audio'}"`;
    const tag = it.c.kind === 'image' ? 'video' : 'asset-clip';
    const attrs = it.c.kind === 'image'
      ? `ref="${assets.get(it.m.name)}"${ln} offset="${T(offset)}" name="${nm}" start="0s" duration="${T(it.d)}"${off}`
      : `ref="${assets.get(it.m.name)}"${ln} offset="${T(offset)}" name="${nm}" start="${T(it.src)}" duration="${T(it.d)}"${off}${it.video ? ` format="${fmtId(it.m.width || p.canvas.w, it.m.height || p.canvas.h)}"` : ' audioRole="dialogue"'} tcFormat="NDF"`;
    const inner = [
      ...(it.hear && Math.abs(it.db) > 0.05 ? [`${indent}  <adjust-volume amount="${it.db.toFixed(1)}dB"/>`] : []),
      ...kids,
    ];
    return inner.length ? `${indent}<${tag} ${attrs}>\n${inner.join('\n')}\n${indent}</${tag}>` : `${indent}<${tag} ${attrs}/>`;
  };

  // Primary storyline: the bottom video track (the main track), with gaps.
  const mainId = videoTracks[0];
  const spineClips = items.filter((i) => i.video && i.c.track === mainId).sort((a, b) => a.c.start - b.c.start);
  const total = Math.max(1, ...items.map((i) => i.s + i.d));
  type Seg = { kind: 'gap'; o: number; d: number } | { kind: 'clip'; o: number; d: number; it: Item };
  const spine: Seg[] = [];
  let at = 0;
  for (const it of spineClips) {
    const { s: o, d } = it;
    if (o < at) continue; // overlapping (shouldn't happen on one track)
    if (o > at) spine.push({ kind: 'gap', o: at, d: o - at });
    spine.push({ kind: 'clip', o, d, it });
    at = o + d;
  }
  if (at < total) spine.push({ kind: 'gap', o: at, d: total - at });
  // Everything else connects to the storyline item it starts over.
  const connected = new Map<number, string[]>();
  for (const it of items) {
    if (it.video && it.c.track === mainId) continue;
    const o = it.s;
    const k = Math.max(0, spine.findIndex((s) => o >= s.o && o < s.o + s.d));
    const s = spine[k];
    const parentStart = s.kind === 'clip' ? s.it.src : 0;
    const lane = it.video ? Math.max(1, it.lane) : -(it.lane + 1);
    connected.set(k, [...(connected.get(k) ?? []), clipXml(it, parentStart + (o - s.o), lane, '            ')]);
  }
  const spineXml = spine.map((s, k) => {
    const kids = connected.get(k) ?? [];
    if (s.kind === 'gap') return `          <gap name="Gap" offset="${T(s.o)}" start="0s" duration="${T(s.d)}"${kids.length ? `>\n${kids.join('\n')}\n          </gap>` : '/>'}`;
    return clipXml(s.it, s.o, null, '          ', kids);
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
${fmtXml.join('\n')}
${assetXml.join('\n')}
  </resources>
  <library>
    <event name="Quick Video Editor">
      <project name="${esc(name)}">
        <sequence format="${seqFmt}" duration="${T(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>
${spineXml.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
  return { xml, report };
}

// ---------------------------------------------------------------- xmeml (Final Cut 7 XML)

export function toXmeml(p: Project, media: MediaItem[], mediaDir: string, name: string): { xml: string; report: NleReport } {
  const tb = timebase(p.canvas.fps || 30);
  const fr = (t: number) => Math.max(0, Math.round(t * tb.fps + 1e-6));
  const { items, report, videoTracks, audioTracks } = collect(p, media, fr);
  const rate = `<rate><timebase>${tb.base}</timebase><ntsc>${tb.ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>`;
  const files = new Map<string, number>();
  let clipN = 1;
  const fileXml = (m: MediaItem) => {
    if (files.has(m.name)) return `<file id="file-${files.get(m.name)}"/>`;
    const id = files.size + 1;
    files.set(m.name, id);
    const dur = m.kind === 'image' ? fr(3600) : fr(m.duration);
    const v = m.kind !== 'audio' ? `<video><samplecharacteristics>${rate}<width>${m.width}</width><height>${m.height}</height></samplecharacteristics></video>` : '';
    const a = m.hasAudio || m.kind === 'audio' ? '<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>' : '';
    return `<file id="file-${id}"><name>${esc(m.name)}</name><pathurl>${esc(fileUrl(mediaDir, m.name).replace('file://', 'file://localhost'))}</pathurl>${rate}<duration>${dur}</duration><media>${v}${a}</media></file>`;
  };
  const item = (it: Item, audio: boolean) => {
    const { s, d, src: i0 } = it;
    const mdur = it.m.kind === 'image' ? fr(3600) : fr(it.m.duration);
    const level = audio && Math.abs(it.db) > 0.05
      ? `<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid><effecttype>audiolevels</effecttype><mediatype>audio</mediatype><parameter><parameterid>level</parameterid><name>Level</name><valuemin>0</valuemin><valuemax>3.98109</valuemax><value>${Math.min(3.98109, Math.pow(10, it.db / 20)).toFixed(4)}</value></parameter></effect></filter>`
      : '';
    const from = audio ? '<sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>' : '';
    return `<clipitem id="clipitem-${clipN++}"><name>${esc(it.m.name)}</name><enabled>${(audio ? it.hear : it.see) ? 'TRUE' : 'FALSE'}</enabled><duration>${mdur}</duration>${rate}<start>${s}</start><end>${s + d}</end><in>${i0}</in><out>${i0 + d}</out>${fileXml(it.m)}${from}${level}</clipitem>`;
  };
  const vTracks = videoTracks.map((id) => items.filter((i) => i.video && i.c.track === id).sort((a, b) => a.s - b.s)).filter((t) => t.length);
  // Audio: the sound of video clips (one track per video track), then the audio tracks.
  const aTracks = [
    ...videoTracks.map((id) => items.filter((i) => i.video && i.c.track === id && i.c.kind === 'video' && i.hear)),
    ...audioTracks.map((id) => items.filter((i) => !i.video && i.c.track === id)),
  ].filter((t) => t.length);
  const total = Math.max(1, ...items.map((i) => i.s + i.d));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="sequence-1">
    <name>${esc(name)}</name>
    <duration>${total}</duration>
    ${rate}
    <media>
      <video>
        <format><samplecharacteristics>${rate}<width>${p.canvas.w}</width><height>${p.canvas.h}</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></format>
${vTracks.map((t) => `        <track>${t.map((i) => item(i, false)).join('')}</track>`).join('\n')}
      </video>
      <audio>
${aTracks.map((t) => `        <track>${t.map((i) => item(i, true)).join('')}</track>`).join('\n')}
      </audio>
    </media>
  </sequence>
</xmeml>
`;
  return { xml, report };
}

/** Build and save the timeline file in the export folder. Returns its path and what carried over. */
export async function sendToEditingApp(format: NleFormat, name?: string): Promise<{ path: string; file: string; report: NleReport }> {
  const p = rootProject(editor.get().project);
  if (!p.clips.length) throw new Error('The timeline is empty');
  const title = (name || p.name || 'Quick Video Editor edit').trim();
  const { mediaDir } = await fetch('/api/nle/info').then((r) => r.json() as Promise<{ mediaDir: string }>);
  const media = editor.get().media;
  const { xml, report } = format === 'fcpxml' ? toFcpxml(p, media, mediaDir, title) : toXmeml(p, media, mediaDir, title);
  if (!report.clips) throw new Error('Nothing to send: editing apps take video, photo and audio clips');
  const ext = NLE_FORMATS.find((f) => f.value === format)!.ext;
  const res = await fetch('/api/nle/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: title, ext, content: xml }) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'Could not save the file');
  return { ...body, report };
}
