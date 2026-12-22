# Quick Video Editor

A desktop video editor for macOS: a multi-track timeline (video, photo, text and audio layers), CapCut-style stabilization and a LUT-based color grade on top. Drop LUTs into a folder, edit, grade, export.

## Run it

```bash
npm install       # once
npm run app       # build the UI and open the desktop app
npm run dist      # package Quick Video Editor.app (+ .dmg) into release/
npm start         # or: run in the browser with hot reload, http://localhost:5317
```

ffmpeg and ffprobe are bundled (`ffmpeg-static`, `@ffprobe-installer/ffprobe`), so nothing else needs installing. Set `FFMPEG_PATH` / `FFPROBE_PATH` to use other builds; stabilization needs one with vid.stab.

The desktop app keeps your files in **~/Documents/Quick Video Editor** (File › Show Files in Finder). `npm start` uses the folders inside this project.

## Layout
- **Left:** Media, Text and Filters (LUTs and your saved looks).
- **Center:** the player. The ratio button under it switches the canvas between 16:9, 9:16, 1:1 and more.
- **Right:** the first tab follows the selection: the clip's settings (transform, stabilize, fade, volume, text), or the **Project** settings (size, frame rate, background) when nothing is selected. The **Color** tab is the look for the whole edit (filter strength, Basic, Curves, Wheels, Effects).
- **Bottom:** the timeline, with Split, Delete, Duplicate and Stabilize in its toolbar.
- Drag the side panels' inner edges to resize them (double-click resets; sizes are remembered). Click any slider's number to type an exact value, double-click a slider to reset it. Press **?** for every shortcut.

## Stabilization
Select a video and turn on **Stabilize** (right panel, or the timeline toolbar). Pick a strength:

| Strength | What it does |
| --- | --- |
| Minimal crop | Light smoothing, keeps most of the frame |
| Recommended | Balanced |
| Most stable | Strongest smoothing, zooms in the most |

It runs vid.stab in two passes: the camera shake is analyzed once per file (about 2× the clip's length at 1080p), then a steadied copy is rendered per strength (cached in `.cache/stab`). The player shows the original until the copy is ready, then switches. Export waits for any clip that is still stabilizing.

## Folders
| Folder | What goes there |
| --- | --- |
| `luts/` | Your LUTs. `.png` from Lens Studio / Effect House / Effect Maker (strips, grids, Hald) and `.cube`. Sub-folders become categories. New files show up live. |
| `media/` | Imported videos, photos (`.png .jpg .webp`) and audio (`.mp3 .wav .m4a .aac .flac .ogg .aiff`). |
| `presets/` | Saved looks (JSON). |
| `exports/` | Exported videos and LUTs. |
| `.cache/` | Thumbnails, preview proxies, waveforms and stabilized copies (safe to delete). |

## Editing
- **Tracks are layers.** The top track is drawn on top. Video tracks hold video and photos, text tracks hold titles, and audio tracks hold music. Reorder tracks with the arrows on the track header, and hide or mute any track.
- **Add clips** by clicking a media card (video and photos go to the end of the main track, audio goes to the playhead) or by dragging onto a track. Drop on *Drop here for a new track* to start a new layer.
- **Move** clips by dragging, across tracks too. **Trim** by dragging a clip's edges. Edges snap to other clips and the playhead (toggle with the magnet or `N`).
- **Picture in picture**: select a layer and drag it in the player, pull a corner to scale, or use the top knob to rotate (Shift snaps to 15°). The right panel has exact position, scale, rotation, opacity, fit/fill, flip, fades and volume.
- **Text**: pick a style in the Text panel. Edit the words, font, size, color, outline, shadow and background box in the right panel. Double-click text in the player to edit it.
- **Project** settings (nothing selected): aspect ratio (16:9, 9:16, 1:1, 4:5, …), resolution, frame rate and background color. Until you change it, the canvas follows the first clip.

## How it works
Every per-pixel adjustment (LUT + light, color, wheels, curves, fade) is baked into a single 3D LUT. The look applies to every video and photo layer that has *Use the look on this clip* on (text is never graded). The WebGL preview composites the layers with that LUT, and the ffmpeg export builds the same composite (overlays, rotation, opacity, fades, audio mix), so the export matches the preview. Vignette and grain cover the whole frame; sharpen applies per graded layer.

## Shortcuts
| Key | Action |
| --- | --- |
| Space | Play / pause |
| ← / → | Frame step (Shift = 1 s) · Home / End jump to start / end |
| ⌘B or S | Split at playhead (selected clips, or everything under the playhead) |
| Q / W | Trim clip start / end to the playhead |
| ⌫ | Delete selected (ripple button closes the gap) |
| ⌘D | Duplicate · ⌘A select all · Esc deselect |
| N | Snapping · L loop · M mute preview |
| C | Before / after split view · hold `\` for the original |
| + / − / 0 | Zoom timeline in / out / fit (⌘ + scroll zooms too) |
| ⌘Z / ⇧⌘Z | Undo / redo (grade and timeline) |
| ⌘E | Export · ⌘I import media |
| ? | Show all shortcuts |

`npm run samples` regenerates the example LUTs in `luts/Examples`.
