// A made-up CapCut project with the features the importer reads. `file(name)`: the path it gives for a file.

let n = 0;
const S = 1e6, id = () => `id-${++n}`, tr = (start, duration) => ({ start: start * S, duration: duration * S });
const full = { upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0, lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1 };

export function capcutDraft(file) {
  n = 0;
  const materials = { videos: [], audios: [], texts: [], speeds: [], transitions: [], canvases: [], common_mask: [], audio_fades: [], effects: [], stickers: [], video_effects: [], drafts: [], chromas: [] };
  const add = (kind, m) => { const x = { id: id(), ...m }; materials[kind].push(x); return x.id; };
  const seg = (material_id, at, dur, extra = {}, refs = []) => ({
    id: id(), material_id, extra_material_refs: refs, target_timerange: tr(at, dur), source_timerange: tr(0, dur), speed: 1, volume: 1, reverse: false, visible: true, common_keyframes: [],
    clip: { scale: { x: 1, y: 1 }, rotation: 0, transform: { x: 0, y: 0 }, flip: { vertical: false, horizontal: false }, alpha: 1 }, ...extra,
  });
  const video = (name, extra) => add('videos', { type: 'video', path: file(name), duration: 10 * S, width: 1920, height: 1080, crop: full, ...extra });

  const a = video('landscape.mp4'), cropped = video('landscape.mp4', { crop: { ...full, upper_left_x: 0.25, lower_left_x: 0.25 } }), photo = add('videos', { type: 'photo', path: file('photo.jpg'), duration: 5 * S, crop: full });
  const gone = video('gone.mp4');
  const canvas = add('canvases', { type: 'canvas_blur', blur: 0.375 }), dissolve = add('transitions', { type: 'transition', name: 'Dissolve', duration: 0.5 * S, is_overlap: true });
  const fast = add('speeds', { mode: 0, speed: 2 }), curve = add('speeds', { mode: 1, speed: 1, curve_speed: { speed_points: [{ x: 0, y: 1 }, { x: 0.5, y: 3 }, { x: 1, y: 1 }] } });
  const mask = add('common_mask', { type: 'mask', name: 'Circle', resource_type: 'circle', config: { width: 0.5, height: 0.28, centerX: 0.2, centerY: 0.4, rotation: 0, feather: 0.1, roundCorner: 0, invert: false } });
  const bright = add('effects', { type: 'brightness', value: 0.4 });
  const key = (type, ...v) => ({ property_type: type, keyframe_list: v.map(([t, x], i) => ({ time_offset: t * S, values: [x], curveType: 'Line', left_control: { x: i ? -0.3 * S : 0, y: 0 }, right_control: { x: i ? 0 : 0.3 * S, y: 0 } })) });
  const text = (content, extra = {}) => add('texts', { type: 'text', alignment: 1, content: JSON.stringify({ text: content, styles: [{ range: [0, content.length], size: 10, bold: true, fill: { content: { solid: { color: [1, 0.5, 0] } } }, font: { path: 'C:/Fonts/Montserrat-Bold.ttf' }, strokes: [{ width: 0.05, content: { solid: { color: [0, 0, 0] } } }] }] }), ...extra });
  const music = add('audios', { type: 'music', name: 'song', path: file('tone.wav'), duration: 10 * S }), fade = add('audio_fades', { fade_in_duration: S, fade_out_duration: 0.5 * S });

  const inner = capcutInner(file);
  const nested = add('drafts', { name: 'Intro', draft: inner }), nestedVideo = video('', { path: '', material_name: 'Intro' });
  return {
    fps: 30, duration: 14 * S, canvas_config: { width: 1080, height: 1920, ratio: '9:16' }, materials,
    tracks: [
      { id: id(), type: 'video', attribute: 0, segments: [
        seg(a, 0, 2, { source_timerange: tr(1, 2) }, [canvas, dissolve]),
        seg(a, 2, 2, { source_timerange: tr(4, 4), speed: 2 }, [fast]),
        seg(cropped, 4, 2, { clip: { scale: { x: 0.5, y: 0.5 }, rotation: 15, transform: { x: 0.5, y: 0.5 }, flip: { horizontal: true, vertical: false }, alpha: 0.8 } }, [mask, bright]),
        seg(a, 6, 2, { source_timerange: tr(2, 3), speed: 1.5 }, [curve]),
        seg(gone, 8, 1),
        seg(nestedVideo, 9, 2, {}, [nested]),
      ] },
      { id: id(), type: 'video', attribute: 0, segments: [seg(photo, 1, 3, { common_keyframes: [key('KFTypeScaleX', [0, 1], [1, 1.5]), key('KFTypeScaleY', [0, 1], [1, 1.5]), key('KFTypePositionX', [0, 0], [1, 0.5])] })] },
      { id: id(), type: 'text', attribute: 0, segments: [seg(text('Hello there'), 0.5, 2, { source_timerange: null, clip: { scale: { x: 1, y: 1 }, rotation: 0, transform: { x: 0, y: -0.6 }, flip: {}, alpha: 1 } })] },
      { id: id(), type: 'sticker', segments: [seg(add('stickers', { name: 'Star' }), 1, 1, { source_timerange: null })] },
      { id: id(), type: 'effect', segments: [seg(add('video_effects', { name: 'VHS Horror' }), 1, 1, { source_timerange: null })] },
      { id: id(), type: 'audio', attribute: 1, segments: [seg(music, 0, 4, { volume: 0.5, clip: null }, [fade])] },
    ],
  };
}

function capcutInner(file) {
  return { fps: 30, canvas_config: { width: 1080, height: 1920 }, materials: { videos: [{ id: 'in-v', type: 'photo', path: file('photo.jpg'), duration: 5 * S, crop: full }] }, tracks: [{ id: 'in-t', type: 'video', segments: [{ id: 'in-s', material_id: 'in-v', extra_material_refs: [], target_timerange: tr(0, 2), source_timerange: tr(0, 2), speed: 1, volume: 1, clip: { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 }, alpha: 1 } }] }] };
}
