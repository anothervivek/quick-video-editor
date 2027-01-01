# AI assistants (MCP)

Quick Video Editor is an [MCP](https://modelcontextprotocol.io) server. Claude Desktop, Claude Code or any other MCP client can drive the editor that is open on your computer: it sees the timeline, looks at frames, edits, runs the on-device AI tools and exports. You watch every change happen, a small **"Claude is editing…"** pill shows what it is doing, and every tool call is a single undo step (⌘Z).

> "Cut the silences, add captions, put a lower third with my name, make it 9:16 and export for TikTok."

## Set it up

Open **Settings (⌘,) › AI assistants**. It shows the server status, connected assistants, recent assistant actions and ready-made setup for each client, with copy buttons.

### Claude Desktop
Click **Add to Claude Desktop**, then restart Claude Desktop. The button:
- runs only when you click it;
- backs up `~/Library/Application Support/Claude/claude_desktop_config.json` (Windows: `%APPDATA%\Claude\`) next to it first (`.backup-<time>`);
- adds or updates only the `quick-video-editor` entry under `mcpServers`, keeping every other server and setting;
- refuses to touch a config file that isn't valid JSON.

Or paste the snippet from Settings yourself. For the installed app on a Mac it looks like this (Settings shows the right paths on Windows):

```json
{
  "mcpServers": {
    "quick-video-editor": {
      "command": "/Applications/Quick Video Editor.app/Contents/MacOS/Quick Video Editor",
      "args": ["/Applications/Quick Video Editor.app/Contents/Resources/app.asar.unpacked/server/mcp-stdio.mjs"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

### Claude Code
Copy the command from Settings and run it in a terminal:

```bash
claude mcp add-json quick-video-editor '{"type":"stdio","command":"/Applications/Quick Video Editor.app/Contents/MacOS/Quick Video Editor","args":["/Applications/Quick Video Editor.app/Contents/Resources/app.asar.unpacked/server/mcp-stdio.mjs"],"env":{"ELECTRON_RUN_AS_NODE":"1"}}'
```

### Any client that speaks Streamable HTTP
Settings also shows the HTTP endpoint and token:

```bash
claude mcp add --transport http quick-video-editor http://127.0.0.1:<port>/mcp --header 'Authorization: Bearer <token>'
```

The port can change between launches (the app falls back to a random port if its usual one is taken) and **Regenerate token** changes the token, so prefer the stdio setup above: it always finds the app.

## How it works

```
Claude ──stdio──▶ mcp-stdio.mjs ──HTTP + token──▶ /mcp on the app's server ──SSE──▶ editor window
                  (opens the app for a tool)        (MCP SDK, one session         (runs the tool on the
                                                     per client)                   live editor state)
```

- **`server/mcp/index.js`**: the MCP server (`@modelcontextprotocol/sdk`, Streamable HTTP at `/mcp`, stateful sessions). It owns the token, the discovery file, resources, prompts, the Claude Desktop installer and the `/api/mcp/*` routes the Settings page uses. `import_media` runs here because it copies files on disk.
- **`server/mcp/bridge.js`**: forwards tool calls to the editor window over an SSE stream (`/api/mcp/bridge`) and takes back results and progress. If no window is open it opens one (desktop app) or the browser (`npm start`), waits up to 45 s, and fails the call clearly if the window closes mid-call. The newest window wins.
- **`server/mcp-stdio.mjs`**: a dependency-free stdio↔HTTP bridge. It reads the discovery file and proxies messages to the running editor. Assistants start it with every chat, so while the editor is closed it answers greetings and lists itself (from `mcp-about.json`) and opens Quick Video Editor only when a tool, prompt or resource is used. (Before the editor has ever run there is nothing to answer from, so the first chat opens it.) If the app restarts or the token changes it rediscovers the app, quietly starts a new session and retries.
- **`server/mcp/discovery.mjs`**: the discovery file `~/Library/Application Support/Quick Video Editor/mcp.json` (Windows: `%APPDATA%\Quick Video Editor\mcp.json`) (`{url, port, token, pid, …}`, mode 0600), written on start and removed on quit. Beside it `mcp-about.json` keeps what the editor told assistants last (instructions, tools, prompts, resources), for the bridge to repeat while the editor is closed.
- **`web/src/lib/mcp/`**: the tools themselves, in the page, calling the same functions the UI uses. `registry.ts` validates arguments against each tool's JSON Schema and wraps every editing tool in one undo step; `jobs.ts` runs long tasks (captions, reframe, stabilize, tracking, export) as jobs with progress; `bridge.ts` connects to the server once media and the session have loaded; `activity.ts` feeds the editing pill and the Settings log.

Long tasks report progress (`notifications/progress`) when the client sends a progress token. Tools that start a job accept `wait_seconds`; if the job isn't done by then they return a job id to poll with `get_job_status` (or `get_export_status`).

## Tools

### Save tokens (lean mode, on by default)

Listing all 156 tools costs a client about 34k tokens of context before it does anything. With **Settings → AI assistants → Save tokens** on, the server lists only the ~25 core tools (timeline, clips, text, effects, shaders, keyframes, batches, captions, silences, frames, export, undo) plus two helpers, about 9k tokens:

- `find_tools`: search the rest by keyword (`query: "color grade"`) or get full schemas by name (`names: ["auto_color"]`). With no arguments it lists every tool as a one-line signature.
- `run_tool`: run any tool by name with its arguments. Undo, history labels, validation and the activity log work exactly as for a listed tool.

The server instructions tell the assistant about this. Turning the switch off sends `tools/list_changed` and every tool is listed again. The Settings status shows both costs.

**Inspect**: `describe_timeline`, `get_project`, `get_clip`, `list_media` (files from other projects are marked `otherProject`), `get_transcript`, `get_job_status`, `cancel_job`, `list_effects`, `list_transitions`, `list_animations`, `list_text_styles`, `list_fonts`, `list_voices`, `list_templates`, `list_layouts`, `list_stickers`, `list_audio_effects`, `list_sound_effects`, `list_export_presets`

**See**: `render_frame` (a frame as an image, exactly as it will export), `render_contact_sheet` (a labeled grid of frames), `measure_playback` (plays a part once: frames lost, freezes, videos at once, the heaviest clips and effects), `render_preview` (finishes a heavy part into a file so it plays smoothly; exports are not affected)

**Media**: `import_media` (copy files from disk into the media library, optionally onto the timeline), `import_capcut_project`

**Edit**: `add_to_timeline`, `split_clip`, `trim_clip`, `move_clip`, `delete_clips`, `duplicate_clips`, `set_clip_properties` (including `speed_curve`: one of the 16 built-in speed ramps such as `velocity`, `bullet`, `whoosh`, or `none`; `matte`: what a cutout does and how its edge looks, `best` for the slower, cleaner model; `echo`: ghosts that follow; `shake`: camera shake; `mirrorEdges`), `set_keyframes`, `apply_effect` (with an optional named `style` from `list_effects`), `remove_effects`, `apply_transition`, `apply_animation`, `add_text`, `apply_template`, `apply_layout`, `add_sticker`, `set_canvas`, `add_marker`, `delete_markers`, `set_track`, `select_clips`, `seek`, `play`, `pause`, `undo`, `redo`

**Pro editing**: `group_clips`, `ungroup_clips`, `make_compound`, `break_compound`, `rename_compound`, `open_compound`, `close_compound`, `enable_clips`, `label_clips`, `ripple_trim`, `roll_edit`, `slip_clip`, `slide_clip`, `list_history`, `jump_history`. `set_track` also locks, renames, reorders and sizes tracks; clips on locked tracks can't be edited until the track is unlocked.

**Audio**: `audio_gain`, `normalize_audio`, `add_audio_effect`, `remove_audio_effects`, `apply_audio_preset`, `set_audio_role`, `set_ducking`, `set_clip_audio`, `add_music`, `add_sfx`, `muffle_audio` (a low-pass that closes for a moment and opens up exactly on time), `pause_song` (stops for some beats and goes on where it stopped, in time), `add_sounds` (up to 1000 hits in one step, each to the sample), `set_master_audio` (master volume, soft clip). `set_ducking` can dip under hits as well as speech. `set_keyframes` moves effect params: `audio.fx.<index>.params.<key>` (cutoffs glide in octaves; `list_audio_effects` marks what can move)

**AI (on device)**: `generate_captions`, `style_captions`, `remove_captions`, `remove_silences`, `remove_filler_words`, `detect_scenes`, `split_scenes`, `beat_markers`, `cut_to_beats`, `remove_background`, `fix_cutout` (paint a missing part in or a wrong one out; the stroke follows the movement), `auto_reframe`, `stabilize`, `track_motion`, `find_shorts`, `make_shorts`, `speak_text`, `enlarge_clip`

**Shaders and FX** (docs/FX.md is the contract): `shader_guide` (the shader language with two examples), `create_shader` (a new effect, transition or generated scene from GLSL; it is compiled first, and errors come back with the part and line), `update_shader`, `get_shader`, `list_shaders`, `delete_shader` (refused while something uses it, unless `force`), `add_generator` (a clip a shader draws), `set_shader_inputs` (params and connected pictures of a shader on a clip), `add_model` (a .glb clip), `export_fx_pack`, `import_fx_pack` (`.qvfx` files). `apply_effect` and `apply_transition` take custom shaders by their `sh:` id, with `params` and `inputs`; `apply_transition` also takes `align`. `render_scale` (0.5, 0.25) draws a heavy shader smaller and enlarges it. `list_shaders` also names the built-in film looks (liquid fire, black hole, star trails, lightning, god rays, TV on and off).

**Tempo and many edits at once**: `set_beat_grid` (bpm and first beat, or `from_song`), `set_keyframes_batch` (many clips and properties; times in clip seconds, timeline seconds or beats; sampled curves are fitted with few eased keys), `simplify_keyframes`, `apply_edit` (a list of tool calls as one undo step, all or nothing; `"$1.id"` in an argument is the id step 1 returned), `compare_frames` (the edit next to a reference video, with a difference picture, PSNR and SSIM)

**Text-based editing**: `get_edit_transcript`, `cut_words`, `restore_words`, `remove_fillers_from_transcript`, `shorten_pauses`, `tag_speaker`, `export_transcript`

**Sync and multicam**: `sync_by_audio`, `create_multicam`, `switch_angle`, `set_multicam_audio`, `list_multicams`

**Color**: `list_looks`, `apply_look` (68 built-in looks or a shared look code, added as a filter layer over the clips, with an amount), `auto_color`, `match_color`, `copy_color`, `reset_color`, `measure_color` (scope numbers for a clip or the preview), `show_scopes`. Wheels, curves and HSL are set with `set_clip_properties` (`adjust.wheels`, `adjust.curves`, `adjust.hsl`; partial values merge)

**Versions and missing media**: `list_versions`, `save_version`, `restore_version`, `list_missing_media`, `relink_media`. Before any destructive assistant edit the app keeps a safety version (reason `assistant`). Screen and camera recording has no tool on purpose: it captures the person's screen, so they start it themselves.

**Review**: `list_comments`, `add_comment`, `resolve_comment` (timestamped review notes; mark one addressed with a short reply), `check_edit` (offline media, black gaps, flash frames, reused footage, black frames, and with `listen` cuts mid-word or repeated words at cuts), `fix_edit_issue`, `get_brief`, `set_brief` (the brief or script saved with the project), `rough_cut_from_script` (finds each script line in the footage and lays out the takes in order), `send_to_editing_app` (FCPXML for Final Cut Pro / DaVinci Resolve, XML for Premiere Pro / Resolve), `fit_text_to_safe_area` (TikTok, Reels or Shorts)

**Projects and export**: `list_projects`, `save_project`, `open_project`, `new_project`, `export` (any preset such as `tiktok`, `reels`, `shorts`, `youtube`, or custom settings; ProRes 4444, WebM and PNG sequences with alpha on a transparent canvas; MP3/WAV, audio stems per track, a range, YouTube chapters; goes through the export queue), `get_export_status`, `cancel_export`

Each tool call appears in the History panel as one named step ("Claude: Ripple trim"). Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`). Bad arguments come back as a clear error that lists the known fields; unknown clip ids suggest how to find the right ones.

**Resources**: `qve://project` (project settings), `qve://timeline` (the timeline as text), `qve://media` (the media library).

**Prompts**: `address_review_comments` (work through open review notes and resolve each), `rough_cut_from_script`, `make_short` (turn a video into a vertical short), `clean_up_interview` (silences, filler words, loudness, captions), `captions_and_title`, `beat_edit` (cut footage to music), `youtube_ready` (16:9 export with chapters).

## Security

The server is for assistants on this computer only.
- It listens on `127.0.0.1` and accepts only `Host: 127.0.0.1|localhost|[::1]:<port>`, which blocks DNS rebinding.
- `/mcp` needs `Authorization: Bearer <token>`. The token is 32 random bytes in `<files folder>/.mcp-token` (mode 0600), compared in constant time. **Regenerate token** in Settings replaces it and closes every session; the stdio bridge picks up the new one by itself, HTTP clients need the new header.
- Requests from a web page are refused: a browser `Origin` other than the app's own gets 403, and no CORS headers are ever sent, so other sites can't call the server or read its answers.
- The editor window's bridge id is only sent on its own SSE stream, so nothing else can post fake results.
- Tools only touch the editor and its files folder. `import_media` copies the files you name into the media folder; nothing is uploaded, and the AI tools run on device.
- The Claude Desktop button changes that one config entry, only on click, after a backup.

## Settings for development

| Variable | Effect |
| --- | --- |
| `QVE_MCP_DISCOVERY` | Use another discovery file (the app and the bridge must agree). Also turns publishing on in snapshot runs. |
| `QVE_MCP_LAUNCH` | Command the stdio bridge runs to start the app when it isn't running (default `open -a "Quick Video Editor"`, or the bundle the bridge runs from; on Windows the installed program). |
| `QVE_MCP_WAIT` | Seconds the bridge waits for the app to start (default 90). |
| `QVE_CLAUDE_DESKTOP_CONFIG` | Claude Desktop config file the **Add to Claude Desktop** button edits (for testing). |

With `npm start`, the bridge runs with plain `node server/mcp-stdio.mjs`; Settings shows the matching command. `window.__qveDebug.mcp` exposes `manifest()`, `runTool(name, args)` and `activity` for poking at tools from the console.

Packaging: `server/mcp-stdio.mjs` and `server/mcp/discovery.mjs` are listed in `build.asarUnpack`, so clients can run them from `Contents/Resources/app.asar.unpacked/server/` with the app's own binary and `ELECTRON_RUN_AS_NODE=1`.
