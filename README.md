# Quick Video Editor

A desktop video editor for macOS with the toolset of a modern short-form editor: multi-track timeline, keyframes, speed curves, transitions, effects, masks, green screen, stickers, animated text, auto captions, background removal and stabilization, plus a LUT-based color grade. Everything runs locally.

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
- **Left rail:** Media, Audio, Text, Stickers, Effects, Transitions, Captions, Filters. Click a card to add it at the playhead, or drag it onto the timeline. Effect and transition cards preview live on hover.
- **Center:** the player. Under it: aspect ratio, zoom and preview quality, grid / safe zones, save frame (camera), full screen (F).
- **Right:** the first tab follows the selection. A clip shows sub-tabs: **Basic** (position, scale, rotation, opacity, blend mode, crop, background, stabilize, all with keyframes), **Speed** (constant or curve, reverse, freeze, keep pitch), **Animate** (in / out / loop), **Adjust** (this clip's color and filter, with keyframes), **Mask**, **Cutout** (green screen, remove background), **Effects**, **Audio** (volume keyframes, fades, noise reduction, loudness, voice effects; the player plays noise reduction and voice effects as the export will). Text clips add a **Text** tab with 36 styles, outline, background, shadow, glow, curved text, word highlight and text-to-speech. With nothing selected it shows the **Project** settings. The **Color** tab is the look for the whole edit.
- **Bottom:** the timeline. Toolbar: split, delete, duplicate, freeze frame, reverse, mirror, rotate, crop, speed, split all tracks, close gap, marker; on the right hover-preview, snapping, main-track magnet and linkage. Click the **+** on a cut to add a transition.
- Drag the side panels' inner edges to resize them. Click any slider's number to type an exact value, double-click a slider to reset it. Press **?** for every shortcut.

## Features at a glance
| Area | What you get |
| --- | --- |
| Timeline | Multi-track layers, speed-aware trim/split, ripple/roll/slip/slide trims, groups and compound clips, track lock/height/reorder, history panel, command palette (⌘K), markers, multi-select + marquee, copy/paste, magnet, linkage (linked clips stay on the same footage moment), hover preview, keyframe diamonds, waveforms |
| Motion | Keyframes on position/scale/rotation/opacity/volume/pan/mask/color adjustments; keyframe curve editor with bezier easing; 25 in/out/loop animations; motion tracking; auto reframe |
| Time | Speed 0.1–10×, speed curves, reverse, freeze frame, keep pitch, smooth slow motion (frame blending / optical flow) |
| Look | Blend modes (15), masks (7 shapes), crop, chroma key, remove background and click-to-cut-out any object (on-device AI), per-clip color + filter, global grade, split-screen / picture-in-picture layouts (11) |
| Color | Scopes (waveform, RGB parade, vectorscope, histogram), false color and zebras, one-click auto color, match color to another shot, copy/paste color, curves, color wheels, HSL per hue band, before/after split |
| Audio | Right-click › Audio (gain, normalize, mute, fades, detach/link, presets); effects rack: EQ with draggable curve, high/low cut, compressor, limiter, gate, de-esser, de-hum, noise reduction, voice isolation, reverb, delay, pitch, stereo tools; Dialogue/Music/SFX/Ambience quick fixes; mixer with meters, solo and mute; loudness targets; auto-ducking; cut to the beat. The player sounds exactly like the export. |
| Library | 35 effects, 22 transitions, ~200 stickers, 36 text looks, 28 animated text templates, 18 sound effects, voiceover recording, extract audio |
| Text-based editing | Edit the video by editing its transcript: delete words to cut them, remove filler words and long pauses in one click, search, tag speakers, export TXT / Markdown / SRT / VTT |
| Multicam | Sync camera angles and a separate mic by their sound, then switch angles live while it plays (keys 1–9), frame-exact |
| AI (on your Mac) | Auto captions (any spoken language, or translated to English) with 16 looks and karaoke modes, remove background, object cutout, auto reframe, motion tracking, remove silences, cut filler words, split scenes, beat markers, voice isolation |
| Export | Presets for TikTok, Reels, Shorts, YouTube, Instagram, X; MP4 H.264/HEVC, MOV ProRes, GIF, MP3/WAV; transparent video (ProRes 4444, WebM) and PNG sequences on a transparent canvas; audio stems per track; 480p–4K; export queue (keep editing while it renders); range export; YouTube chapters from markers; captions as SRT |
| Record | Screen, window and camera recording (camera as a bubble over the screen), with microphone, countdown and pause; lands straight on the timeline |
| Safety | Version history with previews (autosaves, safety copies before big changes, restore or restore as a copy), crash recovery, relink missing media |
| App | Home screen with recent projects, settings (⌘,) with custom shortcuts, lightweight previews for 4K footage, guided tour, About and feedback |

The AI models download once on first use into `.cache/models` (Whisper base ≈135 MB, MIT; MediaPipe segmenters and detectors, Apache-2.0; RNNoise voice isolation, BSD). Your videos never leave the Mac.

## AI assistants (MCP)
Quick Video Editor is an MCP server, so Claude Desktop, Claude Code or any MCP client can edit with you in the open editor: ask for "cut the silences, add captions, put a lower third with my name, make it 9:16 and export for TikTok" and watch it happen. Assistants can inspect the timeline, look at rendered frames, import media, edit, edit by transcript, sync multicam, grade color (and check it with scope numbers), mix audio, run the on-device AI tools, restore versions and export. Every tool call is one undo step, destructive ones also leave a safety version, and a "Claude is editing…" pill shows what's going on.

Set it up in **Settings (⌘,) › AI assistants**: click **Add to Claude Desktop** (it backs up your config and keeps your other servers), or copy the Claude Code command. The connection is local only and protected by a token. Tools, prompts and the security model: `docs/MCP.md`.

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
The preview and the export use the same WebGL compositor (`web/src/lib/renderer.ts`) and the same frame description (`web/src/lib/compose.ts`). The export renders every frame at output resolution, reads it back and streams it to ffmpeg, which only encodes and mixes the audio; source video frames are decoded by ffmpeg (`/api/frames`), so they are frame-exact. A visual feature is written once and always exports exactly as previewed. Details: `docs/ARCHITECTURE.md`.

## Shortcuts
| Key | Action |
| --- | --- |
| Space | Play / pause |
| ← / → | Frame step (Shift = 1 s) · Home / End jump to start / end |
| ⌘B or S | Split at playhead (selected clips, or everything under the playhead) |
| Q / W | Trim clip start / end to the playhead |
| ⌫ | Delete selected (ripple button closes the gap) |
| ⌘D | Duplicate · ⌘A select all · Esc deselect |
| N | Snapping · ⇧L loop · ⇧M mute preview · M add marker |
| J / K / L | Play backwards / pause / play (press again for faster) |
| ⌘C / ⌘X / ⌘V | Copy / cut / paste clips at the playhead |
| ⇧⌘B · ⇧⌘D | Split all tracks · delete and close the gap |
| ⇧⌘C | Crop on the player · F full screen · G grid |
| ⌘S / ⌘O | Save / open project |
| C | Before / after split view · hold `\` for the original |
| + / − / 0 | Zoom timeline in / out / fit (⌘ + scroll zooms too) |
| ⌘Z / ⇧⌘Z | Undo / redo (grade and timeline) |
| ⌘E | Export · ⌘I import media |
| ⇧⌘R / ⇧⌘Y | Record screen / camera · version history |
| ? | Show all shortcuts |

`npm run samples` regenerates the example LUTs in `luts/Examples`.

---
Made with ❤️ by [@anothervivek](https://anothervivek.com). Feedback and anything else: hello@anothervivek.com
