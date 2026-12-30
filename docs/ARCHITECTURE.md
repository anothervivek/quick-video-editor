# Architecture (v0.3, "export what you see")

The preview and the export use the same compositor (`web/src/lib/renderer.ts`) and the same
per-frame description (`web/src/lib/compose.ts`). ffmpeg only decodes source frames,
encodes the finished frames and mixes audio. A visual feature is written once, in
TypeScript + GLSL, and it automatically exports exactly as previewed.

```
project + time t
  -> anim.ts        resolve every clip at t (keyframes, in/out/loop animations, speed/time map)
  -> compose.ts     build a FrameDesc (background, layers, transitions, effect passes)
  -> renderer.ts    WebGL2: per layer -> layer texture (crop, chroma key, clip adjust, clip LUT,
                    global look LUT, mask, clip effects) -> blend onto composite (blend modes)
                    -> adjustment/effect clips over the composite -> vignette/grain -> screen
```

Preview: video frames come from `<video>` elements (engine.ts), played at `playbackRate = speed`.
Export: video frames come from `GET /api/frames` (raw RGBA decoded by ffmpeg), the client renders
each output frame, reads pixels and POSTs them to the encoder (`/api/render-export`).

## Data model (web/src/lib/project.ts)

Clip fields beyond the basics (all optional in saved files, filled by `normalizeProject`):

| field | meaning |
|---|---|
| `speed` | constant speed multiplier (0.1–100). Timeline duration = (out - in) / speed |
| `curve` | optional speed curve: points `{x: 0..1 of clip, y: speed multiplier}`; overrides `speed` |
| `reverse` | play the source backwards (uses the reversed proxy from the server) |
| `preservePitch` | keep the audio pitch when speed != 1 |
| `freeze` | true = a still frame of the source at `in` (video only) |
| `kf` | keyframes: `Record<path, Keyframe[]>`; `path` is a numeric clip property such as `x`, `y`, `scale`, `rotation`, `opacity`, `volume`, `mask.feather`, `adjust.brightness`. `Keyframe = {t (s from clip start), v, ease}` |
| `anim` | `{in?: {id, dur}, out?: {id, dur}, loop?: {id, speed}}` preset animations (`web/src/lib/animations.ts`) |
| `transition` | `{id, dur}` transition INTO this clip from the previous adjacent clip on the same track (`web/src/lib/transitions.ts`) |
| `blend` | blend mode id (`normal`, `multiply`, `screen`, `overlay`, ... see renderer) |
| `crop` | `{l, t, r, b}` fractions of the source cut from each side |
| `mask` | `{shape: none/linear/mirror/circle/rect/heart/star, cx, cy, w, h, rot, feather, round, invert}` in layer-local units (0..1 of the layer box, center 0.5) |
| `chroma` | `{on, color '#rrggbb', strength 0..100, shadow 0..100}` |
| `removeBg` | `boolean` person segmentation matte (AI) |
| `cutout` | AI object cutout `{on, points: [{x, y (0..1 of the source frame), t (source s), add}], track?, trackKey?}`; `track` moves the clicks with the object and is filled by `lib/ai/cutout.ts` (matte via `needsMatte()` in lib/matte.ts) |
| `smooth` | `'off' \| 'blend' \| 'flow'` smooth slow motion for clips slowed below 1x (server/smooth.js copy; preview plays it, export reads it via `/api/frames?smooth=`) |
| `adjust` | per-clip color adjustments, same shape as `GradeParams` light/color + `lut {id, intensity}` |
| `effects` | per-clip effects `[{id, params}]` (`web/src/lib/effects.ts`) |
| `audio` | `{denoise, voice: id, normalize}` |

Track types: `media` (video/image/sticker clips), `text`, `audio`, `effect` (effect clips: adjustment
layers that apply an effect or adjustment to everything below them).
Clip kinds: `video`, `image`, `text`, `audio`, `sticker` (built-in art, `sticker: id`), `effect` (`effect: {id, params}`), `model` (a .glb file, `model: ModelLook`).

3D models: `server/glb.js` checks a file on import, `web/src/lib/model/model.worker.ts` reads it (`glb.ts`) and cuts it into pieces (`chunks.ts`),
`model/draw.ts` draws it in the Renderer's context (own depth and 4x antialiasing), `lib/model3d.ts` keeps the files and decides what to draw.
`ModelLook` (project.ts) is the whole look; its optional fields and their values without them are in `MODEL_MORE`. The cut follows seed, `part` (what bends, always cut off)
and `pieces` (a list of seed points in the file's coordinates instead of the seed); each combination is cut once and kept. Everything else is a uniform, so any number can move.
Not supported: Draco and meshopt compression, normal maps, animation. The page draws the thumbnail once and stores it with `PUT /api/media/:name/thumb`.

Project: `canvas.bgMode: 'color' | 'blur' | 'image'`, `canvas.bgBlur` (0..100), `canvas.bgImage`, `markers: [{t, color, note}]`.

## Server contracts

- `GET /api/frames?media=&from=&dur=&fps=&w=&h=[&stab=level][&reverse=1]`: raw RGBA frames,
  `w*h*4` bytes each, top row first, source time `from + i/fps` (fps filter), scaled to exactly w×h,
  same color conversion as the preview proxy. Aborting the request kills ffmpeg.
  With `yuv=1` the clip's own planar YUV may come instead: `X-Pixel-Format` names it (yuv420p, yuv420p10le, yuv444p or rgba), `X-Color` its matrix and range.
- `POST /api/render-export` `{canvas: {w,h,fps,pix?}, duration, audio: AudioClip[], output}` -> job.
  `canvas.pix: 'nv12'` sends frames already converted to BT.709 limited range (h264, hevc, webm; even sizes); the job's `frame.pix` says what was agreed.
  `POST /api/render-export/:id/frames` (octet-stream, N whole frames) answers after the write drained.
  `POST /api/render-export/:id/finish` closes the video input. Poll `GET /api/export/:id`; cancel with
  `POST /api/export/:id/cancel`.
- `AudioClip = {media, in, start, dur (timeline s), volume, fadeIn, fadeOut, speed, reverse, preservePitch, volumeKeys?: [{t, v}], denoise?, voice?, normalize?}`.
- `GET|POST /api/media/:name/reverse` reversed copy (like stabilize).
- `GET|POST /api/media/:name/smooth?mode=blend|flow&mult=2..10&from=&to=[&stab=]` smooth slow motion copy of the source span
  [from, to) with `mult`x the frames (`.cache/smooth/*.mp4`, served at `/cache/smooth/`). `/api/frames` takes `smooth=mode:mult:from:to`
  to read it (source times stay the same). `GET /api/ai/model/:id` (face | object | magic) downloads/serves the on-device vision
  models (server/vision.js). Vision tools (reframe, motion tracking, object cutout, smooth) live in `web/src/lib/ai/`; the player
  overlays for picking objects and drawing track boxes are in `web/src/components/viewer/VisionOverlay.tsx`.
- `GET|POST /api/media/:name/afx?denoise=0|1&voice=id&reverse=0|1` the whole source sound with the export's noise
  reduction and voice filters (`.cache/afx/*.m4a`, same timeline as the source or reversed copy); the player plays it
  in place of the clip's own sound (lib/audiofx.ts). `POST /api/tts {text, voice, rate}` makes a media file with macOS `say` or the Windows voices (System.Speech).

## Server foundations

- `server/bin.js`: start every ffmpeg with `spawnTool` / `run`. They hide the console window on Windows and stop the process when the app quits.
- `server/encoders.js`: `pickEncoder(codec, w, h)` tries the system's hardware encoders (VideoToolbox; NVENC, Quick Sync, AMF, Media Foundation)
  with a tiny real encode and returns the first that works, or null for libx264 / libx265. Never name an encoder anywhere else.
- `server/files.js`: `writeAtomic` for every file the user would miss, `receiveFile` for uploads (an interrupted one leaves nothing).
- `server/native.js`: show, open, trash, pick a folder. Trashing never deletes: if the Trash / Recycle Bin refuses, the file stays and the call fails.
- `server/paths.js`: `fileBase` makes a name valid on macOS and Windows; `safeJoin` keeps a path inside its folder.
- `server/cache.js`: removes the longest unused copies from `.cache` above a limit. Models and the user's files are never touched.
- `server/security.js`: every request must come from the editor's own page (Host, Origin, Sec-Fetch-Site) or from a program that isn't a browser.

## macOS and Windows

- The page: `web/src/lib/platform.ts` has the system, shortcut labels (`keys('⇧⌘S')` gives `Ctrl+Shift+S`) and words like Finder / Explorer.
  It puts `platform-mac` or `platform-win` on `<html>` for CSS. On Windows the window buttons are drawn over the right end of the top bar.
- `.github/workflows/build.yml` builds, tests and packages on both systems and keeps the installers for 5 days. It publishes nothing.
- `scripts/after-pack.mjs` adds the Visual C++ runtime to the Windows package (only when building on Windows).
- Tests named `platform-*` cover all of this.

## Conventions for contributors

- Each feature area keeps its CSS in its own file next to its component (`Foo.css`, imported by `Foo.tsx`).
- Icons: `lucide-react`.
- No copied CapCut art, names of their presets, or assets: the UI and presets are ours.
- `npx tsc --noEmit -p .` must pass; check visually with the Electron snapshot aid
  (`QVE_SNAPSHOT=/abs/out.png QVE_SNAPSHOT_JS='…' PORT=53xx QVE_DATA=/scratch/dir npx electron .`, after `npx vite build`).

## Shader Lab, packs and the beat grid

- `web/src/lib/fx/`: pure helpers (`keyfit` curves to few keyframes, `beats`, `check` definitions, `pack` .qvfx files, `ops` on a project, `values`, `compare`)
  and the Lab's state (`lab.ts`), its preview (`lab-preview.ts`: a tiny project through the real compositor) and "My shaders" (`library.ts`, `<data>/shaders.json`, server/shaders.js).
- The Lab (`web/src/components/fx/`) saves a project shader as you type whenever it compiles; text that doesn't is a draft until it does.
- `canvas.beat` is the tempo. `beat-view.ts` gives edits the beats to snap to (a setting of the window, not the project).

## App shell (settings, shortcuts, exports, home)

- Settings: `<data>/settings.json` (server/settings.js, `GET|PUT /api/settings`), client store `web/src/lib/settings.ts`.
  The export folder setting re-points `DIRS.exports`, so every export route follows it.
- Keyboard shortcuts: every action and its default keys live in `web/src/lib/keymap.ts`; components register handlers with
  `registerActions({ id: fn })`. Custom bindings are stored in settings (`keymap`). Add new shortcuts there, not as raw key listeners.
- Export queue: `web/src/lib/exportQueue.ts` runs exports one at a time from a snapshot of the edit (`snapshotEdit()`), each with its
  own offscreen Renderer. `OutputOptions` also takes `size` (exact output; another shape is letterboxed) and `range` (part of the timeline).
- Preview proxies: `GET|POST /api/media/:name/proxy?size=640|960|1280|1920` (server/media.js) make light copies of big videos;
  `web/src/lib/proxy.ts` picks one by the preview quality and the proxy setting. Only the preview player uses them; exports decode originals.
- Projects: `server/projects.js` also keeps a thumbnail per project (`<name>.qve.jpg`), renames, duplicates and moves projects to the Trash.
- Snapshot runs (`QVE_SNAPSHOT`) load the page with `?snapshot=1`: no first-run tour or home screen. Open them from a script with
  `__qveDebug.appState.app.set({ homeOpen: true })` / `{ tourOpen: true }`.
