// Edit tools: put media on the timeline, cut, trim, move, transform, keyframe,
// effects, transitions, animations, text, templates, layouts, canvas, markers,
// tracks, undo and the transport. Each call is one undo step.

import { SPEED_CURVES } from '../speed-curves';
import { retime } from '../../components/inspector/retime';
import { editor, setProject, undo, redo, refreshMedia } from '../editor';
import { MediaItem } from '../api';
import * as actions from '../actions';
import { addMedia, seek, select, TEXT_PRESETS, TEXT_DURATION } from '../actions';
import {
  ASPECT_PRESETS, Clip, DEFAULT_ADJUST, DEFAULT_CHROMA, DEFAULT_MASK, DEFAULT_TEXT, EffectRef, Project, TextStyle, canvasFor, clipDur, clipEnd, collides, fpsOf, frameCeil, frameFloor, freeStart,
  insertTrack, newClip, newTrack, projectDuration, toFrame, trackAccepts, aspectOf, remapped,
} from '../project';
import {
  addEffectClip, addMarker, addSticker, applyLinkage, canCut, clampTransitions, maxTransitionDur, removeClips, rippleTrim, setSpeed,
  splitClipsAt, trimClip, trimRange, updateMarker, MARKER_COLORS,
} from '../timeline-actions';
import { cutsOf, targetCut, clearTransitions } from '../library-actions';
import { moveTrackTo, setTrackHeight, setTrackLocked } from '../track-tools';
import { effectById, defaultParams, styleParams } from '../effects';
import { transitionById, DEFAULT_TRANSITION_DUR } from '../transitions';
import { ANIMATIONS } from '../animations';
import { firstFamily, fontValue } from '../fonts';
import { textClipsFor } from '../text-styles';
import { insertTemplate, templateById } from '../templates';
import { DEFAULT_LAYOUT_OPTIONS, applyLayout, layoutById, layoutTargets } from '../layouts';
import { stickerById } from '../stickers';
import { ensureStab } from '../stabilize';
import * as engine from '../engine';
import { MODEL_FIELDS, modelLook } from './model-args';
import { KEY_ITEM, MAX_KEYS, checkProperty, keyClip, readKeys, round } from './keys';
import { shaderValues, useShader } from './shader-args';
import { isShaderId, shaderDefaults } from '../shaders';
import { withEffects } from '../anim';
import { Args, arr, bool, color, defineTools, fail, ids, int, like, must, num, obj, reply, str, text } from './registry';
import { clipSummary, findClip, findClips, r3, stamp, unlocked } from './describe';

const P = () => editor.get().project;
/** Cuts and edges land on whole frames, as they do in the timeline. */
const onFrame = (t: number) => toFrame(t, fpsOf(P()));

function mediaItem(name: string): MediaItem {
  const m = editor.get().media.find((x) => x.name === name)
    ?? editor.get().media.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!m) fail(`No media named "${name}". list_media shows the library; import_media brings in local files.`);
  if (m!.error) fail(`${m!.name} can't be used: ${m!.error}`);
  return m!;
}

/** A track of `type` where [start, start+dur) is free (a new one if needed). */
function freeTrackFor(p: Project, type: 'text' | 'media' | 'audio' | 'effect', start: number, dur: number, avoid?: string) {
  const t = p.tracks.find((x) => x.type === type && x.id !== avoid && !collides(p, x.id, start, start + dur, new Set()));
  if (t) return { p, track: t.id };
  const track = newTrack(type, p);
  return { p: insertTrack(p, track), track: track.id };
}

function patchClips(idList: string[], fn: (c: Clip) => Clip) {
  const set = new Set(idList);
  setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? fn(c) : c)) }));
}

/** Clips given a length of their own may now reach into the next clip on their track: those move to a new track just above. */
function ownRoom(idList: string[]) {
  setProject((p0) => idList.reduce((p, id) => {
    const c = p.clips.find((x) => x.id === id)!;
    if (!collides(p, c.track, c.start, clipEnd(c), new Set([id]))) return p;
    const i = p.tracks.findIndex((t) => t.id === c.track);
    const track = newTrack(p.tracks[i].type, p);
    return { ...p, tracks: [...p.tracks.slice(0, i), track, ...p.tracks.slice(i)], clips: p.clips.map((x) => (x.id === id ? { ...x, track: track.id } : x)) };
  }, p0));
}

const summaries = (idList: string[]) => idList.map((id) => P().clips.find((c) => c.id === id)).filter(Boolean).map((c) => clipSummary(c as Clip));

// ---------------------------------------------------------------- property schemas

const TEXT_FIELDS = 'content, font (a name from list_fonts), size (px on a 1080p canvas), bold, italic, align (left|center|right), color (#rrggbb), stroke (outline px), strokeColor, background (bool), bgColor, bgOpacity (0..100), bgRadius, bgPad, shadow (bool), shadowColor, shadowBlur, shadowDist, glow (0..100), glowColor, spacing, lineHeight, caps (none|upper|lower), curve (-100..100), gradient {color, angle} (letters run from color to this), outline2 {width, color} (a second outline), depth {size 0..60, color, angle} (3D block letters), bgMode (block|lines = one box, or one per line), bgLine {width, color} (line around the box)';
const ADJUST_FIELDS = 'brightness, contrast, saturation, exposure, temperature, tint, highlights, shadows, whites, blacks, vibrance, hue, sharpen, fade, vignette (each about -100..100, 0 = unchanged); wheels {shadows|midtones|highlights: {x, y in the unit disk = color push, l -100..100 = level}}; curves {rgb|r|g|b: [[in, out], ...] points 0..1, [[0,0],[1,1]] = unchanged}; hsl {red|orange|yellow|green|aqua|blue|purple|magenta: {h, s, l each -100..100}}';

/** Off-canvas is fine (things slide in), pixels are not: x 960 would put a title 1000 screens away. */
const POS = { min: -10, max: 10 };
const CROP = num('0..1', { min: 0, max: 0.95 });
const PCT = num('', { min: 0, max: 100 }), PM = num('', { min: -100, max: 100 });

// What the open objects above really take (checked, not sent: the descriptions already say it).
const MASK_IN = like(DEFAULT_MASK, { shape: str('', ['none', 'linear', 'mirror', 'circle', 'rect', 'heart', 'star']), cx: num('', POS), cy: num('', POS), w: num('', { min: 0, max: 10 }), h: num('', { min: 0, max: 10 }), feather: PCT, round: PCT });
const CHROMA_IN = like(DEFAULT_CHROMA, { strength: PCT, shadow: PCT });
const wheel = obj({ x: num('', { min: -1, max: 1 }), y: num('', { min: -1, max: 1 }), l: PM });
const curve = arr(arr(num('', { min: 0, max: 1 }), '', { min: 2, max: 2 }), '', { min: 2, max: 32 });
const band = obj({ h: PM, s: PM, l: PM });
const fields = (keys: string[], s: Args) => obj(Object.fromEntries(keys.map((k) => [k, s])));
const ADJUST_IN = obj({
  ...Object.fromEntries(Object.entries(DEFAULT_ADJUST).filter(([, v]) => typeof v === 'number').map(([k]) => [k, PM])),
  hue: num('', { min: -180, max: 180 }),
  lut: obj({ id: str('LUT file id'), intensity: PCT }),
  wheels: fields(['shadows', 'midtones', 'highlights'], wheel),
  curves: fields(['rgb', 'r', 'g', 'b'], curve),
  hsl: fields(['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'], band),
});
const TEXT_IN = like(DEFAULT_TEXT, {
  size: num('', { min: 1, max: 2000 }), align: str('', ['left', 'center', 'right']), caps: str('', ['none', 'upper', 'lower']), curve: PM,
  bgOpacity: PCT, opacity: PCT, glow: PCT, stroke: num('', { min: 0, max: 200 }), lineHeight: num('', { min: 10, max: 1000 }), spacing: num('', { min: -100, max: 1000 }),
  // The panel keeps a see-through shadow as #rrggbbaa.
  shadowColor: { type: 'string', pattern: '^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$' },
  gradient: obj({ color: color(''), angle: num('', { min: -360, max: 360 }) }, ['color', 'angle']),
  outline2: obj({ width: num('', { min: 0, max: 200 }), color: color('') }, ['width', 'color']),
  depth: obj({ size: num('', { min: 0, max: 60 }), color: color(''), angle: num('', { min: -360, max: 360 }) }, ['size', 'color', 'angle']),
  bgMode: str('', ['block', 'lines']), bgLine: obj({ width: num('', { min: 0, max: 200 }), color: color('') }, ['width', 'color']),
});
/** A font given by its bare name ("Bebas Neue") as a text clip stores it. */
const asFont = (v: string) => (v.includes(',') ? v : fontValue(firstFamily(v)));

const PROPS = obj({
  x: num('Center x, 0..1 of the canvas (0.5 = middle)', POS),
  y: num('Center y, 0..1 of the canvas (0.5 = middle, 0 = top)', POS),
  scale: num('Size in % (100 = fitted to the canvas)', { min: 1, max: 2000 }),
  rotation: num('Degrees clockwise'),
  opacity: num('0..100', { min: 0, max: 100 }),
  fit: str('contain = whole picture (bars), cover = fill the canvas (crops)', ['contain', 'cover']),
  flipH: bool('Mirror horizontally'),
  flipV: bool('Flip vertically'),
  blend: str('Blend mode', ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'colordodge', 'colorburn', 'hardlight', 'softlight', 'difference', 'exclusion', 'add', 'subtract', 'linearburn']),
  crop: obj({ l: CROP, t: CROP, r: CROP, b: CROP }, [], 'Fraction of the source cut from each side'),
  mask: obj({}, [], 'Mask fields: shape (none|linear|mirror|circle|rect|heart|star), cx, cy, w, h (0..1 of the layer), rot, feather (0..100), round, invert', true),
  chroma: obj({}, [], 'Green screen: on (bool), color (#rrggbb), strength 0..100, shadow 0..100', true),
  adjust: obj({}, [], `Color adjustments of this clip: ${ADJUST_FIELDS}`, true),
  text: obj({}, [], `Text clips only, any of: ${TEXT_FIELDS}`, true),
  volume: num('Clip volume in % (100 = unchanged, 0 = silent)', { min: 0, max: 400 }),
  fadeIn: num('Fade in seconds (picture and sound)', { min: 0 }),
  fadeOut: num('Fade out seconds', { min: 0 }),
  speed: num('Constant speed 0.1..100 (changes the clip length; later clips move)', { min: 0.1, max: 100 }),
  speed_curve: str('Speed ramp preset, or "none" (changes the clip length; later clips move)', ['none', ...SPEED_CURVES.map((c) => c.id)]),
  reverse: bool('Play backwards (video/audio)'),
  preservePitch: bool('Keep the voice pitch when the speed changes'),
  freeze: bool('Show a still of the first frame'),
  stabilize: str('Stabilize a shaky video (renders a steadied copy)', ['off', 'minimal', 'recommended', 'max']),
  removeBg: bool('Remove the background behind people (on-device AI)'),
  shutter: num('Motion blur of the clip\'s own movement (keyframes): how much of each frame the shutter is open, 0 = off, 0.5 = like film, 1 = the whole frame', { min: 0, max: 1 }),
  matteMedia: str('A black and white video or image (media name) that cuts the clip out instead of the AI: white stays, black goes. Turns removeBg on unless you pass removeBg false (then only shaders read it). "" takes it away'),
  matte: obj({
    use: str('hide (default) = the background goes, effects = the whole picture stays and only effects know where the subject is', ['hide', 'effects']),
    shrink: num('Edge tighter (above 0) or wider', { min: -100, max: 100 }), soften: num('Softer edge', { min: 0, max: 100 }), steady: num('Calms a flickering edge', { min: 0, max: 100 }),
    best: bool('removeBg: use the slower model with cleaner arms, hands and hair'),
  }, [], 'What the clip\'s cutout (removeBg, object cutout or matteMedia) does and how its edge looks'),
  mirrorEdges: bool('The picture goes on mirrored past its edges over the whole canvas, so a pan, zoom, turn or shake never shows an empty border'),
  shake: obj({
    strength: num('How far, 0..100; 0 takes the shake off', { min: 0, max: 100 }), speed: num('Shakes per second (default 8)', { min: 0.1, max: 60 }), rotation: num('How much it turns, 0..100 (default 20)', { min: 0, max: 100 }),
    fade: num('Calms down toward the end of the clip, 0..100 (default 0)', { min: 0, max: 100 }),
  }, [], 'Camera shake. shake.strength and shake.rotation can have keyframes'),
  echo: obj({
    count: int('How many copies; 0 takes them off', { min: 0, max: 12 }), delay: num('Seconds between two copies', { min: 0.01, max: 1 }), fade: num('How much weaker the last one is, 0..100 (default 80)', { min: 0, max: 100 }),
    color: str('Tint #rrggbb, "" = own colors'), size: num('Each copy in % of the one before (default 100)', { min: 50, max: 150 }), glow: bool('Add light instead of covering what is below'),
  }, [], 'Echo copies: ghosts that follow the clip a little later, behind it (cut the subject out to see them)'),
  model: obj({}, [], '3D model clips only, any of: ' + MODEL_FIELDS, true),
  graded: bool('Apply the project color look to this clip'),
  smooth: str('Smooth slow motion for clips slower than 1x', ['off', 'blend', 'flow']),
}, [], 'Only the fields you pass change');

const SIMPLE_KEYS = ['x', 'y', 'scale', 'rotation', 'opacity', 'fit', 'flipH', 'flipV', 'blend', 'volume', 'fadeIn', 'fadeOut', 'reverse', 'preservePitch', 'freeze', 'stabilize', 'removeBg', 'graded', 'smooth'] as const;

function applyProps(c: Clip, a: Args): Clip {
  const n: Clip = { ...c };
  if (a.mask) must(a.mask, MASK_IN, 'mask');
  if (a.chroma) must(a.chroma, CHROMA_IN, 'chroma');
  if (a.adjust) must(a.adjust, ADJUST_IN, 'adjust');
  if (a.text) must(a.text, TEXT_IN, 'text');
  if (a.text?.font) a.text = { ...a.text, font: asFont(a.text.font) };
  for (const k of SIMPLE_KEYS) if (a[k] !== undefined) (n as unknown as Args)[k] = a[k];
  if (a.shutter !== undefined || a.matteMedia !== undefined) {
    if (c.kind === 'audio' || c.kind === 'effect') fail(`shutter and matteMedia need a clip with a picture (${c.id} is ${c.kind})`);
  }
  if (a.shutter !== undefined) n.shutter = a.shutter || undefined;
  if (a.matteMedia !== undefined) {
    const m = a.matteMedia ? mediaItem(a.matteMedia) : null;
    if (m && m.kind !== 'video' && m.kind !== 'image') fail(`matteMedia must be a video or an image ("${m.name}" is ${m.kind})`);
    n.matteMedia = m?.name;
    // Without its file the cutout would go over to the AI; that has to be asked for.
    if (a.removeBg === undefined) n.removeBg = m ? true : c.matteMedia ? false : c.removeBg;
  }
  if (a.matte) {
    const m = { ...c.matte, ...a.matte } as Record<string, unknown>;
    for (const k of Object.keys(m)) if (!m[k] || m[k] === 'hide') delete m[k];
    n.matte = Object.keys(m).length ? m as Clip['matte'] : undefined;
  }
  if (a.shake) {
    if (c.kind === 'audio' || c.kind === 'effect') fail(`shake needs a clip with a picture (${c.id} is ${c.kind}; the effect "shake" works on a layer)`);
    const s = { strength: 30, speed: 8, rotation: 20, ...c.shake, ...a.shake };
    n.shake = s.strength || s.rotation ? s : undefined;
  }
  if (a.echo) {
    if (c.kind === 'audio' || c.kind === 'effect') fail(`echo needs a clip with a picture (${c.id} is ${c.kind})`);
    if (a.echo.color && !/^#[0-9a-f]{6}$/i.test(a.echo.color)) fail('echo.color must be #rrggbb');
    const e = { count: 5, delay: 0.08, ...c.echo, ...a.echo };
    if (!e.color) delete e.color;
    n.echo = e.count ? e : undefined;
  }
  if (a.crop) {
    n.crop = { ...c.crop, ...a.crop };
    if (n.crop.l + n.crop.r >= 0.99 || n.crop.t + n.crop.b >= 0.99) fail('That crop leaves nothing of the picture');
  }
  if (a.mask) n.mask = { ...c.mask, ...a.mask };
  if (a.chroma) n.chroma = { ...c.chroma, ...a.chroma };
  if (a.adjust) {
    const j = a.adjust;
    n.adjust = { ...c.adjust, ...j, lut: { ...c.adjust.lut, ...(j.lut ?? {}) } };
    // Partial wheels / curves / HSL only change the parts given.
    if (j.wheels) n.adjust.wheels = Object.fromEntries(Object.entries({ ...c.adjust.wheels, ...j.wheels }).map(([k, v]) => [k, { x: 0, y: 0, l: 0, ...(c.adjust.wheels as Args)?.[k], ...(v as Args) }])) as never;
    if (j.curves) n.adjust.curves = { ...c.adjust.curves, ...j.curves } as never;
    if (j.hsl) n.adjust.hsl = Object.fromEntries(Object.entries({ ...c.adjust.hsl, ...j.hsl }).map(([k, v]) => [k, { h: 0, s: 0, l: 0, ...(c.adjust.hsl as Args)?.[k], ...(v as Args) }])) as never;
  }
  if (a.model) {
    if (c.kind !== 'model') fail(`Clip ${c.id} is not a 3D model; "model" only applies to 3D model clips`);
    n.model = modelLook(c.model, a.model as Args, 'model');
  }
  if (a.text) {
    if (!c.text) fail(`Clip ${c.id} is not a text clip; "text" only applies to text clips`);
    n.text = { ...c.text!, ...a.text } as TextStyle;
  }
  if (a.reverse && c.kind !== 'video' && c.kind !== 'audio') fail(`reverse needs a video or audio clip (${c.id} is ${c.kind})`);
  const max = clipDur(n) / 2;
  if (a.fadeIn !== undefined) n.fadeIn = Math.min(max, a.fadeIn);
  if (a.fadeOut !== undefined) n.fadeOut = Math.min(max, a.fadeOut);
  return n;
}

const animRef = obj({ id: str('Animation id (list_animations), or "none" to remove'), duration: num('Seconds (default 0.5)', { min: 0.05, max: 10 }) }, ['id']);

// ---------------------------------------------------------------- tools

defineTools([
  {
    name: 'add_to_timeline', title: 'Add media to the timeline', label: (a) => `Adding ${a.media}`,
    input: obj({
      media: str('Media name from list_media (or the name import_media returned)'),
      start: num('Timeline time in seconds. Default: videos/photos go at the end of the main video track, audio at the playhead.', { min: 0 }),
      track: str('Track id to place it on, or "new" for a new track (default: the main track for video, any free track otherwise)'),
      duration: num('Use only the first N seconds of the clip (photos: how long they show, default 5)', { min: 0.05 }),
      source_in: num('Start this many seconds into the source video/audio (default 0)', { min: 0 }),
    }, ['media']),
    description: 'Put an imported media file on the timeline. Without start/track, videos and photos are appended to the main video track (the first one also sets the canvas size if you haven\'t chosen one) and audio goes on a free audio track at the playhead. Returns the new clip.',
    run: (a) => {
      const item = mediaItem(a.media);
      const before = new Set(P().clips.map((c) => c.id));
      addMedia(item, a.start !== undefined || a.track ? { track: a.track ?? null, start: a.start ?? editor.get().time, exact: a.start !== undefined } : undefined);
      const c = P().clips.find((x) => !before.has(x.id));
      if (!c) fail('Could not add the clip');
      if (a.source_in !== undefined || a.duration !== undefined) {
        patchClips([c!.id], (x) => {
          let n = x;
          if (a.source_in !== undefined && x.kind !== 'image' && x.kind !== 'model') n = { ...n, in: Math.min(a.source_in, x.out - 0.05) };
          if (a.duration !== undefined) n = x.kind === 'image' || x.kind === 'model' ? { ...n, out: n.in + a.duration } : { ...n, out: Math.min(n.out, n.in + a.duration * (n.speed || 1)) };
          return n;
        });
        ownRoom([c!.id]);
      }
      return reply(`Added ${item.name} as ${c!.id}`, summaries([c!.id])[0]);
    },
  },
  {
    name: 'split_clip', title: 'Split clips', label: () => 'Splitting',
    input: obj({ time: num('Timeline time of the cut, seconds', { min: 0 }), clip_ids: ids('Clips to split (default: every clip under that time)') }, ['time']),
    description: 'Cut clips in two at a timeline time (the right part gets a new id; speed, keyframes and effects carry over). Use it to remove a middle part: split at both ends, then delete_clips the middle with ripple.',
    run: (a) => {
      const t = onFrame(a.time);
      const under = (c: Clip) => canCut(P(), c, t);
      const targets = a.clip_ids ? findClips(a.clip_ids).filter(under) : unlocked(P().clips).filter(under);
      if (!targets.length) fail(`No clip${a.clip_ids ? ' of those' : ''} spans ${t} s (a cut must be inside a clip)`);
      let made: { left: string; right: string }[] = [];
      setProject((p) => {
        const cut = splitClipsAt(p, new Set(targets.map((c) => c.id)), t);
        made = [...cut.right].map(([left, right]) => ({ left, right }));
        return cut.p;
      });
      return reply(`Split ${made.length} clip(s) at ${stamp(t)}`, made);
    },
  },
  {
    name: 'trim_clip', title: 'Trim a clip', label: () => 'Trimming',
    input: obj({
      clip_id: str('Clip id'),
      start: num('New start edge on the timeline (s); the source in point moves with it', { min: 0 }),
      end: num('New end edge on the timeline (s)', { min: 0 }),
      ripple: bool('Close/open the gap: later clips on the track move with the change (default false)'),
    }, ['clip_id']),
    description: 'Move a clip\'s left and/or right edge (timeline seconds), like dragging its edges. Video/audio can only extend as far as their source allows; neighbours stop the edge unless ripple is on. Returns the clip after trimming.',
    run: (a) => {
      if (a.start === undefined && a.end === undefined) fail('Give start and/or end');
      let c = findClip(a.clip_id);
      const notes: string[] = [];
      for (const side of ['l', 'r'] as const) {
        const want = side === 'l' ? a.start : a.end;
        if (want === undefined) continue;
        const p = P();
        c = findClip(a.clip_id, p);
        const { lo, hi } = trimRange(p, c, side, !!a.ripple);
        const edge = Math.max(lo, Math.min(hi, onFrame(want)));
        if (Math.abs(edge - onFrame(want)) > 1e-3) notes.push(`${side === 'l' ? 'start' : 'end'} limited to ${edge.toFixed(2)} s (source or neighbouring clip)`);
        const cc = c;
        setProject((p0) => clampTransitions(a.ripple ? rippleTrim(p0, cc, side, edge) : applyLinkage(p0, { ...p0, clips: p0.clips.map((x) => (x.id === cc.id ? trimClip(cc, side, edge) : x)) })));
      }
      return reply(`Trimmed ${a.clip_id}${notes.length ? ': ' + notes.join('; ') : ''}`, summaries([a.clip_id])[0]);
    },
  },
  {
    name: 'move_clip', title: 'Move a clip', label: () => 'Moving a clip',
    input: obj({ clip_id: str('Clip id'), start: num('New start time (s)', { min: 0 }), track: str('Track id to move it to (must be the same kind of track)') }, ['clip_id', 'start']),
    description: 'Move a clip to a new start time and optionally another track of the same type. Fails (with the nearest free time) if it would overlap another clip. Overlays linked to a main-track clip move with it.',
    run: (a) => {
      const p0 = P();
      const c = findClip(a.clip_id, p0);
      const track = a.track ?? c.track;
      const t = p0.tracks.find((x) => x.id === track);
      if (!t) fail(`No track ${track}`);
      if (!trackAccepts(t!, c.kind)) fail(`A ${c.kind} clip can't go on a ${t!.type} track`);
      if (t!.locked) fail(`Track ${track} is locked`);
      const dur = clipDur(c), start = onFrame(a.start);
      if (collides(p0, track, start, start + dur, new Set([c.id]))) {
        const near = freeStart(p0, track, start, dur, new Set([c.id]));
        // Next to a clip that ends between frames, only the frame after or before it is free.
        const free = near === null ? null : [toFrame, frameCeil, frameFloor].map((f) => f(near, fpsOf(p0))).find((s) => s >= 0 && !collides(p0, track, s, s + dur, new Set([c.id]))) ?? null;
        fail(`That overlaps another clip on the track${free !== null ? `; the nearest free start is ${free.toFixed(2)} s` : ''}. Use another track, or delete/trim the clip in the way.`);
      }
      setProject((q) => clampTransitions(applyLinkage(q, { ...q, clips: q.clips.map((x) => (x.id === c.id ? { ...x, start, track } : x)) })));
      return reply(`Moved ${c.id} to ${stamp(start)}`, summaries([c.id])[0]);
    },
  },
  {
    name: 'delete_clips', title: 'Delete clips', destructive: true, label: () => 'Deleting clips',
    input: obj({ clip_ids: ids(), ripple: bool('Close the gaps: later clips on the same tracks slide left (default false)') }, ['clip_ids']),
    description: 'Remove clips from the timeline (the media stays in the library). With ripple, later clips close the gap.',
    run: (a) => {
      findClips(a.clip_ids);
      removeClips(a.clip_ids, !!a.ripple);
      return text(`Deleted ${a.clip_ids.length} clip(s)${a.ripple ? ' and closed the gaps' : ''}`);
    },
  },
  {
    name: 'duplicate_clips', title: 'Duplicate clips', label: () => 'Duplicating',
    input: obj({ clip_ids: ids() }, ['clip_ids']),
    description: 'Copy clips; each copy goes right after its original on the same track (first free spot).',
    run: (a) => {
      findClips(a.clip_ids);
      actions.duplicateClips(a.clip_ids);
      const added = editor.get().selection;
      return reply(`Made ${added.length} copies`, summaries(added));
    },
  },
  {
    name: 'set_clip_properties', title: 'Set clip properties', label: () => 'Adjusting clips',
    input: obj({ clip_ids: ids(), properties: PROPS }, ['clip_ids', 'properties']),
    description: 'Change settings of clips: transform, opacity, blend, crop, mask, green screen, color adjust, text style, volume, fades, speed or speed ramp, reverse, freeze, stabilize, background removal. Only the fields you pass change; values are set (not added) and replace keyframes (use set_keyframes to animate).',
    run: (a) => {
      let clips = findClips(a.clip_ids);
      const pr = a.properties as Args;
      if (!Object.keys(pr).length) fail('properties is empty');
      const timing = (['speed', 'speed_curve', 'reverse', 'freeze'] as const).find((k) => pr[k]);
      const keyed = timing && clips.find(remapped);
      if (keyed) fail(`${timing} has no effect on ${keyed.id}: it has time keyframes. Change those, or remove them with set_keyframes property "time" mode "clear"`);
      // A still has no speed: unfreeze first when both come in one call.
      if (pr.freeze === false && clips.some((c) => c.freeze)) {
        const set = new Set(clips.map((c) => c.id));
        setProject((p) => ({ ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, freeze: false } : c)) }));
        clips = findClips(a.clip_ids);
      }
      if (pr.speed !== undefined) {
        const timed = clips.filter((c) => (c.kind === 'video' || c.kind === 'audio') && !c.freeze);
        if (!timed.length) fail('speed only applies to video and audio clips');
        setSpeed(pr.speed, timed.map((c) => c.id));
      }
      if (pr.speed_curve !== undefined) {
        const def = SPEED_CURVES.find((c) => c.id === pr.speed_curve);
        const timed = clips.filter((c) => (c.kind === 'video' || c.kind === 'audio') && !c.freeze);
        if (!timed.length) fail('speed_curve only applies to video and audio clips');
        for (const c of timed) retime(c.id, { curve: def ? def.pts.map((q) => ({ ...q })) : null }, true);
      }
      const rest = { ...pr };
      delete rest.speed;
      delete rest.speed_curve;
      if (Object.keys(rest).length) {
        // Overwrite keyframed numeric props so the value sticks.
        patchClips(a.clip_ids, (c) => {
          const n = applyProps(c, rest);
          const kf = { ...n.kf };
          for (const k of ['x', 'y', 'scale', 'rotation', 'opacity', 'volume']) if (rest[k] !== undefined) delete kf[k];
          if (rest.adjust) for (const k of Object.keys(rest.adjust)) delete kf[`adjust.${k}`];
          if (rest.model) for (const k of Object.keys(rest.model)) for (const p of Object.keys(kf)) if (p === `model.${k}` || p.startsWith(`model.${k}.`)) delete kf[p];
          return { ...n, kf };
        });
        if (rest.stabilize && rest.stabilize !== 'off') for (const id of a.clip_ids) ensureStab(findClip(id));
      }
      return reply(`Updated ${a.clip_ids.length} clip(s)`, summaries(a.clip_ids));
    },
  },
  {
    name: 'set_keyframes', title: 'Set keyframes', label: () => 'Animating',
    input: obj({
      clip_id: str('Clip id'),
      property: str('Numeric property path: x, y, scale, rotation, opacity, volume, audio.pan, adjust.brightness (any adjust field), mask.feather, mask.cx, crop.l, effects.0.params.<key>, effect.params.<key>, transition.params.<key>, model.yaw, audio.fx.<index>.params.<key> (audio effect params, see list_audio_effects: `moves`; index = place in the rack, from 0) ... or "time" (video clips): time remap, the value is the second of the SOURCE file shown at that moment'),
      keyframes: arr(KEY_ITEM, 'Keyframes, times in seconds from the clip start (below 0 or past the end: for its transitions)', { max: MAX_KEYS }),
      mode: str('replace (default) the property\'s keyframes, merge with existing ones, or clear them', ['replace', 'merge', 'clear']),
    }, ['clip_id', 'property']),
    description: 'Animate a clip property over time with keyframes (times are relative to the clip start). E.g. a slow zoom: property "scale", keyframes [{time:0,value:100},{time:5,value:115}]. mode "clear" removes the animation. Property "time" plays a video clip at any speed, held or backwards, e.g. [{time:0,value:2},{time:1,value:4},{time:3,value:3}] = 2x forwards, then 0.5x backwards; it replaces speed, curve, reverse and freeze, the clip keeps its length and its own sound is silent. Slow parts: set_clip_properties smooth "flow" draws in-between frames. Many at once, beat times or sampled curves: set_keyframes_batch.',
    run: (a) => {
      const c = findClip(a.clip_id);
      checkProperty(P(), c, a.property);
      const mode = a.mode ?? 'replace';
      if (mode !== 'clear' && !a.keyframes?.length) fail('Give keyframes (or mode "clear")');
      const keys = mode === 'clear' ? [] : readKeys(c, a.property, a.keyframes, round);
      patchClips([c.id], (x) => keyClip(x, a.property, keys, mode));
      if (a.property === 'time') {
        const now = findClip(c.id);
        return mode === 'clear' ? reply('Removed the time remap: the clip plays at a constant speed again', summaries([c.id])[0])
          : reply(`Time remap with ${now.kf.time.length} keyframes: the clip is ${r3(clipDur(now))} s long and has no sound of its own`, now.kf.time);
      }
      return reply(mode === 'clear' ? `Removed the ${a.property} animation` : `${a.property} now has ${findClip(c.id).kf[a.property]?.length ?? 0} keyframes`, findClip(c.id).kf[a.property] ?? []);
    },
  },
  {
    name: 'apply_effect', title: 'Apply a video effect', label: (a) => `Adding ${effectById(a.effect_id)?.name ?? 'an effect'}`,
    input: obj({
      effect_id: str('Effect id from list_effects, or a custom shader (sh:...)'),
      clip_ids: ids('Clips to add it to. Leave out (the usual way) to add a layer on the timeline that affects everything below it.'),
      style: str('Named style of the effect (see list_effects), e.g. "Red filter" for bw; params go on top of it'),
      params: obj({}, [], 'Effect params by key (see list_effects); others keep their defaults', true),
      start: num('Adjustment layer: start time (default: the playhead)', { min: 0 }),
      duration: num('Adjustment layer: length in seconds (default 3)', { min: 0.1 }),
      inputs: obj({}, [], 'Custom shaders: extra pictures by input key, {clip} or {media, time}', true),
      render_scale: num('Custom shaders: draw at this part of the size and enlarge (0.5, 0.25): lighter', { min: 0.1, max: 1 }),
    }, ['effect_id']),
    description: 'Add a video effect (glow, blur, VHS, glitch, shake, film grain...) as a layer on the timeline that changes everything below it over a time range, like the Effects tab. With clip_ids it goes into those clips\' own effect stack instead.',
    run: async (a) => {
      const sh = isShaderId(a.effect_id) ? await useShader(a.effect_id, 'effect') : null;
      const def = effectById(a.effect_id);
      if (!sh && !def) fail(`No effect "${a.effect_id}" (list_effects)`);
      if (!sh && a.inputs) fail('Only custom shaders (sh:...) take inputs');
      const style = a.style ? def?.styles?.find((s) => s.name.toLowerCase() === String(a.style).toLowerCase()) : undefined;
      const name = sh?.name ?? def!.name;
      if (a.style && !style) fail(def?.styles ? `${name} has no style "${a.style}". Styles: ${def.styles.map((s) => s.name).join(', ')}` : `${name} has no styles`);
      if (!sh && a.params) must(a.params, obj(Object.fromEntries(def!.params.map((p) => [p.key, num('', { min: p.min, max: p.max })]))), 'params');
      const ref: EffectRef = { id: a.effect_id, ...(sh ? shaderValues(sh, a, { params: shaderDefaults(sh) }) : { params: { ...(style ? styleParams(def!, style.p) : defaultParams(def!)), ...(a.params ?? {}) } }) };
      if (a.clip_ids) {
        const clips = findClips(a.clip_ids).filter((c) => c.kind !== 'audio');
        if (!clips.length) fail('Effects need visual clips (not audio)');
        patchClips(clips.map((c) => c.id), (c) => ({ ...c, effects: [...c.effects, ref] }));
        return reply(`Added ${name} to ${clips.length} clip(s)`, summaries(clips.map((c) => c.id)));
      }
      const id = addEffectClip(ref.id, { start: a.start ?? editor.get().time });
      if (!id) fail('Could not add the effect layer');
      patchClips([id!], (c) => ({ ...c, out: c.in + (a.duration ?? c.out - c.in), effect: ref }));
      ownRoom([id!]);
      return reply(`Added a ${name} adjustment layer`, summaries([id!])[0]);
    },
  },
  {
    name: 'remove_effects', title: 'Remove video effects', label: () => 'Removing effects',
    input: obj({ clip_ids: ids(), effect_id: str('Only this effect (default: all of the clip\'s effects)') }, ['clip_ids']),
    description: 'Remove effects from clips (their own effect stack). Delete an adjustment layer with delete_clips.',
    run: (a) => {
      findClips(a.clip_ids);
      patchClips(a.clip_ids, (c) => ({ ...c, ...withEffects(c, c.effects.flatMap((e, i) => (a.effect_id && e.id !== a.effect_id ? [i] : []))) }));
      return text(`Removed ${a.effect_id ?? 'all effects'} from ${a.clip_ids.length} clip(s)`);
    },
  },
  {
    name: 'apply_transition', title: 'Apply a transition', label: (a) => `Adding ${transitionById(a.transition_id)?.name ?? 'a transition'}`,
    input: obj({
      transition_id: str('Transition id from list_transitions, a custom shader (sh:...), or "none" to remove'),
      clip_id: str('The clip AFTER the cut (the transition leads into it from the touching clip before it)'),
      time: num('Or: use the cut nearest this timeline time'),
      all: bool('Apply to every cut on the timeline'),
      duration: num(`Seconds (default ${DEFAULT_TRANSITION_DUR}; limited by the clip lengths)`, { min: 0.1, max: 5 }),
      align: num('Share of it before the cut: 0.5 = centered (default), 1 = ends on the cut, 0 = starts there', { min: 0, max: 1 }),
      params: obj({}, [], 'Custom shaders: params by key', true),
      inputs: obj({}, [], 'Custom shaders: extra pictures by input key, {clip} or {media, time}', true),
      render_scale: num('Custom shaders: draw at this part of the size and enlarge (0.5, 0.25): lighter', { min: 0.1, max: 1 }),
    }, ['transition_id']),
    description: 'Put a transition (fade, dissolve, slide, zoom, glitch...) on a cut between two clips that touch on the same track. Choose the cut by clip_id (the incoming clip), by time, or all=true for every cut. Without any, the cut nearest the playhead.',
    run: async (a) => {
      const none = a.transition_id === 'none';
      const sh = isShaderId(a.transition_id) ? await useShader(a.transition_id, 'transition') : null;
      if (!sh && (a.params || a.inputs)) fail('Only custom shaders (sh:...) take params and inputs');
      if (!none && !sh && !transitionById(a.transition_id)) fail(`No transition "${a.transition_id}" (list_transitions)`);
      const name = sh?.name ?? transitionById(a.transition_id)?.name;
      const put = (c: Clip, dur: number): Clip => {
        const same = c.transition?.id === a.transition_id, align = a.align ?? (same ? c.transition?.align : undefined);
        const extra = sh ? shaderValues(sh, a, same ? { params: { ...shaderDefaults(sh), ...c.transition!.params }, inputs: c.transition!.inputs } : { params: shaderDefaults(sh) }) : {};
        // Another transition's own keyframes mean nothing to this one.
        const kf = same ? c.kf : Object.fromEntries(Object.entries(c.kf).filter(([k]) => !k.startsWith('transition.')));
        return { ...c, kf, transition: { id: a.transition_id, dur, ...(align !== undefined ? { align } : {}), ...extra } };
      };
      const p = P();
      const cuts = cutsOf(p);
      if (a.all) {
        if (none) { clearTransitions(); return text('Removed all transitions'); }
        if (!cuts.length) fail('There are no cuts: transitions need two clips touching on a track');
        const want = a.duration ?? DEFAULT_TRANSITION_DUR;
        const durs = new Map(cuts.map((k) => [k.to.id, Math.max(0.1, Math.min(want, clipDur(k.from), clipDur(k.to)))]));
        setProject((q) => ({ ...q, clips: q.clips.map((c) => (durs.has(c.id) ? put(c, durs.get(c.id)!) : c)) }));
        return reply(`Added ${name} to ${cuts.length} cut(s)`, cuts.map((k) => ({ into: k.to.id, at: r3(k.t) })));
      }
      let into: Clip | null = null;
      if (a.clip_id) into = findClip(a.clip_id);
      else if (a.time !== undefined) {
        if (!cuts.length) fail('There are no cuts: transitions need two clips touching on a track');
        into = cuts.reduce((b, k) => (Math.abs(k.t - a.time) < Math.abs(b.t - a.time) ? k : b)).to;
      } else into = targetCut(p, editor.get().time, editor.get().selectedTransition)?.to ?? null;
      if (!into) fail('No cut found: place two clips side by side on a track first');
      if (none) { patchClips([into!.id], (c) => ({ ...c, transition: null })); return text(`Removed the transition into ${into!.id}`); }
      if (maxTransitionDur(p, into!) <= 0) fail(`Clip ${into!.id} doesn't touch a clip before it on its track, so there is no cut to put a transition on`);
      patchClips([into!.id], (c) => put(c, Math.min(maxTransitionDur(p, c), Math.max(0.1, a.duration ?? c.transition?.dur ?? DEFAULT_TRANSITION_DUR))));
      editor.set({ selectedTransition: into!.id, selection: [] });
      const c = findClip(into!.id);
      return reply(`Added ${name} (${c.transition?.dur.toFixed(2)} s) at ${stamp(c.start)}`, { into: c.id, transition: c.transition });
    },
  },
  {
    name: 'apply_animation', title: 'Animate clips in/out', label: () => 'Adding animation',
    input: obj({ clip_ids: ids(), in: animRef, out: animRef, loop: obj({ id: str('Loop animation id, or "none"'), speed: num('Loops per second-ish multiplier (default 1)', { min: 0.1, max: 10 }) }, ['id']) }, ['clip_ids']),
    description: 'Entrance (in), exit (out) and looping animations for clips: fade, pop, slide, zoom, typewriter (text), pulse, float... Ids from list_animations.',
    run: (a) => {
      const clips = findClips(a.clip_ids);
      const pick = (r: Args | undefined, kind: 'in' | 'out' | 'loop') => {
        if (!r || r.id === 'none') return r ? null : undefined;
        const d = ANIMATIONS.find((x) => x.id === r.id);
        if (!d || !d.kinds.includes(kind)) fail(`"${r.id}" is not a${kind === 'in' ? 'n in' : kind === 'out' ? 'n out' : ' loop'} animation (list_animations)`);
        if (d!.textOnly && clips.some((c) => c.kind !== 'text')) fail(`"${r.id}" only works on text clips`);
        return kind === 'loop' ? { id: r.id, speed: r.speed ?? 1 } : { id: r.id, dur: r.duration ?? 0.5 };
      };
      const ins = pick(a.in, 'in'), outs = pick(a.out, 'out'), loop = pick(a.loop, 'loop');
      patchClips(a.clip_ids, (c) => {
        const anim = { ...c.anim };
        if (ins !== undefined) { if (ins) anim.in = { id: ins.id, dur: Math.min((ins as { dur: number }).dur, clipDur(c)) }; else delete anim.in; }
        if (outs !== undefined) { if (outs) anim.out = { id: outs.id, dur: Math.min((outs as { dur: number }).dur, clipDur(c)) }; else delete anim.out; }
        if (loop !== undefined) { if (loop) anim.loop = loop as { id: string; speed: number }; else delete anim.loop; }
        return { ...c, anim };
      });
      return reply(`Animated ${clips.length} clip(s)`, summaries(a.clip_ids));
    },
  },
  {
    name: 'add_text', title: 'Add text', label: (a) => `Adding text “${String(a.text ?? '').slice(0, 24)}”`,
    input: obj({
      text: str('The words (use \\n for a new line)'),
      style: str('Look, preset or title id from list_text_styles (default "title")'),
      start: num('Timeline time (default: the playhead)', { min: 0 }),
      duration: num(`Seconds (default ${TEXT_DURATION})`, { min: 0.1 }),
      x: num('Center x 0..1 (default from the style, usually 0.5)', POS),
      y: num('Center y 0..1 (0 = top; e.g. 0.15 top title, 0.5 middle, 0.82 lower third)', POS),
      size: num('Font size in px on a 1080p canvas', { min: 6, max: 600 }),
      color: color('Text color #rrggbb'),
      font: str('Font name from list_fonts, e.g. "Bebas Neue"'),
      bold: bool('Bold'),
      align: str('Alignment', ['left', 'center', 'right']),
      background: str('Box behind the text: a #rrggbb color, or "none"'),
      style_overrides: obj({}, [], `Any other text fields: ${TEXT_FIELDS}`, true),
      animation_in: str('Entrance animation id (list_animations), e.g. "fade", "pop", "typewriter"'),
      animation_out: str('Exit animation id'),
    }, ['text']),
    description: 'Add a text clip (title, subtitle, label, call to action) on a text track, with a look from list_text_styles and optional overrides. Multi-clip titles (e.g. countdown) keep their own words. For designed lower thirds with shapes, use apply_template.',
    run: (a) => {
      const styleId = a.style ?? 'title';
      const preset = TEXT_PRESETS.find((t) => t.id === styleId);
      const specs = preset
        ? [{ text: { ...DEFAULT_TEXT, ...preset.style }, x: preset.x ?? 0.5, y: preset.y, at: 0, dur: TEXT_DURATION, anim: {} }]
        : textClipsFor(styleId, TEXT_DURATION);
      if (!specs) fail(`No text style "${styleId}" (list_text_styles)`);
      const dur = a.duration ?? TEXT_DURATION;
      const single = specs!.length === 1;
      const start = Math.max(0, a.start ?? editor.get().time);
      if (a.style_overrides) must(a.style_overrides, TEXT_IN, 'style_overrides');
      const ov: Partial<TextStyle> = { ...(a.style_overrides ?? {}) };
      if (a.size !== undefined) ov.size = a.size;
      if (a.color) ov.color = a.color;
      if (a.font) ov.font = a.font;
      if (ov.font) ov.font = asFont(ov.font);
      if (a.bold !== undefined) ov.bold = a.bold;
      if (a.align) ov.align = a.align;
      if (a.background && a.background !== 'none') must(a.background, color(''), 'background');
      if (a.background) Object.assign(ov, a.background === 'none' ? { background: false } : { background: true, bgColor: a.background });
      for (const k of [a.animation_in, a.animation_out]) if (k && !ANIMATIONS.some((x) => x.id === k)) fail(`No animation "${k}" (list_animations)`);
      const made: string[] = [];
      setProject((p0) => {
        const span = single ? dur : Math.max(...specs!.map((s) => s.at + s.dur));
        const { p, track } = freeTrackFor(p0, 'text', start, span);
        const clips = specs!.map((s, i) => {
          const anim = { ...s.anim };
          if (a.animation_in) anim.in = { id: a.animation_in, dur: 0.5 };
          if (a.animation_out) anim.out = { id: a.animation_out, dur: 0.4 };
          const content = single || i === 0 ? String(a.text) : s.text.content;
          return newClip('text', track, start + s.at, single ? dur : s.dur, { text: { ...s.text, ...ov, content }, x: a.x ?? s.x, y: a.y ?? s.y, anim });
        });
        made.push(...clips.map((c) => c.id));
        return { ...p, clips: [...p.clips, ...clips] };
      });
      select(made.slice(0, 1), true);
      return reply(`Added text at ${stamp(start)}`, summaries(made));
    },
  },
  {
    name: 'apply_template', title: 'Insert a template', label: (a) => `Adding ${templateById(a.template_id)?.name ?? 'a template'}`,
    input: obj({
      template_id: str('Template id from list_templates'),
      start: num('Timeline time (default: the playhead)', { min: 0 }),
      texts: arr({ type: 'string' }, 'Replacement words for the template\'s text lines, in order (see list_templates texts); missing ones keep the sample words'),
      duration: num('Seconds it stays (default: the template length)', { min: 0.5 }),
    }, ['template_id']),
    description: 'Insert a designed overlay (lower third with name and role, title card, subscribe button, quote card, chapter title, info card): text plus shapes, animated, sized to the canvas. Pass your words in texts, e.g. ["Alex Rivera", "Founder"] for a lower third. Lower thirds sit where captions usually are: check with render_frame and move captions (style_captions position "top" or "middle") if they overlap.',
    run: (a) => {
      if (!templateById(a.template_id)) fail(`No template "${a.template_id}" (list_templates)`);
      const made = insertTemplate(a.template_id, { start: a.start ?? editor.get().time }, a.texts);
      if (!made.length) fail('Could not insert the template');
      if (a.duration) {
        const set = new Set(made);
        const t0 = Math.min(...P().clips.filter((c) => set.has(c.id)).map((c) => c.start));
        patchClips(made, (c) => ({ ...c, out: c.in + Math.max(0.2, t0 + a.duration - c.start) }));
        ownRoom(made);
      }
      return reply(`Inserted ${templateById(a.template_id)!.name} (${made.length} clips)`, summaries(made));
    },
  },
  {
    name: 'apply_layout', title: 'Split screen / picture in picture', label: () => 'Arranging a layout',
    input: obj({
      layout_id: str('Layout id from list_layouts'),
      clip_ids: ids('Two or more videos/photos on different tracks, bottom track first (default: the pictures under the playhead)'),
      gap: num('Space between cells, px on a 1080 short side (default 0)', { min: 0, max: 200 }),
      radius: num('Corner radius px (default 0)', { min: 0, max: 400 }),
      fit: str('fill = crop to fill each cell (default), fit = whole picture inside', ['fill', 'fit']),
      pip_size: num('Inset size, % of the short side (pip layouts, default 34)', { min: 10, max: 80 }),
      color: color('Background color behind gaps, #rrggbb'),
    }, ['layout_id']),
    description: 'Arrange overlapping clips as a split screen, grid or picture-in-picture (moves, scales and crops each clip; still editable afterwards).',
    run: (a) => {
      if (!layoutById(a.layout_id)) fail(`No layout "${a.layout_id}" (list_layouts)`);
      const s = editor.get();
      const clips = a.clip_ids ? findClips(a.clip_ids).filter((c) => c.kind === 'video' || c.kind === 'image') : layoutTargets(s.project, s.selection, s.time);
      if (clips.length < 2) fail('Layouts need two or more videos or photos on different tracks that overlap in time');
      const o = { ...DEFAULT_LAYOUT_OPTIONS, ...(a.gap !== undefined ? { gap: a.gap } : {}), ...(a.radius !== undefined ? { radius: a.radius } : {}), ...(a.fit ? { fit: a.fit } : {}), ...(a.pip_size ? { pipSize: a.pip_size } : {}), ...(a.color ? { color: a.color } : {}) };
      const n = applyLayout(a.layout_id, clips, o);
      if (!n) fail('Could not apply the layout');
      return reply(`Arranged ${n} clips as ${layoutById(a.layout_id)!.name}`, summaries(clips.map((c) => c.id)));
    },
  },
  {
    name: 'add_sticker', title: 'Add a sticker', label: () => 'Adding a sticker',
    input: obj({
      sticker_id: str('Sticker id from list_stickers'),
      start: num('Timeline time (default: the playhead)', { min: 0 }),
      duration: num('Seconds (default 3)', { min: 0.1 }),
      x: num('Center x 0..1', POS), y: num('Center y 0..1', POS), scale: num('Size % (default 100)', { min: 1, max: 1000 }),
    }, ['sticker_id']),
    description: 'Add a built-in sticker (emoji, arrow, shape) as an overlay.',
    run: (a) => {
      if (!stickerById(a.sticker_id)) fail(`No sticker "${a.sticker_id}" (list_stickers)`);
      const id = addSticker(a.sticker_id, { start: a.start ?? editor.get().time });
      if (!id) fail('Could not add the sticker');
      patchClips([id!], (c) => ({ ...c, ...(a.duration ? { out: c.in + a.duration } : {}), ...(a.x !== undefined ? { x: a.x } : {}), ...(a.y !== undefined ? { y: a.y } : {}), ...(a.scale ? { scale: a.scale } : {}) }));
      ownRoom([id!]);
      return reply('Added the sticker', summaries([id!])[0]);
    },
  },
  {
    name: 'set_canvas', title: 'Set the canvas', label: (a) => (a.aspect ? `Canvas ${a.aspect}` : 'Canvas settings'),
    input: obj({
      aspect: str('Shape', ASPECT_PRESETS.map((x) => x.value)),
      resolution: int('Short side in px (default: keep the current short side), e.g. 1080', { min: 144, max: 4320 }),
      width: int('Exact width (with height, instead of aspect)', { min: 16, max: 8192 }),
      height: int('Exact height', { min: 16, max: 8192 }),
      fps: num('Frame rate', { min: 1, max: 120 }),
      background: color('Background color #rrggbb (shows behind letterboxed clips)'),
      background_mode: str('color, blur (a blurred copy of the picture fills the bars), image, or transparent (nothing: kept as alpha by prores4444 / webm / png exports)', ['color', 'blur', 'image', 'transparent']),
      background_blur: num('0..100 for blur mode', { min: 0, max: 100 }),
      hdr: bool('Keep light above white between layers, effects and blends (cut only in the finished picture): for glows, flares and custom shaders that go above 1'),
    }),
    description: 'Change the project canvas: aspect (9:16 for TikTok/Reels/Shorts, 16:9 YouTube, 1:1, 4:5...), resolution, frame rate, what fills the empty area and float light (hdr). The song tempo is set with set_beat_grid. Clips keep their framing: a 16:9 video on a 9:16 canvas shows small with bars. Follow with auto_reframe (keeps the subject in frame) or set_clip_properties fit "cover", or background_mode "blur". Set the canvas before adding text and templates: overlays keep their x/y fractions, so ones placed for another shape can end up off-frame.',
    run: (a) => {
      setProject((p) => {
        const c = { ...p.canvas, auto: false };
        if (a.width && a.height) { c.w = Math.round(a.width / 2) * 2; c.h = Math.round(a.height / 2) * 2; }
        else if (a.aspect || a.resolution) {
          const asp = a.aspect ?? aspectOf(p.canvas) ?? `${p.canvas.w}:${p.canvas.h}`;
          Object.assign(c, canvasFor(asp, a.resolution ?? Math.min(p.canvas.w, p.canvas.h)));
        }
        if (a.fps) c.fps = a.fps;
        if (a.background) c.background = a.background;
        if (a.background_mode) c.bgMode = a.background_mode;
        if (a.background_blur !== undefined) c.bgBlur = a.background_blur;
        if (a.hdr !== undefined) c.hdr = a.hdr;
        return { ...p, canvas: c };
      }, 'canvas');
      const c = P().canvas;
      return reply(`Canvas is ${c.w}×${c.h}${aspectOf(c) ? ` (${aspectOf(c)})` : ''} at ${c.fps} fps`, c);
    },
  },
  {
    name: 'add_marker', title: 'Add a marker', label: () => 'Adding a marker',
    input: obj({ time: num('Timeline time (s)', { min: 0 }), note: str('Label (markers with notes become YouTube chapters in the export)'), color: color('#rrggbb') }, ['time']),
    description: 'Add a timeline marker with an optional note. Markers with notes are written as YouTube chapters next to exported videos.',
    run: (a) => {
      const id = addMarker(a.time, a.color ?? MARKER_COLORS[0]);
      if (a.note || a.color) updateMarker(id, { ...(a.note ? { note: a.note } : {}), ...(a.color ? { color: a.color } : {}) });
      return reply(`Marker at ${stamp(a.time)}`, P().markers.find((m) => m.id === id));
    },
  },
  {
    name: 'delete_markers', title: 'Delete markers', destructive: true,
    input: obj({ marker_ids: arr({ type: 'string' }, 'Marker ids'), all: bool('Delete every marker') }),
    description: 'Remove markers by id, or all of them.',
    run: (a) => {
      if (!a.all && !a.marker_ids?.length) fail('Give marker_ids or all=true');
      const gone = new Set<string>(a.marker_ids ?? []);
      setProject((p) => ({ ...p, markers: a.all ? [] : p.markers.filter((m) => !gone.has(m.id)) }));
      return text('Markers removed');
    },
  },
  {
    name: 'set_track', title: 'Set track options', label: () => 'Track settings',
    input: obj({
      track_id: str('Track id'), name: str('New name'), hidden: bool('Hide the track (picture)'), muted: bool('Mute the track'),
      solo: bool('Solo: only soloed tracks are heard'), volume: num('Track fader in dB (0 = unchanged)', { min: -60, max: 12 }), pan: num('-100 left .. 100 right', { min: -100, max: 100 }),
      locked: bool('Lock the track: its clips can\'t be selected or edited (by you or the user) until unlocked'),
      index: int('Move the track to this position, 0 = top layer (drawn on top)', { min: 0 }),
      height: int('Row height in the timeline, pixels (26–160)', { min: 26, max: 160 }),
    }, ['track_id']),
    description: 'Rename, lock, reorder, hide, mute, solo or set the volume/pan of a whole track.',
    run: (a) => {
      const t = P().tracks.find((x) => x.id === a.track_id);
      if (!t) fail(`No track ${a.track_id}. describe_timeline lists the track ids.`);
      if (a.name !== undefined && !a.name.trim()) fail('The track name is empty');
      const patch: Args = {};
      for (const k of ['name', 'hidden', 'muted', 'solo', 'volume', 'pan']) if (a[k] !== undefined) patch[k] = a[k];
      if (Object.keys(patch).length) setProject((p) => ({ ...p, tracks: p.tracks.map((x) => (x.id === a.track_id ? { ...x, ...patch } : x)) }));
      if (a.locked !== undefined) setTrackLocked(a.track_id, a.locked);
      if (a.index !== undefined) moveTrackTo(a.track_id, a.index);
      if (a.height !== undefined) setTrackHeight(a.track_id, a.height);
      const p = P();
      return reply(`Track "${p.tracks.find((x) => x.id === a.track_id)!.name}" updated (position ${p.tracks.findIndex((x) => x.id === a.track_id)} of ${p.tracks.length})`, p.tracks.find((x) => x.id === a.track_id));
    },
  },
  {
    name: 'select_clips', title: 'Select clips', readOnly: true,
    input: obj({ clip_ids: arr({ type: 'string' }, 'Clip ids (empty = clear the selection)') }, ['clip_ids']),
    description: 'Select clips in the editor so the user sees them highlighted (and the inspector shows the first).',
    run: (a) => { findClips(a.clip_ids); select(a.clip_ids, true); return text(`Selected ${a.clip_ids.length} clip(s)`); },
  },
  {
    name: 'seek', title: 'Move the playhead', readOnly: true,
    input: obj({ time: num('Timeline time (s)', { min: 0 }) }, ['time']),
    description: 'Move the playhead (the viewer shows that frame to the user).',
    run: (a) => { seek(a.time); return text(`Playhead at ${stamp(editor.get().time)}`); },
  },
  {
    name: 'play', title: 'Play', readOnly: true, input: obj({ from: num('Start time (default: the playhead)', { min: 0 }) }),
    description: 'Start playback in the editor (for the user to watch).',
    run: (a) => { if (a.from !== undefined) seek(a.from); engine.play(); return text('Playing'); },
  },
  {
    name: 'pause', title: 'Pause', readOnly: true, input: obj({}),
    description: 'Pause playback.',
    run: () => { engine.pause(); return text(`Paused at ${stamp(editor.get().time)}`); },
  },
  {
    name: 'undo', title: 'Undo', readOnly: true,
    input: obj({ steps: int('How many steps (default 1). Each tool call is one step.', { min: 1, max: 50 }) }),
    description: 'Undo the last edit(s), yours or the user\'s (same history as Cmd+Z).',
    run: (a) => {
      let n = 0;
      for (let i = 0; i < (a.steps ?? 1) && editor.get().past.length; i++) { undo(); n++; }
      return text(n ? `Undid ${n} step(s)` : 'Nothing to undo');
    },
  },
  {
    name: 'redo', title: 'Redo', readOnly: true,
    input: obj({ steps: int('How many steps (default 1)', { min: 1, max: 50 }) }),
    description: 'Redo what undo took back.',
    run: (a) => {
      let n = 0;
      for (let i = 0; i < (a.steps ?? 1) && editor.get().future.length; i++) { redo(); n++; }
      return text(n ? `Redid ${n} step(s)` : 'Nothing to redo');
    },
  },
  {
    name: '_after_import', title: 'After import', hidden: true,
    input: obj({ names: arr({ type: 'string' }, 'names'), problems: arr({ type: 'string' }, 'problems'), add_to_timeline: bool('add'), start: num('start') }, ['names'], undefined, true),
    description: 'Refresh the media list after the server copied files in (internal).',
    run: async (a) => {
      await refreshMedia();
      editor.set({ leftTab: 'media' });
      const added: string[] = [];
      if (a.add_to_timeline) {
        for (const name of a.names) {
          const item = editor.get().media.find((m) => m.name === name);
          if (!item || item.error) continue;
          const before = new Set(P().clips.map((c) => c.id));
          addMedia(item, item.kind === 'audio' && a.start !== undefined ? { track: null, start: a.start, exact: true } : undefined);
          const c = P().clips.find((x) => !before.has(x.id));
          if (c) added.push(c.id);
        }
      }
      const media = editor.get().media.filter((m) => a.names.includes(m.name)).map((m) => ({ name: m.name, kind: m.kind, duration: r3(m.duration), ...(m.kind !== 'audio' ? { w: m.width, h: m.height } : {}), ...(m.error ? { error: m.error } : {}) }));
      const note = a.problems?.length ? ` Not imported: ${a.problems.join('; ')}` : '';
      return reply(`Imported ${a.names.length} file(s)${added.length ? ` and added ${added.length} clip(s) to the timeline` : ''}.${note}`, { media, clips: summaries(added), duration: r3(projectDuration(P())) });
    },
  },
]);
