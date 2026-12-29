// A CapCut project (draft_info.json) as one of ours. Pure: capcut.ts reads the
// files. Times there are in microseconds; positions run -1..1 from the middle,
// up is positive; sizes are relative to the picture fitted into the canvas.
//
// Its stickers, effects, filters and preset animations are CapCut's own, so
// they can't come along: `left` says what is missing and `check` what is close
// but not exact.

import { DEFAULT_ADJUST, DEFAULT_CANVAS, DEFAULT_CLIP_AUDIO, DEFAULT_TEXT, EMPTY_PROJECT, type Clip, type ClipAdjust, type Keyframe, type Mask, type Project, type Sequence, type SpeedPoint, type TextStyle, type Track, type TrackType, avgSpeed, newClip, normalizeProject, toFrame, uid } from './project';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export interface Converted { project: Project; left: string[]; check: string[] }
export interface ConvertOptions {
  /** Our media name for a path in the draft (its own file name when it's missing: the clip is kept offline). */
  media: (path: string) => string;
  /** Names of the media that is there. */
  known: Set<string>;
  /** A font value for a family name, or null when we don't have it. */
  font?: (family: string) => string | null;
}

const list = (v: unknown): Any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const US = 1e6;

const TRANSITIONS: [RegExp, string][] = [
  [/black/i, 'fade-black'], [/white/i, 'fade-white'], [/flash/i, 'flash'], [/burn/i, 'film-burn'], [/glitch/i, 'glitch'], [/rgb|color separation/i, 'rgb-split'],
  [/blur/i, 'blur'], [/(pull|zoom).*in/i, 'zoom-in'], [/(pull|zoom).*out/i, 'zoom-out'], [/zoom/i, 'cross-zoom'], [/spin|rotat/i, 'spin'], [/swirl|twist/i, 'swirl'],
  [/whip|shake|swipe/i, 'whip'], [/(slide|push|move).*right/i, 'push-right'], [/(slide|push|move).*up/i, 'push-up'], [/(slide|push|move).*down/i, 'push-down'], [/slide|push|move/i, 'push-left'],
  [/wipe.*right/i, 'wipe-right'], [/wipe.*up/i, 'wipe-up'], [/wipe.*down/i, 'wipe-down'], [/wipe/i, 'wipe-left'], [/clock/i, 'clock'], [/circle/i, 'circle'], [/blind|shutter/i, 'blinds'],
  [/pixel|mosaic/i, 'pixel'], [/ripple|wave/i, 'ripple'], [/split|open/i, 'split'], [/light|glare/i, 'glare'], [/dissolve|mix|fade|overlay/i, 'dissolve'],
];
const MASKS: Record<string, Mask['shape']> = { linear: 'linear', line: 'linear', mirror: 'mirror', circle: 'circle', rectangle: 'rect', heart: 'heart', geometric_shape: 'heart', star: 'star', pentagram: 'star' };
const ADJUST: Record<string, keyof ClipAdjust> = {
  brightness: 'brightness', contrast: 'contrast', saturation: 'saturation', temperature: 'temperature', tone: 'tint', highlight: 'highlights', shadow: 'shadows',
  sharpen: 'sharpen', fade: 'fade', vignetting: 'vignette', light_sensation: 'exposure', white: 'whites', black: 'blacks',
};
/** CapCut's text size 1 is about 1% of a 1080 px side (it isn't written down anywhere). */
const TEXT_UNIT = 10.8;

const hex = (c: unknown): string | null => {
  if (typeof c === 'string') { const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(c.trim()); return m ? '#' + m[1].toLowerCase() : null; }
  if (Array.isArray(c) && c.length >= 3) return '#' + c.slice(0, 3).map((v) => Math.round(clamp(num(v), 0, 1) * 255).toString(16).padStart(2, '0')).join('');
  return null;
};

export function convertDraft(draft: Any, name: string, o: ConvertOptions): Converted {
  const leftOver = new Map<string, Map<string, number>>(), check = new Set<string>();
  const leave = (what: string, which = '') => { const m = leftOver.get(what) ?? new Map(); m.set(which, (m.get(which) ?? 0) + 1); leftOver.set(what, m); };
  const compounds: Record<string, Sequence> = {};
  const w = Math.round(num(draft.canvas_config?.width)) || 1920, h = Math.round(num(draft.canvas_config?.height)) || 1080;
  const canvas = { ...DEFAULT_CANVAS, w, h, fps: clamp(num(draft.fps, 30), 1, 120) || 30, auto: false };

  /** One timeline: the project's own, or a compound clip's. */
  const timeline = (d: Any, depth: number): { tracks: Track[]; clips: Clip[]; main: Any[] } => {
    const by = new Map<string, { kind: string; m: Any }>();
    for (const [kind, items] of Object.entries(d.materials ?? {})) for (const m of list(items)) if (typeof m.id === 'string') by.set(m.id, { kind, m });
    const tracks: Track[] = [], clips: Clip[] = [], main: Any[] = [];
    const counts: Partial<Record<TrackType, number>> = {};
    for (const t of list(d.tracks)) {
      const type: TrackType | null = t.type === 'video' ? 'media' : t.type === 'audio' ? 'audio' : t.type === 'text' ? 'text' : null;
      const segments = list(t.segments).sort((a, b) => num(a.target_timerange?.start) - num(b.target_timerange?.start));
      if (!type) { // stickers, effects, filters and adjustment layers
        for (const s of segments) {
          const m = by.get(s.material_id)?.m;
          leave(t.type === 'sticker' ? 'sticker' : t.type === 'filter' ? 'filter' : t.type === 'adjust' ? 'adjustment layer' : 'effect', m?.name || '');
        }
        continue;
      }
      if (!segments.length) continue;
      const n = counts[type] = (counts[type] ?? 0) + 1;
      const track: Track = { id: uid('t'), type, name: t.name || `${type === 'media' ? 'Video' : type === 'text' ? 'Text' : 'Audio'} ${n}`, hidden: false, muted: (num(t.attribute) & 1) === 1 };
      if (type === 'media' && !main.length) main.push(...segments);
      let pending: { id: string; dur: number; end: number } | null = null, edge = 0;
      const placed: Clip[] = [];
      for (const s of segments) {
        const start = Math.max(edge, toFrame(num(s.target_timerange?.start) / US, canvas.fps));
        const end = toFrame((num(s.target_timerange?.start) + num(s.target_timerange?.duration)) / US, canvas.fps);
        if (end - start < 0.5 / canvas.fps) continue;
        const refs = list((s.extra_material_refs ?? []).map((id: string) => by.get(id))) as { kind: string; m: Any }[];
        const c = clip(s, by, refs, track.id, start, end - start, depth);
        if (c) {
          if (pending && Math.abs(pending.end - start) < 1e-3) c.transition = { id: pending.id, dur: pending.dur };
          placed.push(c);
          edge = end;
        }
        const tr = refs.find((r) => r.kind === 'transitions')?.m;
        pending = null;
        if (tr && num(tr.duration) > 0) {
          const id = TRANSITIONS.find(([re]) => re.test(String(tr.name ?? '')))?.[1];
          if (!id) check.add('Some transitions are CapCut’s own: a dissolve stands in for them');
          pending = { id: id ?? 'dissolve', dur: num(tr.duration) / US, end };
        }
      }
      if (placed.length) { tracks.push(track); clips.push(...placed); }
    }
    // CapCut lists the bottom layer first; ours is the top one first, with sound below.
    const pick = (a: boolean) => tracks.filter((t) => (t.type === 'audio') === a);
    return { tracks: [...pick(false).reverse(), ...pick(true)], clips, main };
  };

  const clip = (s: Any, by: Map<string, { kind: string; m: Any }>, refs: { kind: string; m: Any }[], track: string, start: number, dur: number, depth: number): Clip | null => {
    const ref = (kind: string) => refs.find((r) => r.kind === kind)?.m;
    const found = by.get(s.material_id);
    if (!found) return null;
    const { m } = found, k = s.clip ?? {};
    const base: Partial<Clip> = {
      x: 0.5 + num(k.transform?.x) / 2, y: 0.5 - num(k.transform?.y) / 2, scale: Math.abs(num(k.scale?.x, 1)) * 100, rotation: num(k.rotation), opacity: clamp(num(k.alpha, 1), 0, 1) * 100,
      flipH: !!k.flip?.horizontal, flipV: !!k.flip?.vertical, volume: clamp(num(s.volume, 1), 0, 10) * 100, ...(s.visible === false ? { disabled: true } : {}),
    };
    if (Math.abs(num(k.scale?.x, 1) - num(k.scale?.y, 1)) > 0.01) check.add('Stretched pictures keep their proportions');
    if (ref('material_animations') && list(ref('material_animations').animations).length) leave('preset animation');

    if (found.kind === 'texts' || found.kind === 'text_templates') {
      const texts = found.kind === 'texts' ? [m] : list(m.text_info_resources).map((r) => by.get(r.text_material_id)?.m).filter(Boolean);
      if (!texts.length) { leave('text template', m.name || ''); return null; }
      if (found.kind === 'text_templates') check.add('Text templates come in as plain text');
      check.add('Text sizes are close, not exact');
      const style = text(texts[0]);
      style.content = texts.map((x) => text(x).content).join('\n');
      if (!style.content.trim()) return null;
      const c = newClip('text', track, start, dur, { ...base, volume: 100, text: style });
      return keys(c, s, 1);
    }

    if (found.kind !== 'videos' && found.kind !== 'audios') return null;
    const nested = ref('drafts')?.draft;
    if (nested && depth < 4) {
      const inner = timeline(nested, depth + 1), id = uid('q');
      if (inner.clips.length) {
        compounds[id] = { id, name: ref('drafts').name || m.material_name || 'Compound clip', tracks: inner.tracks, clips: inner.clips };
        const from = num(s.source_timerange?.start) / US;
        if (Math.abs(num(s.speed, 1) - 1) > 0.01) check.add('Compound clips play at normal speed');
        return keys(newClip('compound', track, start, dur, { ...base, in: from, out: from + dur, nest: id, graded: false }), s, 1);
      }
    }
    if (!m.path) { leave('clip from CapCut’s library', m.material_name || m.name || ''); return null; }
    const media = o.media(m.path);
    const kind = found.kind === 'audios' ? 'audio' as const : m.type === 'photo' || m.type === 'gif' && !/\.(mp4|mov|webm)$/i.test(media) ? 'image' as const : 'video' as const;
    if (kind === 'image') return look(keys(newClip('image', track, start, dur, { ...base, media }), s, 1), m, ref, refs);

    // The source is as long as it is there; the speed follows, so both ends stay where they were.
    const sp = ref('speeds');
    const from = num(s.source_timerange?.start) / US, span = num(s.source_timerange?.duration) / US || dur * num(s.speed, 1);
    let speed = clamp(num(s.speed, num(sp?.speed, 1)) || span / dur || 1, 0.01, 100);
    let curve: SpeedPoint[] | null = null;
    const points = list(sp?.curve_speed?.speed_points).map((q) => ({ x: clamp(num(q.x), 0, 1), y: clamp(num(q.y, 1), 0.05, 20) })).sort((a, b) => a.x - b.x);
    if (num(sp?.mode) === 1 && points.length >= 2) {
      points[0].x = 0; points[points.length - 1].x = 1;
      const fit = span / dur / avgSpeed({ speed: 1, curve: points, freeze: false });
      curve = points.map((q) => ({ x: q.x, y: q.y * fit }));
      speed = 1;
      check.add('Speed curves are close, not exact');
    }
    const length = curve ? span : dur * speed;
    let a = from;
    if (s.reverse) { a = Math.max(0, num(m.duration) / US - from - length); check.add('Reversed clips: check where they start'); }
    const fade = ref('audio_fades');
    const c = newClip(kind, track, start, dur, {
      ...base, media, in: a, out: a + length, speed, curve, reverse: !!s.reverse, preservePitch: !s.is_tone_modify,
      ...(kind === 'audio' && fade ? { fadeIn: clamp(num(fade.fade_in_duration) / US, 0, dur), fadeOut: clamp(num(fade.fade_out_duration) / US, 0, dur) } : {}),
      audio: { ...DEFAULT_CLIP_AUDIO, ...(kind === 'audio' && m.type === 'music' ? { role: 'music' as const } : {}), denoise: list([ref('realtime_denoises')]).some((x) => x.is_denoise) },
    });
    for (const x of refs) if (x.kind === 'audio_effects') leave('voice effect', x.m.name || '');
    const done = keys(c, s, from);
    return kind === 'audio' ? done : look(done, m, ref, refs);
  };

  /** Crop, mask, green screen, cutout, stabilization and color. */
  const look = (c: Clip, m: Any, ref: (kind: string) => Any, refs: { kind: string; m: Any }[]): Clip => {
    const q = m.crop;
    if (q) {
      const l = clamp(Math.min(num(q.upper_left_x), num(q.lower_left_x)), 0, 0.98), t = clamp(Math.min(num(q.upper_left_y), num(q.upper_right_y)), 0, 0.98);
      const r = clamp(1 - Math.max(num(q.upper_right_x, 1), num(q.lower_right_x, 1)), 0, 0.99 - l), b = clamp(1 - Math.max(num(q.lower_left_y, 1), num(q.lower_right_y, 1)), 0, 0.99 - t);
      if (l + t + r + b > 1e-4) c.crop = { l, t, r, b };
      if (Math.abs(num(q.upper_left_x) - num(q.lower_left_x)) > 0.002 || Math.abs(num(q.upper_left_y) - num(q.upper_right_y)) > 0.002) check.add('Turned crops are straight');
    }
    const mask = ref('common_mask') ?? ref('masks');
    if (mask) {
      const g = mask.config ?? {}, shape = MASKS[String(mask.resource_type ?? '').toLowerCase()];
      if (!shape) leave('mask', mask.name || '');
      else c.mask = { shape, cx: 0.5 + num(g.centerX) / 2, cy: 0.5 - num(g.centerY) / 2, w: clamp(num(g.width, 0.5), 0.01, 4), h: clamp(num(g.height, 0.5), 0.01, 4), rot: num(g.rotation), feather: clamp(num(g.feather), 0, 1) * 100, round: clamp(num(g.roundCorner), 0, 1) * 100, invert: !!g.invert };
    }
    const key = ref('chromas') ?? ref('green_screens'), color = hex(key?.color);
    if (key && color) { c.chroma = { on: true, color, strength: clamp(num(key.intensity_value, 0.4) * 100, 0, 100), shadow: clamp(num(key.shadow_value) * 100, 0, 100) }; check.add('Green screen: check the edges'); }
    if (num(m.matting?.flag) & 1) c.removeBg = true;
    if (c.kind === 'video' && num(m.stable?.stable_level) > 0) c.stabilize = num(m.stable.stable_level) >= 3 ? 'max' : num(m.stable.stable_level) === 1 ? 'minimal' : 'recommended';
    const adjust: ClipAdjust = { ...DEFAULT_ADJUST };
    for (const { kind, m: e } of refs) {
      if (kind !== 'effects' && kind !== 'video_effects') continue;
      const to = kind === 'effects' ? ADJUST[String(e.type)] : undefined;
      if (to) { if (num(e.value)) { (adjust as unknown as Record<string, number>)[to] = clamp(num(e.value) * 50, -100, 100); c.adjust = adjust; check.add('Color adjustments are close, not exact'); } }
      else if (e.name || kind === 'video_effects') leave(e.type === 'filter' ? 'filter' : 'effect', e.name || '');
    }
    return c;
  };

  /** Its keyframes, at times since the clip's start. `from`: source time at the start (s). */
  const keys = (c: Clip, s: Any, from: number): Clip => {
    const dur = c.kind === 'video' || c.kind === 'audio' ? (c.out - c.in) / avgSpeed(c) : c.out - c.in;
    const kf: Record<string, Keyframe[]> = {};
    for (const g of list(s.common_keyframes)) {
      const type = String(g.property_type ?? '').toLowerCase().replace(/^kftype/, '');
      const [path, v]: [string, (x: number) => number] | [null, (x: number) => number] =
        type === 'scalex' || type === 'uniform_scale' || type === 'uniformscale' ? ['scale', (x) => x * 100] : type === 'positionx' ? ['x', (x) => 0.5 + x / 2] : type === 'positiony' ? ['y', (x) => 0.5 - x / 2]
          : type === 'rotation' ? ['rotation', (x) => x] : type === 'alpha' || type === 'globalalpha' ? ['opacity', (x) => clamp(x, 0, 1) * 100] : type === 'volume' ? ['volume', (x) => x * 100] : [null, (x) => x];
      if (!path) { if (type !== 'scaley') leave('keyframe setting', type); continue; }
      const raw = list(g.keyframe_list).filter((q) => Number.isFinite(q.values?.[0])).sort((a, b) => num(a.time_offset) - num(b.time_offset));
      if (!raw.length) continue;
      // Times count from the clip's start; some versions count from the start of its source.
      const last = num(raw[raw.length - 1].time_offset) / US, shift = last > dur + 0.05 && num(raw[0].time_offset) / US >= from - 0.05 && c.kind !== 'text' ? from : 0;
      kf[path] = raw.map((q, i): Keyframe => {
        const t = Math.max(0, num(q.time_offset) / US - shift), key: Keyframe = { t, v: v(q.values[0]), ease: 'linear' };
        const next = raw[i + 1];
        if (!next) return key;
        const dt = num(next.time_offset) - num(q.time_offset), dv = next.values[0] - q.values[0], r = q.right_control ?? {}, l = next.left_control ?? {};
        if (dt > 0 && dv && (num(r.x) || num(r.y) || num(l.x) || num(l.y))) {
          key.ease = 'custom';
          key.bez = [clamp(num(r.x) / dt, 0, 1), clamp(num(r.y) / dv, -2, 3), clamp(1 + num(l.x) / dt, 0, 1), clamp(1 + num(l.y) / dv, -2, 3)];
        }
        return key;
      });
    }
    return Object.keys(kf).length ? { ...c, kf } : c;
  };

  const text = (m: Any): TextStyle => {
    let content = String(m.content ?? ''), st: Any = {};
    try { const j = JSON.parse(content); if (typeof j?.text === 'string') { content = j.text; st = list(j.styles)[0] ?? {}; if (list(j.styles).length > 1) check.add('Texts with several styles use the first one'); } } catch { content = content.replace(/<[^>]*>/g, '').replace(/^\[([\s\S]*)\]$/, '$1'); }
    const solid = (x: Any) => hex(x?.content?.solid?.color);
    const size = num(st.size) || num(m.font_size) || 15;
    const stroke = list(st.strokes)[0], shadow = list(st.shadows)[0];
    const style: TextStyle = {
      ...DEFAULT_TEXT, content, size: clamp(size * TEXT_UNIT, 8, 600), color: solid(st.fill) ?? hex(m.text_color) ?? '#ffffff', bold: !!st.bold || num(m.bold_width) > 0, italic: !!st.italic || num(m.italic_degree) > 0, underline: !!(st.underline ?? m.underline),
      align: m.alignment === 0 ? 'left' : m.alignment === 2 ? 'right' : 'center', spacing: num(m.letter_spacing) * 100, lineHeight: clamp(122 + num(m.line_spacing) * 100, 60, 400), opacity: clamp(num(m.text_alpha, 1), 0, 1) * 100, shadow: false,
    };
    const width = stroke ? num(stroke.width) : hex(m.border_color) ? num(m.border_width) : 0;
    if (width > 0) { style.stroke = clamp(width * style.size, 1, 60); style.strokeColor = (stroke && solid(stroke)) ?? hex(m.border_color) ?? '#000000'; }
    if (shadow || m.has_shadow) {
      style.shadow = true; style.shadowColor = (shadow && solid(shadow)) ?? hex(m.shadow_color) ?? '#000000';
      style.shadowDist = clamp(num(shadow?.distance, num(m.shadow_distance)), 0, 60); style.shadowAngle = -num(shadow?.angle, num(m.shadow_angle)); style.shadowBlur = clamp(num(shadow?.diffuse, num(m.shadow_smoothing) / 18) * 200, 0, 100);
    }
    const bg = hex(m.background_color);
    if (bg && num(m.background_style)) Object.assign(style, { background: true, bgColor: bg, bgOpacity: clamp(num(m.background_alpha, 1), 0, 1) * 100, bgRadius: clamp(num(m.background_round_radius), 0, 1) * 50 });
    const file = String(st.font?.path || m.font_path || '').replace(/\\/g, '/').split('/').pop()!.replace(/\.(ttf|otf|ttc|woff2?)$/i, '');
    const family = [m.font_title, m.font_name, file, file.replace(/[-_](variablefont.*|regular|bold|medium|semibold|black|light|italic)$/i, '')].map((f) => String(f ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim())
      .concat(String(m.font_title ?? '')).filter((f) => f && !/^(none|system|zh-hans|en|sysfont)$/i.test(f)).map((f) => o.font?.(f)).find(Boolean);
    if (family) style.font = family;
    else if (/\S/.test(file) && !/^(sysfont|zh-hans|en)$/i.test(file)) check.add('Some fonts aren’t on this computer: another one stands in');
    return style;
  };

  const top = timeline(draft, 0);
  // The canvas behind the first clip of the main track stands for the whole project's.
  const refs = new Set<string>(top.main[0]?.extra_material_refs ?? []), back = list(draft.materials?.canvases).find((c) => refs.has(c.id));
  if (back?.type === 'canvas_blur') Object.assign(canvas, { bgMode: 'blur', bgBlur: clamp(num(back.blur, 0.5) * 100, 5, 100) });
  else if (back?.type === 'canvas_image' && back.image) Object.assign(canvas, { bgMode: 'image', bgImage: o.media(back.image) });
  else if (hex(back?.color)) canvas.background = hex(back.color)!;
  if (canvas.bgMode === 'image' && !o.known.has(canvas.bgImage!)) Object.assign(canvas, { bgMode: 'color', bgImage: null });

  // Files that aren't there: their clips wait in "Relink media".
  const gone = (c: Clip) => !!c.media && !o.known.has(c.media);
  for (const q of Object.values(compounds)) q.clips = q.clips.filter((c) => { if (gone(c)) leave('clip with a missing file', c.media); return !gone(c); });
  const markers = list(draft.materials?.time_marks).flatMap((x) => list(x.mark_items)).map((x) => ({ id: uid('m'), t: num(x.time_range?.start) / US, color: hex(x.color) ?? '#20d0da', note: String(x.title ?? '') }));
  const project = normalizeProject({ name, media: [...o.known], canvas, tracks: top.tracks, clips: top.clips.filter((c) => !gone(c)), offline: top.clips.filter(gone), compounds, markers, timing: EMPTY_PROJECT.timing });

  const plural = (what: string, n: number) => (n === 1 ? what : /^clip /.test(what) ? what.replace('clip', 'clips') : what + 's');
  const left = [...leftOver].map(([what, names]) => {
    const n = [...names.values()].reduce((a, b) => a + b, 0), named = [...names.keys()].filter(Boolean);
    return `${n} ${plural(what, n)}${named.length ? ` (${named.slice(0, 4).join(', ')}${named.length > 4 ? '…' : ''})` : ''}`;
  });
  return { project, left, check: [...check] };
}
