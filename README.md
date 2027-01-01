<p align="center">
  <img src="docs/images/logo.png" width="112" alt="Quick Video Editor logo" />
</p>

<h1 align="center">Quick Video Editor</h1>

<p align="center">
  <b>A fast, friendly video editor for macOS and Windows, with pro tools and on-device AI.</b><br/>
  Multi-track timeline · auto captions · text-based editing · color grading · multicam · AI assistant support (MCP)
</p>

<p align="center">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-Apple%20silicon-111?logo=apple" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-111" />
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-100%25%20on%20your%20computer-1fb6c1" />
  <img alt="MCP" src="https://img.shields.io/badge/MCP-131%20tools-7c3aed" />
</p>

<p align="center">
  <a href="https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-mac-arm64.dmg"><img alt="Download for macOS" src="https://img.shields.io/badge/Download-macOS%20(Apple%20silicon)-1fb6c1?style=for-the-badge&logo=apple&logoColor=white" /></a>
  <a href="https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-windows-x64.exe"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows%2010%20%2F%2011-1fb6c1?style=for-the-badge" /></a>
  <br/><sub><a href="https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-mac-x64.dmg">Mac with an Intel processor</a> · macOS 13 or later · Windows 10 or 11, 64-bit · <a href="https://github.com/anothervivek/quick-video-editor/releases">all releases</a></sub>
</p>

<p align="center">
  <img src="docs/images/hero.jpg" alt="Quick Video Editor: timeline, player and inspector" />
</p>

Quick Video Editor is simple enough for a first short and deep enough for a client cut. Your footage never leaves your computer: captions, background removal, reframing and voice cleanup run locally.

## Highlights

- 🎬 **Real timeline.** Unlimited layers, keyframes with curves, speed ramps, ripple / roll / slip / slide trims, compound clips, and a zoom bar you can stretch from either end.
- ✂️ **Shorts from long videos.** Finds the best moments of a talk or podcast and makes a vertical, captioned project of each.
- 💬 **Captions and text-based editing.** Transcribe in any language, style captions with 16 looks, and cut the video by deleting words from the transcript.
- 🔤 **160 fonts and hundreds of text looks**, plus every font installed on your computer.
- 🔍 **Enlarge with AI.** Small or old footage and photos at twice the size, sharper than plain scaling.
- 📂 **Bring your CapCut projects.** Opens them from your computer with cuts, layers, text, keyframes and speed.
- 🎨 **Color like a pro.** Scopes, wheels, curves, HSL, auto color, match color between shots, and LUTs from any app.
- 🎙️ **Audio that just works.** Voice isolation, EQ, compressor, auto-ducking, loudness targets, and a mixer. The player sounds exactly like the export.
- 🗣️ **Natural voices.** Type a line and hear it read by a natural voice, or by your own from a short recording. All on your computer.
- 🎥 **Multicam and recording.** Sync angles by their sound and switch live; record your screen with a camera bubble.
- 📝 **Review before you ship.** Timestamped comments, an edit check (black gaps, flash frames, clipped words), a rough cut from your script, and safe zones for TikTok / Reels / Shorts.
- 🤖 **Edit with an AI assistant.** Connect Claude Desktop, Claude Code or any MCP client and say "cut the silences, add captions, make it 9:16". Every change is one undo step.
- 📤 **Export anywhere.** One-click presets for every platform, ProRes and transparent video, audio stems, and timelines for Final Cut Pro, Premiere Pro and DaVinci Resolve.

## A closer look

<table>
  <tr>
    <td width="50%"><img src="docs/images/review.jpg" alt="Review comments and the edit check" /><br/><sub><b>Review.</b> Comments pinned to the timeline and an edit check before export.</sub></td>
    <td width="50%"><img src="docs/images/transcript.jpg" alt="Text-based editing" /><br/><sub><b>Transcript.</b> Edit the video by editing its words.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/color.jpg" alt="Color grading with scopes" /><br/><sub><b>Color.</b> Waveform, vectorscope, wheels, curves and HSL.</sub></td>
    <td width="50%"><img src="docs/images/export.jpg" alt="Export presets" /><br/><sub><b>Export.</b> Platform presets, a background queue and YouTube chapters.</sub></td>
  </tr>
</table>

## Install

### Mac

1. [Download the DMG](https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-mac-arm64.dmg), open it and drag **Quick Video Editor** into **Applications**. For a Mac with an Intel processor use [this one](https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-mac-x64.dmg).
2. The first time, **right-click the app › Open** and confirm (the app isn't notarized by Apple yet). If macOS says it is damaged, run `xattr -dr com.apple.quarantine "/Applications/Quick Video Editor.app"` once in Terminal.

### Windows

Windows 10 or 11, 64-bit.

1. [Download the installer](https://github.com/anothervivek/quick-video-editor/releases/latest/download/Quick-Video-Editor-windows-x64.exe) and run it. It installs for your account only and needs no administrator rights.
2. The app isn't signed, so SmartScreen may say *Windows protected your PC*. If you got the installer from this repository or built it yourself, choose **More info › Run anyway**.

Shortcuts are the same with **Ctrl** instead of ⌘ and **Alt** instead of ⌥. Press **Alt** or **F10** for the menu.

### Updates

The app looks for a new version twice a day (turn it off in **Settings › About**) and shows **Update** in the top bar when there is one. It downloads and installs only when you say so, and only a file that matches the checksum on the releases page.

## Build from source

Requires a Mac or a 64-bit Windows PC, and Node.js 22 or newer.

```bash
git clone https://github.com/anothervivek/quick-video-editor.git
cd quick-video-editor
npm install       # once
npm run app       # build the UI and open the desktop app
npm run dist      # package the app for this system into release/ (.dmg, or .exe on Windows)
npm test          # server and unit tests
npm run test:e2e  # tests in the real app
npm start         # or: run in the browser with hot reload, http://localhost:5317
```

ffmpeg and ffprobe are bundled (`ffmpeg-static`, `@ffprobe-installer/ffprobe`), so nothing else needs installing. Set `FFMPEG_PATH` / `FFPROBE_PATH` to use other builds; stabilization needs one with vid.stab. Build the Windows installer on Windows: only there is the Visual C++ runtime for captions added. For Intel Macs see `scripts/intel-mac.mjs`. `QVE_SOFTWARE_ENCODER=1` turns hardware encoding off.

The desktop app keeps your files in **~/Documents/Quick Video Editor** (File › Show Files in Finder), on Windows in **Videos\Quick Video Editor**. `npm start` uses the folders inside this project.

## Layout
- **Left rail:** Media, Audio, Text, Stickers, Effects, Transitions, Captions, Transcript, Multicam, Script, Review, Filters. Click a card to add it at the playhead, or drag it onto the timeline. Filters and effects become layers on the timeline: they change everything below them while they play, a tap on another card swaps the layer, and ⇧-click stacks one more. Effect and transition cards preview live on hover. The Media panel shows this project's files; a new project starts empty.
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
| Library | 49 effects with 76 one-tap styles, 68 color looks, a searchable LUT library that stays light with thousands of LUTs, 40 transitions, ~200 stickers, 36 text looks, 28 animated text templates, 18 sound effects, voiceover recording, extract audio |
| Text-based editing | Edit the video by editing its transcript: delete words to cut them, remove filler words and long pauses in one click, search, tag speakers, export TXT / Markdown / SRT / VTT |
| Multicam | Sync camera angles and a separate mic by their sound, then switch angles live while it plays (keys 1–9), frame-exact |
| AI (on your computer) | Auto captions (any spoken language, or translated to English) with 16 looks and karaoke modes, remove background, object cutout, auto reframe, motion tracking, remove silences, cut filler words, split scenes, beat markers, voice isolation, shorts from a long video, natural voices and your own voice, enlarge 2× |
| Export | Send the timeline to Final Cut Pro, Premiere Pro or DaVinci Resolve (FCPXML / XML); presets for TikTok, Reels, Shorts, YouTube, Instagram, X; MP4 H.264/HEVC/AV1, MOV ProRes, GIF, MP3/WAV; transparent video (ProRes 4444, WebM) and PNG sequences on a transparent canvas; audio stems per track; 480p–4K; export queue (keep editing while it renders); range export; YouTube chapters from markers; captions as SRT |
| Record | Screen, window and camera recording (camera as a bubble over the screen), with microphone, countdown and pause; lands straight on the timeline |
| Safety | Version history with previews (autosaves, safety copies before big changes, restore or restore as a copy), crash recovery, relink missing media |
| Review | Timestamped review comments pinned to the timeline (an AI assistant can resolve them), edit check before export (black gaps, flash frames, reused footage, black frames, cuts mid-word, repeated words), brief / script saved with the project and a rough cut built from it, safe zones for TikTok / Reels / Shorts, duplicate detection on import |
| App | Home screen with recent projects, settings (⌘,) with custom shortcuts, lightweight previews for 4K footage, guided tour, About and feedback |

The AI models download once on first use into `.cache/models` (Whisper base ≈135 MB, MIT; MediaPipe segmenters and detectors, Apache-2.0; [ormbg](https://huggingface.co/onnx-community/ormbg-ONNX) for best-quality cutouts ≈88 MB, Apache-2.0; RNNoise voice isolation, BSD; Supertonic 2 voices ≈263 MB, [OpenRAIL](https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX), which has rules about what you may not use it for; Chatterbox Turbo for your own voice ≈725 MB, MIT). The enlarging model (Real-ESRGAN, BSD) and the fonts (SIL Open Font License or Apache-2.0) come with the app, each with its license next to it. Your videos never leave the computer.

## AI assistants (MCP)
Quick Video Editor is an MCP server, so Claude Desktop, Claude Code or any MCP client can edit with you in the open editor: ask for "cut the silences, add captions, put a lower third with my name, make it 9:16 and export for TikTok" and watch it happen. Assistants can inspect the timeline, look at rendered frames, import media, edit, edit by transcript, sync multicam, grade color (and check it with scope numbers), mix audio, run the on-device AI tools, restore versions and export. Assistants can also read your brief, work through review comments and build a rough cut from a script. Every tool call is one undo step, destructive ones also leave a safety version, and a pill in the top bar shows which assistant is editing.

Set it up in **Settings (⌘,) › AI assistants**: click **Add to Claude Desktop** (it backs up your config and keeps your other servers), or copy the Claude Code command. The connection is local only and protected by a token. Tools, prompts and the security model: `docs/MCP.md`.

## Stabilization
Select a video and turn on **Stabilize** (right panel, or the timeline toolbar). Pick a strength:

| Strength | What it does |
| --- | --- |
| Minimal crop | Light smoothing, keeps most of the frame |
| Recommended | Balanced |
| Most stable | Strongest smoothing, zooms in the most |

It runs vid.stab in two passes: the camera shake is analyzed once per file (about 2× the clip's length at 1080p), then a steadied copy is rendered per strength (cached in `.cache/stab`). The player shows the original until the copy is ready, then switches. An export waits by itself for clips that are still being prepared (steadied, reversed, smooth slow motion).

## Folders
| Folder | What goes there |
| --- | --- |
| `luts/` | Your LUTs. `.png` from Lens Studio / Effect House / Effect Maker (strips, grids, Hald) and `.cube`. Sub-folders become categories. New files show up live. |
| `media/` | Imported videos, photos (`.png .jpg .webp`) and audio (`.mp3 .wav .m4a .aac .flac .ogg .aiff`) of all projects. |
| `presets/` | Saved looks (JSON). |
| `exports/` | Exported videos and LUTs. |
| `.cache/` | Thumbnails, preview proxies, waveforms and stabilized copies. The longest unused ones are removed when it gets too big (safe to delete). |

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

## License
The code is under the [MIT License](LICENSE). It does not cover the color looks in `luts/` outside `luts/Examples`, or the parts made by others that the app comes with or downloads, which keep their own licenses: among them FFmpeg (`ffmpeg-static`, GPL-3.0-or-later), ffprobe (LGPL-2.1) and the AI models listed above.

---
Made with ❤️ by [@anothervivek](https://anothervivek.com). Feedback and anything else: hello@anothervivek.com
