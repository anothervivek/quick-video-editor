# FX: custom shaders, time, 3D and light (contract)

Goal: an edit made with hand-written shaders (the "2026" film is the test piece) lives in the editor as a normal
project: every scene a clip, every look an effect with sliders, every move a keyframe. Preview and export stay identical.
Types: `web/src/lib/shaders.ts` and `web/src/lib/project.ts`. Existing projects must open and look exactly as before.

## Shader language
GLSL ES 3.00, uv 0,0 = top left, premultiplied alpha. The head provided to every shader:
- `src(uv)` (effect), `from(uv)`, `to(uv)` (transition), `tex(<input or buffer key>, uv)` for the rest. All clamp at the edges.
- `uRes`, `uTime` (s since the clip or window started), `uProgress` 0..1, `uIntensity`, `uUnit`, `uFrame` (timeline frame number),
  `uFps`, `uClipTime` (timeline s), `uBeat` (beats since canvas.beat.offset, 0 without a tempo), `uShutter` (0..1, moment inside the shutter),
  `uSeed`, plus the helpers in effects.ts GLSL_HELPERS.
- One uniform per param: `u_<key>` (float; int/bool/choice arrive as float; color vec3; point vec2, y down; angle in radians).
- Each clip/matte/below input also has `has_<key>` (1.0 when connected).
Final function: `effect` / `transition` / `generate` (vec4, premultiplied). A buffer's function is `vec4 buffer(vec2 uv)`.
All targets of custom shaders are RGBA16F when the project is `canvas.hdr`, buffers always are.

## Where shaders are used
- effect: `clip.effects[]` or an effect-track clip (`clip.effect`). transition: `clip.transition`. generator: clip kind `'shader'`
  on a media track (`clip.effect` = {id, params, inputs}); it fills the canvas, takes transform, mask, effects, blend and transitions like a video.
- Keyframe paths: `effects.<index>.params.<key>`, `effect.params.<key>`, `transition.params.<key>` (local time may be negative there),
  `model.<field>`. Built-in effects get the same. Reordering or removing effects moves their keyframes along.
- `transition.align`: window is [cut - dur*align, cut + dur*(1-align)].
- `previous` (echo): the effect's own last output. Playing or exporting runs frame by frame; after a jump the renderer first
  runs `runup` earlier frames, so a still, the preview when paused and the export agree.

## Time
- `kf.time`: keyframes whose value is SOURCE time in seconds. When present it replaces speed, curve, reverse and freeze for the picture,
  the clip's timeline length is `out - in` (like a photo), and its own sound is silent. Works backwards and held.
- `smooth: 'flow' | 'blend'` applies to it as well: frames between source frames are made from both neighbours.
- Stored: `kf.time = [{ t: seconds from the clip start, v: source seconds, ease, bez? }]`, on video clips only. Such a clip always has
  `in: 0`, `out: its length on the timeline`, `speed: 1`, no curve, reverse or freeze (`tidyRemap` in project.ts puts any other form right,
  also in opened files). So `in` and `out` are not source points: ask `sourceSpan(clip)` (anim.ts) for the first and last source second shown.
- Moving an edge or cutting shifts `t` so every key stays on its timeline moment; keys may then lie before 0 or after the end, and still
  shape the part that shows. A slip adds to `v`. Before the first and after the last key the picture holds; in a transition's extra time
  it runs on at the speed it has at the edge. Trims have no limit from the source's length.
- Ask, don't look: `remapped(c)` has time keys; `atSpeed(c)` plays its source at speed / curve; `soundless(c)` freeze or time keys;
  `speedAt(c, t)` is negative backwards; `sourceTimeAt(c, t)` never below 0 (whoever reads the frame stops at the last one).
- Turning on, off and editing keys: lib/time-remap.ts (`remapOn`, `remapOff`, `withTimeKeys`, `addTimeKey`, `playFrom`, `slipTime`).
- Frames: lib/frame-stream.ts. The export hands `RemapReader` the list of moments it will show: forward stretches are one read, others are
  read in blocks of at most 80 MB. The preview uses the `<video>` for the paused frame and forward play, and decoded frames (`FramePool`,
  longest side 960) while playing backwards, held or under 0.06x. All pick file frame `round(src * fps + TIE)`.
- In-between frames come from the same smooth copy in preview, still and export. The export waits for it and fails with a message
  when it can't be made; the preview shows the plain frames until it is there. A matte video gets the same frames as its picture.
- `clip.clock = { at, after, id }`: this clip is a piece of a longer one, `at` seconds of it before the piece and `after` behind it; `id` is
  what its noise (uSeed) is made from. uTime, uProgress and loop animations count over the whole (`clockAt(c, local)`), so a cut or a trimmed
  head changes nothing. Absent on whole clips and where nothing runs by itself. The end of a whole clip still ends its uProgress: trimming
  it makes the look finish earlier. Make pieces with `splitClip` / `trimClip`; joining goes through `withClock`.
  An echo (`previous`) remembers over a cut too (`firstPiece` in lib/timing.ts).
- Compound clips: the clips inside are drawn whole (`compoundView`), so a window that starts in the middle of one doesn't restart it. In the
  compound's transitions its timeline plays on; where it has nothing more, the clips that were there last go on, and only sources stop at
  their first or last frame. `pictures(p)` (lib/inputs.ts) lists every shown clip with its times; `flattenProject` stays cut to the window
  (sound, breaking a compound apart).
- Keyframes before 0 and after the end (every property but `time` through the tools) are kept by all edits, count in transitions, and are
  dimmed in the curve editor.

## Other pieces
- `matteMedia`: gray video/image as the clip's cutout, sampled at the same source time as the clip. Used like removeBg when
  `removeBg` is on, and always readable by the clip's shaders as a `matte` input.
- `matte` (clip): `use: 'effects'` keeps the whole picture and only lets shaders know where the subject is; `best`, `shrink`, `soften`, `steady`,
  `strokes` (painted by hand, moved along `track`). Masks are worked out once per video and kept in `.cache/matte` (lib/ai/bake.ts, server/mattes.js).
- An input can be `{clip, part: 'cutout'}`: only that clip's cutout, white where the subject is.
- `res` on an effect, transition or generator (0.5, 0.25): drawn at that part of the size, then enlarged with a sharp bicubic pass.
- `echo` (clip): ghosts that follow it (`ghosts` in lib/timing.ts). They and other copies of a video share one player while playing (lib/sharing.ts).
- `shake`, `mirrorEdges` (clip): part of the placing step, after the clip's effects.
- Rendered previews (lib/prerender.ts, server/previews.js): half-second pieces, each tagged with a fingerprint of all that shows in it.
- The film looks of the library are ordinary shaders (lib/fx/looks.ts, ids `sh:look-…`); using one copies it into the project.
- `shutter`: motion blur of keyframed transform (sub-frame samples of the transform, not of the source).
- `kind: 'model'`: a .glb in media, see ModelLook.
- `canvas.hdr`: float compositing, clamped in the final pass. `canvas.beat`: tempo.
- Audio: fx params and `volume` keyframes; `audio.fx.<index>.params.<key>` paths animate a filter.

## Ownership while this is being built
Core renderer: renderer.ts, compose.ts, effects.ts, transitions.ts, shaders.ts. Time: anim.ts time map, engine.ts, exporter.ts, server/frames.js, smooth.
3D: lib/model3d.ts and its hook. Audio: audio*.ts, server/audio*.js. Lab and MCP: components/fx/*, lib/fx/*, lib/mcp/tools-fx.ts.
Touch another area only for a small hook, and say so.
