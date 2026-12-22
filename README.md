# Quick Video Editor

Minimal black & white editor for video: a multi-track timeline (video, photo, text and audio layers) with a LUT-based color grade on top. Drop LUTs into a folder, edit, grade, export.

```bash
npm install     # once
npm start       # opens http://localhost:5317
```

## Folders
| Folder | What goes there |
| --- | --- |
| `luts/` | Your LUTs. `.png` from Lens Studio / Effect House / Effect Maker (strips, grids, Hald) and `.cube`. Sub-folders become categories. New files show up live. |
| `media/` | Imported videos, photos (`.png .jpg .webp`) and audio (`.mp3 .wav .m4a .aac .flac .ogg .aiff`). |
| `presets/` | Saved looks (JSON). |
| `exports/` | Exported videos and LUTs. |

## Editing
- **Tracks are layers.** The top track is drawn on top. Video tracks hold video and photos, text tracks hold titles, and audio tracks hold music. Reorder tracks with the arrows on the track header, and hide or mute any track.
- **Add clips** by clicking a media card (video and photos go to the end of the main track, audio goes to the playhead) or by dragging onto a track. Drop on *Drop here for a new track* to start a new layer.
- **Move** clips by dragging, across tracks too. **Trim** by dragging a clip's edges. Edges snap to other clips and the playhead (toggle with the magnet or `N`).
- **Picture in picture**: select a layer and drag it in the viewer, pull a corner to scale, or use the top knob to rotate (Shift snaps to 15°). The Layer tab has exact position, scale, rotation, opacity, fit/fill, flip, fades and volume.
- **Text**: pick a style in the Text tab. Edit the words, font, size, color, outline, shadow and background box in the Layer tab. Double-click text in the viewer to edit it.
- **Canvas** tab: aspect ratio (16:9, 9:16, 1:1, 4:5, …), resolution, frame rate and background color. Until you change it, the canvas follows the first clip.

## How it works
Every per-pixel adjustment (LUT + light, color, wheels, curves, fade) is baked into a single 3D LUT. The look applies to every video and photo layer that has *Apply the look* on (text is never graded). The WebGL preview composites the layers with that LUT, and the ffmpeg export builds the same composite (overlays, rotation, opacity, fades, audio mix), so the export matches the preview. Vignette and grain cover the whole frame; sharpen applies per graded layer.

## Shortcuts
| Key | Action |
| --- | --- |
| Space | Play / pause |
| ← / → | Frame step (Shift = 1 s) · Home / End jump to start / end |
| S | Split at playhead (selected clips, or everything under the playhead) |
| Q / W | Trim clip start / end to the playhead |
| ⌫ | Delete selected (ripple button closes the gap) |
| ⌘D | Duplicate · ⌘A select all · Esc deselect |
| N | Snapping · L loop · M mute preview |
| C | Before / after split view · hold `\` for the original |
| + / − / 0 | Zoom timeline in / out / fit (⌘ + scroll zooms too) |
| ⌘Z / ⇧⌘Z | Undo / redo (grade and timeline) |
| ⌘E | Export |

`npm run samples` regenerates the example LUTs in `luts/Examples`.
