// Compact views of the project for assistants: JSON summaries and a readable
// timeline description. Only non-default clip settings are included.

import { editor, projectMediaNames } from '../editor';
import { Clip, DEFAULT_CLIP_AUDIO, Project, aspectOf, clipDur, clipEnd, filterName, isFilter, projectDuration, remapped } from '../project';
import { sourceSpan } from '../anim';
import { effectById } from '../effects';
import { transitionById } from '../transitions';
import { mainTrack } from '../timeline-actions';
import { nestPath } from '../compound';
import { isShaderId } from '../shaders';
import { ToolError } from './registry';

export const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Name of an effect or transition, the project's own shaders included. */
export const nameOfFx = (id: string | undefined, p: Project = editor.get().project) => p.shaders?.[id ?? '']?.name ?? effectById(id ?? '')?.name ?? transitionById(id ?? '')?.name ?? id ?? '';

export function stamp(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

export function findClip(id: string, p: Project = editor.get().project): Clip {
  const c = p.clips.find((x) => x.id === id);
  if (!c) throw new ToolError(`No clip with id "${id}". Call get_project or describe_timeline for the current ids (ids change when clips are split).`);
  return c;
}

export function findClips(ids: string[], p: Project = editor.get().project): Clip[] {
  return ids.map((id) => findClip(id, p));
}

/** Clips a tool may pick by itself when none are named: not the ones on locked tracks. */
export function unlocked(clips: Clip[], p: Project = editor.get().project): Clip[] {
  const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));
  return clips.filter((c) => !locked.has(c.track));
}

export function clipSummary(c: Clip): Record<string, unknown> {
  const o: Record<string, unknown> = { id: c.id, kind: c.kind, track: c.track, start: r3(c.start), end: r3(clipEnd(c)), dur: r3(clipDur(c)) };
  if (c.media) { o.media = c.media; if (c.kind !== 'image' && c.kind !== 'model') { const { from, to } = sourceSpan(c); o.in = r3(from); o.out = r3(to); } }
  if (c.text) { o.text = c.text.content; if (c.text.preset) o.look = c.text.preset; }
  if (c.sticker) o.sticker = c.sticker.startsWith('qs:') ? 'shape' : c.sticker;
  if (isFilter(c)) o.filter = filterName(c);
  else if (c.effect) { o.effect = c.effect.id; if (isShaderId(c.effect.id)) o.shader = c.effect; }
  if (c.model) o.model = c.model.pieces ? { ...c.model, pieces: `${c.model.pieces.seeds.length} seeds` } : c.model;
  if (c.shutter) o.shutter = c.shutter;
  if (c.echo) o.echo = c.echo;
  if (c.shake) o.shake = c.shake;
  if (c.mirrorEdges) o.mirrorEdges = true;
  if (c.matte) { const { strokes, ...m } = c.matte; o.matte = strokes?.length ? { ...m, strokes: strokes.map((s) => ({ add: s.add, t: s.t, r: s.r })) } : m; }
  if (c.matteMedia) o.matteMedia = c.matteMedia;
  if (c.x !== 0.5 || c.y !== 0.5) { o.x = r3(c.x); o.y = r3(c.y); }
  if (c.scale !== 100) o.scale = r3(c.scale);
  if (c.rotation) o.rotation = c.rotation;
  if (c.opacity !== 100) o.opacity = c.opacity;
  if (c.fit !== 'contain' && c.kind !== 'text') o.fit = c.fit;
  if (c.speed !== 1) o.speed = c.speed;
  if (c.curve) o.speedCurve = true;
  if (c.reverse) o.reverse = true;
  if (c.freeze) o.freeze = true;
  if (remapped(c)) o.timeRemap = c.kf.time.map((k) => ({ time: r3(k.t), source: r3(k.v), ease: k.ease }));
  if (c.volume !== 100) o.volume = c.volume;
  if (c.fadeIn) o.fadeIn = c.fadeIn;
  if (c.fadeOut) o.fadeOut = c.fadeOut;
  if (c.blend !== 'normal') o.blend = c.blend;
  if (c.effects.length) o.effects = c.effects.map((e) => e.id);
  if (c.transition) o.transitionIn = c.transition;
  if (c.anim.in || c.anim.out || c.anim.loop) o.anim = c.anim;
  if (c.removeBg) o.removeBg = true;
  if (c.stabilize !== 'off') o.stabilize = c.stabilize;
  if (c.flipH) o.flipH = true;
  if (c.flipV) o.flipV = true;
  if (c.crop.l || c.crop.t || c.crop.r || c.crop.b) o.crop = c.crop;
  if (c.mask.shape !== 'none') o.mask = c.mask.shape;
  if (c.chroma.on) o.chroma = c.chroma.color;
  const kf = Object.keys(c.kf).filter((k) => c.kf[k]?.length);
  if (kf.length) o.keyframed = kf;
  const a = c.audio;
  const au: Record<string, unknown> = {};
  if (a.gain) au.gain = a.gain;
  if (a.mute) au.mute = true;
  if (a.role !== 'auto') au.role = a.role;
  if (a.fx.length) au.fx = a.fx.map((f) => f.id);
  if (a.normalize) au.normalize = a.normMode === 'loudness' ? `${a.lufs} LUFS` : `${a.peak} dBFS peak`;
  if (a.duck.on) au.duck = a.duck.amount;
  if (a.denoise) au.denoise = true;
  if (a.voice !== DEFAULT_CLIP_AUDIO.voice) au.voice = a.voice;
  if (a.pan) au.pan = a.pan;
  if (Object.keys(au).length) o.audio = au;
  if (c.linkedTo) o.linkedTo = c.linkedTo;
  if (c.group) o.group = c.group;
  if (c.disabled) o.disabled = true;
  if (c.color) o.label = c.color;
  if (c.nest) o.compound = c.nest;
  return o;
}

export function projectSummary(p: Project = editor.get().project) {
  const s = editor.get();
  const main = mainTrack(p);
  return {
    name: p.name ?? null,
    canvas: { w: p.canvas.w, h: p.canvas.h, aspect: aspectOf(p.canvas), fps: p.canvas.fps, background: p.canvas.background, bgMode: p.canvas.bgMode, ...(p.canvas.beat ? { beat: p.canvas.beat } : {}), ...(p.canvas.hdr ? { hdr: true } : {}) },
    duration: r3(projectDuration(p)),
    playhead: r3(s.time),
    selection: s.selection,
    tracks: p.tracks.map((t) => ({
      id: t.id, type: t.type, name: t.name, ...(t.id === main?.id ? { main: true } : {}),
      ...(t.hidden ? { hidden: true } : {}), ...(t.muted ? { muted: true } : {}), ...(t.solo ? { solo: true } : {}), ...(t.locked ? { locked: true } : {}), ...(t.volume ? { volume: t.volume } : {}),
      clips: p.clips.filter((c) => c.track === t.id).length,
    })),
    clips: [...p.clips].sort((a, b) => a.start - b.start).map(clipSummary),
    markers: p.markers.map((m) => ({ id: m.id, t: r3(m.t), ...(m.note ? { note: m.note } : {}) })),
    undo: { canUndo: s.past.length > 0, canRedo: s.future.length > 0 },
  };
}

function clipLine(c: Clip): string {
  const span = `[${stamp(c.start)}–${stamp(clipEnd(c))}]`;
  let what: string = c.kind;
  if (c.kind === 'text') what = `text "${(c.text?.content ?? '').replace(/\n/g, ' / ').slice(0, 60)}"`;
  else if (c.kind === 'video' || c.kind === 'audio') what = `${c.kind} ${c.media} (source ${sourceSpan(c).from.toFixed(1)}–${sourceSpan(c).to.toFixed(1)} s)`;
  else if (c.kind === 'image') what = `image ${c.media}`;
  else if (c.kind === 'model') what = `3D model ${c.media} (${c.model?.material})`;
  else if (c.kind === 'sticker') what = c.sticker?.startsWith('qs:') ? 'shape' : `sticker ${c.sticker}`;
  else if (c.kind === 'compound') what = `compound clip (${c.nest})`;
  else if (isFilter(c)) what = `filter layer ${filterName(c)}`;
  else if (c.kind === 'effect') what = `effect layer ${nameOfFx(c.effect?.id)}`;
  else if (c.kind === 'shader') what = `generated scene ${nameOfFx(c.effect?.id)}`;
  const extra: string[] = [];
  if (c.disabled) extra.push('DISABLED');
  if (c.group) extra.push(`group ${c.group}`);
  if (c.color) extra.push(`label ${c.color}`);
  if (c.speed !== 1) extra.push(`${c.speed}x`);
  if (c.reverse) extra.push('reversed');
  if (remapped(c)) extra.push(`time remap, silent (${c.kf.time.length} keys: ${c.kf.time.slice(0, 6).map((k) => `${+k.t.toFixed(2)}s→${+k.v.toFixed(2)}s`).join(', ')}${c.kf.time.length > 6 ? ', …' : ''})`);
  if (c.effects.length) extra.push(`effects: ${c.effects.map((e) => nameOfFx(e.id)).join(', ')}`);
  if (c.transition) extra.push(`transition in: ${nameOfFx(c.transition.id)} ${c.transition.dur}s`);
  if (c.anim.in) extra.push(`in: ${c.anim.in.id}`);
  if (c.anim.out) extra.push(`out: ${c.anim.out.id}`);
  if (c.removeBg) extra.push('background removed');
  if (c.audio.fx.length) extra.push(`audio fx: ${c.audio.fx.map((f) => f.id).join(', ')}`);
  if (c.audio.mute || c.volume === 0) extra.push('muted');
  if (c.scale !== 100 || c.x !== 0.5 || c.y !== 0.5) extra.push(`at ${c.x.toFixed(2)},${c.y.toFixed(2)} ${Math.round(c.scale)}%`);
  return `  ${span} ${what}  id=${c.id}${extra.length ? ' · ' + extra.join(' · ') : ''}`;
}

export function describeTimeline(p: Project = editor.get().project): string {
  const s = editor.get();
  const main = mainTrack(p);
  const lines: string[] = [];
  const a = aspectOf(p.canvas);
  lines.push(`Project "${p.name ?? 'Untitled'}": canvas ${p.canvas.w}×${p.canvas.h}${a ? ` (${a})` : ''} at ${p.canvas.fps} fps, duration ${stamp(projectDuration(p))}, ${p.tracks.length} tracks, ${p.clips.length} clips. Playhead ${stamp(s.time)}.`);
  const open = nestPath();
  if (p.canvas.beat) lines.push(`Beat grid: ${p.canvas.beat.bpm} bpm, first beat at ${p.canvas.beat.offset} s.`);
  if (open.length) lines.push(`Showing the inside of compound clip "${open[open.length - 1]}" (main timeline › ${open.join(" › ")}); edits apply inside it. close_compound goes back to the main timeline.`);
  if (!p.clips.length) lines.push('The timeline is empty. Use list_media, then add_to_timeline (or import_media for local files).');
  lines.push('Tracks, top layer first:');
  for (const t of p.tracks) {
    const flags = [t.id === main?.id ? 'main' : '', t.hidden ? 'hidden' : '', t.muted ? 'muted' : '', t.solo ? 'solo' : '', t.locked ? 'locked' : ''].filter(Boolean).join(', ');
    lines.push(`Track "${t.name}" (${t.type}${flags ? ', ' + flags : ''}) id=${t.id}`);
    const clips = p.clips.filter((c) => c.track === t.id).sort((x, y) => x.start - y.start);
    const show = clips.length > 24 ? clips.slice(0, 18) : clips;
    for (const c of show) lines.push(clipLine(c));
    if (show.length < clips.length) lines.push(`  … ${clips.length - show.length} more clips until ${stamp(clipEnd(clips[clips.length - 1]))} (get_project lists all)`);
    if (!clips.length) lines.push('  (empty)');
  }
  if (p.markers.length) lines.push(`Markers: ${p.markers.slice(0, 30).map((m) => `${stamp(m.t)}${m.note ? ` "${m.note}"` : ''}`).join(', ')}${p.markers.length > 30 ? ` … (${p.markers.length})` : ''}`);
  if (s.selection.length) lines.push(`Selected: ${s.selection.join(', ')}`);
  return lines.join('\n');
}

export function mediaSummary() {
  const s = editor.get();
  const mine = projectMediaNames();
  // This project's files first; the others came in with other projects (usable too).
  return [...s.media].sort((a, b) => +mine.has(b.name) - +mine.has(a.name)).map((m) => ({
    name: m.name, kind: m.kind, duration: r3(m.duration), ...(m.kind === 'model' ? { triangles: m.triangles } : m.kind !== 'audio' ? { w: m.width, h: m.height } : {}),
    ...(m.kind === 'video' ? { fps: Math.round(m.fps * 100) / 100, hasAudio: m.hasAudio } : {}),
    ...(mine.has(m.name) ? {} : { otherProject: true }),
    onTimeline: s.project.clips.filter((c) => c.media === m.name).length,
    ...(m.error ? { error: m.error } : {}),
  }));
}
