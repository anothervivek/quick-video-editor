# Brief for feature agents (overnight build, Dec 23–24)

You are one of several agents adding CapCut-level features to Quick Video Editor. The UI must be
OUR OWN design, not a copy of CapCut: same capabilities, our layout, look and preset names.
The user wants it "simple to use but with all the features": progressive disclosure, clear labels,
sensible defaults, no clutter.

Before you code, read docs/ARCHITECTURE.md and these files:
- web/src/lib/project.ts: the data model; every new clip field already exists.
- web/src/lib/anim.ts: time map, keyframes, splitClip.
- web/src/lib/compose.ts and web/src/lib/renderer.ts: how a frame is drawn.
- web/src/lib/editor.ts: store and undo.
- web/src/lib/actions.ts: edits.
- web/src/styles.css: design tokens. Use the CSS variables `--accent`, `--panel`, `--panel-2`, `--line`, `--muted`, etc.
- web/src/components/Controls.tsx: Slider (click the number to type), Section, Segmented, Switch, ColorField.

## Rules
- Setup: you are in your own git worktree. Run this first:
  `ln -s "/Users/viveksingh/Desktop/Quick Video Editor/node_modules" node_modules`
- Stay inside the files you own (listed in your task). If you must touch a shared file (project.ts, editor.ts,
  actions.ts, App.tsx, styles.css, Icons.tsx), keep the edit small and additive. Put new logic in NEW files.
  Put CSS in a new file next to your component, imported by it.
- Icons: `lucide-react` (installed).
- Undo: change the project with `setProject(fn, key)` / `updateClip(id, patch, key)`. Slider drags coalesce by key.
- Selectors passed to useEditor must return stable references (no new arrays/objects per call).
- Check your work:
  - `npx tsc --noEmit -p .` must pass.
  - Then look at it: `npx vite build`, then
    `PORT=<your port> QVE_DATA=<your scratch dir> QVE_SNAPSHOT=/abs/shot.png QVE_SNAPSHOT_JS="$(cat script.js)" QVE_SNAPSHOT_WAIT=1500 npx electron .`
  - The script can drive the app through `window.__qveDebug` = { editor, setProject, actions, engine, project, renderer, effects, transitions }.
    Return a JSON-able value from it to have it printed as `SNAPSHOT_JS ...`.
  - Read the PNG to look at the result.
  - Put test media in `<scratch>/media/` (generate with node_modules/ffmpeg-static/ffmpeg + lavfi testsrc2/sine).
  - Delete `<scratch>/.session.json` between runs, or the last session is restored.
  - NEVER use ports 5317/5318 (the user's running app).
- Don't use `rm -rf`. Don't touch git branches other than your worktree's. Commit your work in your worktree
  with clear messages and NO "Co-Authored-By" / Claude attribution lines.
- When finished, reply with:
  - what you built
  - which shared files you touched and why
  - anything left undone or broken
  - your branch name (`git branch --show-current`)

## Round 2 (Dec 23, afternoon): polish and the next feature set

The goal of this round is a polished first release. Everything you add must look finished and work in
both the preview and the export (the export renders the same frames through compose.ts/renderer.ts; audio
goes through server/audio.js). Since round 1, also read:
- server/audiofx.js + web/src/lib/audiofx.ts: the player plays a server-processed copy of a clip's sound so
  noise reduction / voice effects sound the same as the export. Extend this pattern for new audio filters.
- web/src/lib/timeline-actions.ts applyLinkage/followStart: linked clips stay on the same footage moment.
- Clip color adjustments are keyframeable (paths `adjust.*`).

Extra rules for round 2:
- Ports: use only the port range given in your task. Stop only processes you started, by PID (never pkill/killall).
- Scratch dir: only the one given in your task.
- Downloading open-source models/assets with permissive licenses (MIT/BSD/Apache/CC0) to `<data>/.cache/models`
  at runtime is allowed; never commit large binaries (> 2 MB) to git.
- Test every feature you ship in the real app with the snapshot aid, including an export when it affects
  the picture or sound, and look at the result. If something is not good enough, fix it before finishing.

## Round 3 (Dec 23, evening): MCP and 10 essential features

- FIRST STEP: your worktree may be created from an old commit. Run `git merge --ff-only overnight-capcut-features`
  and check `git log -1 --format=%h` is 864c1fe or later. Never `git reset --hard`.
- Never commit `node_modules` (the symlink you create is ignored now; check `git status` before committing).
- Shortcuts go through web/src/lib/keymap.ts (ACTIONS + registerActions). Snapshot runs load with ?snapshot=1 (no
  home screen / tour). `window.__qveDebug` also has library, layouts, templates, audioFx, audioActions, exportQueue.
- An MCP server (AI assistants driving the editor) is being built in parallel. Keep your feature's logic in plain
  exported functions (no logic only inside React handlers) so it can be exposed as MCP tools later.
- Before you finish: `git merge overnight-capcut-features` again (other agents may have landed), resolve conflicts,
  re-run tsc + build and re-test.
