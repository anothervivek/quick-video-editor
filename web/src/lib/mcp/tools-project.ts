// Project files and exports. Exports go through the export queue, so the user
// (and the assistant) can keep editing while they render.

import { editor, rootProject } from '../editor';
import { Project, aspectOf, projectDuration } from '../project';
import { decodeList } from '../inputs';
import { ensureReverse, pendingReverse } from '../reverse';
import { ensureStab, pendingStab, stabKey } from '../stabilize';
import { pendingSmooth } from '../ai/smooth';
import { ALPHA_FORMATS, OutputOptions, VideoFormat, exportRange, outputLayout } from '../exporter';
import { cancelExport, enqueueExport, enqueueStems, queue, QueueItem } from '../exportQueue';
import { capcutProjects, importCapcut } from '../capcut';
import { chaptersFrom, chaptersText } from '../chapters';
import { PRESETS, presetFps, presetSize } from '../../components/export/presets';
import { listProjects, newProject, openProject, saveProjectAs, files } from '../../components/topbar/projectFiles';
import { ToolCtx, bool, defineTools, fail, num, obj, reply, str, text } from './registry';
import { describeTimeline, r3, stamp } from './describe';

const P = () => editor.get().project;

/**
 * Reversed, steadied and smooth slow motion clips play a copy that is made in the
 * background; the export needs it finished (the export window waits the same way).
 */
async function copiesReady(p: Project, ctx: ToolCtx) {
  const clips = decodeList(p, editor.get().media, true).map((x) => x.clip);
  const waiting = () => { const s = editor.get(); return [...pendingReverse(clips, s.rev), ...pendingStab(clips, s.stab), ...pendingSmooth(clips)]; };
  for (const c of clips) { ensureReverse(c); ensureStab(c); }
  for (const t0 = performance.now(); waiting().length; await new Promise((r) => setTimeout(r, 300))) {
    const s = editor.get();
    const broken = waiting().map((c) => (c.reverse ? s.rev[c.media!] : s.stab[stabKey(c.media!, c.stabilize)])).find((x) => x?.state === 'error');
    if (broken) fail(`A clip could not be prepared: ${broken.error || 'its reversed or steadied copy failed'}`);
    if (ctx.signal.aborted || performance.now() - t0 > 45_000) fail(`Still preparing ${waiting().length} reversed, steadied or smoothed clip(s). Call export again in a moment.`);
    ctx.progress(0, 'Preparing clips');
  }
}

function exportState(it: QueueItem, ctx: ToolCtx) {
  const file = it.fileName ? `${ctx.dirs.exports.replace(/\/$/, '')}/${it.fileName}` : null;
  return {
    job_id: it.id, name: it.name, detail: it.detail, status: it.status, progress: Math.round(it.progress * 100) / 100, step: it.label,
    ...(file ? { file } : {}), ...(it.chaptersFile ? { chapters: `${ctx.dirs.exports.replace(/\/$/, '')}/${it.chaptersFile}` } : {}), ...(it.error ? { error: it.error } : {}),
  };
}

/** Wait for an export to finish (or the time to run out), forwarding progress. */
async function waitExport(id: string, seconds: number, ctx: ToolCtx) {
  const find = () => queue.get().items.find((x) => x.id === id);
  const t0 = performance.now();
  while (seconds > 0 && performance.now() - t0 < seconds * 1000 && !ctx.signal.aborted) {
    const it = find();
    if (!it || (it.status !== 'queued' && it.status !== 'running')) break;
    ctx.progress(it.progress, it.label);
    await new Promise((r) => setTimeout(r, 400));
  }
  const it = find();
  if (!it) fail(`No export ${id}`);
  const st = exportState(it!, ctx);
  if (it!.status === 'done') return reply(`Export done: ${st.file}`, st);
  if (it!.status === 'error') return { isError: true, content: [{ type: 'text' as const, text: `Export failed: ${it!.error ?? 'unknown error'}` }] };
  if (it!.status === 'canceled') return reply('Export canceled', st);
  return reply(`Export ${it!.status} (${Math.round(it!.progress * 100)}% · ${it!.label}). Call get_export_status with job_id "${id}" to wait.`, st);
}

defineTools([
  {
    name: 'list_projects', title: 'List saved projects', readOnly: true, input: obj({}),
    description: 'Saved project files: name, duration, size, clip count, last modified.',
    run: async () => {
      const list = await listProjects();
      return reply(`${list.length} saved project(s); the open one is ${files.get().savedName ? `"${files.get().savedName}"` : 'not saved yet'}`, list);
    },
  },
  {
    name: 'save_project', title: 'Save the project', readOnly: true,
    input: obj({ name: str('Project name (default: the current name, or "Untitled")') }),
    description: 'Save the open edit as a project file (overwrites a project with the same name).',
    run: async (a) => {
      const name = String(a.name ?? P().name ?? files.get().savedName ?? 'Untitled').trim();
      if (!name) fail('Give a name');
      await saveProjectAs(name);
      return text(`Saved "${files.get().savedName ?? name}"`);
    },
  },
  {
    name: 'open_project', title: 'Open a project', label: (a) => `Opening ${a.name}`,
    input: obj({ name: str('Saved project name (list_projects)') }, ['name']),
    description: 'Open a saved project in the editor (replaces the open edit; the switch is undoable). Save first if the open edit matters.',
    run: async (a) => {
      const list = await listProjects();
      const hit = list.find((p) => p.name === a.name) ?? list.find((p) => p.name.toLowerCase() === String(a.name).toLowerCase());
      if (!hit) fail(`No project "${a.name}". Saved: ${list.map((p) => p.name).join(', ') || 'none'}`);
      await openProject(hit!.name);
      return text(`Opened "${hit!.name}".\n${describeTimeline()}`);
    },
  },
  {
    name: 'import_capcut_project', title: 'Import a CapCut project', label: () => 'Importing from CapCut',
    input: obj({ name: str('Project name as CapCut shows it. Leave out to list the CapCut projects on this computer'), folder: str('Or the absolute path of a CapCut project folder kept somewhere else') }),
    description: 'Bring a CapCut (or JianyingPro) project in as a new saved project: its files, cuts, layers, text, speed, sound, masks and keyframes. CapCut\'s own effects, stickers and filters can\'t come along; the answer says what was left out. The open edit isn\'t touched: open_project opens the result.',
    run: async (a, ctx) => {
      let folder = a.folder as string | undefined;
      if (!folder) {
        const all = await capcutProjects();
        if (!a.name) return reply(`${all.length} CapCut project(s) on this computer`, all.map((p) => ({ name: p.name, app: p.app, duration: r3(p.duration), modified: new Date(p.modified).toISOString(), ...(p.locked ? { locked: 'saved in CapCut\'s locked format: can\'t be read' } : {}) })));
        folder = all.find((p) => p.name.toLowerCase() === String(a.name).toLowerCase())?.folder;
        if (!folder) fail(`No CapCut project "${a.name}". Found: ${all.map((p) => p.name).join(', ') || 'none'}`);
      }
      const r = await importCapcut(folder!, (p, label) => ctx.progress(p, label), () => ctx.signal.aborted);
      if (!r) fail('Canceled');
      return reply(`Saved as "${r!.project}" (open_project opens it)`, { clips: r!.clips, files_not_found: r!.missing, not_brought_over: r!.left, worth_checking: r!.check });
    },
  },
  {
    name: 'new_project', title: 'New project', label: () => 'New project', destructive: true,
    input: obj({ aspect: str('Canvas shape (default: the user\'s default)', ['16:9', '9:16', '1:1', '4:5', '4:3', '21:9']) }),
    description: 'Start an empty edit (the old one can be brought back with undo; its Media panel starts empty; files stay on disk).',
    run: (a) => { newProject(a.aspect); const c = P().canvas; return text(`New empty project, canvas ${c.w}×${c.h}`); },
  },
  {
    name: 'export', title: 'Export the video', label: (a) => `Exporting${a.preset ? ' for ' + a.preset : ''}`,
    input: obj({
      preset: str('Export preset id from list_export_presets (tiktok, reels, shorts, yt1080, yt4k, ig45, ig11, x). Leave out for a custom export.'),
      name: str('File name without extension (default: the project name)'),
      format: str('Custom: h264 (MP4, default), hevc, av1 (MP4, about half the size of h264, slower), prores (MOV), gif; with transparency when the canvas background is transparent: prores4444 (MOV), webm (VP9), png (a folder of numbered PNG frames + audio.wav); or mp3 / wav for sound only', ['h264', 'hevc', 'av1', 'prores', 'prores4444', 'webm', 'png', 'gif', 'mp3', 'wav']),
      stems: bool('With format mp3 or wav: one audio file per track that has sound (dialogue, music, effects...) instead of one mix'),
      resolution: num('Custom: short side in px (default: the canvas size)', { min: 144, max: 4320 }),
      fps: num('Custom: frame rate (default: the project\'s)', { min: 1, max: 120 }),
      quality: str('Custom: bitrate', ['low', 'recommended', 'high']),
      from: num('Export only from this time (s)', { min: 0 }),
      to: num('Export only up to this time (s)', { min: 0 }),
      include_audio: bool('Include sound (default true)'),
      chapters: bool('Write YouTube chapters from the markers with notes (default true when there are any)'),
      wait_seconds: num('Seconds to wait for it to finish before returning (default 0: return the job id at once)', { min: 0, max: 900 }),
    }),
    description: 'Render the edit to a video file in the export folder, through the export queue (the editor stays usable). Returns a job_id; get_export_status reports progress and the file path when done. A preset made for another shape letterboxes the edit: set_canvas (or auto_reframe) to that aspect first for a full-frame result.',
    run: async (a, ctx) => {
      const p = rootProject(P()); // the whole edit, also while a compound clip is open
      if (!p.clips.length || projectDuration(p) <= 0) fail('The timeline is empty');
      const range = a.from !== undefined || a.to !== undefined ? { from: a.from ?? 0, to: a.to ?? projectDuration(p) } : undefined;
      const span = exportRange(p, range);
      if (span.dur < 0.05) fail('The export range is empty');
      await copiesReady(p, ctx);
      const name = String(a.name ?? p.name ?? 'Quick Video Editor export');
      let opts: OutputOptions;
      let detail: string;
      if (a.stems) {
        if (a.format !== 'mp3' && a.format !== 'wav') fail('stems needs format mp3 or wav');
        const names = await enqueueStems({ name, format: a.format, range });
        if (!names.length) fail('No track has sound');
        const ids = queue.get().items.slice(-names.length).map((x) => x.id);
        return reply(`Queued ${names.length} stem${names.length > 1 ? 's' : ''}: ${names.join(', ')}. Poll get_export_status with each job_id.`, { job_ids: ids, tracks: names });
      }
      if (a.format === 'mp3' || a.format === 'wav') {
        opts = { name, format: a.format, resolution: 'source', quality: 'high', mute: false, range };
        detail = `Audio · ${a.format.toUpperCase()}`;
      } else if (a.preset) {
        const pr = PRESETS.find((x) => x.id === a.preset && x.id !== 'custom');
        if (!pr) fail(`No export preset "${a.preset}" (list_export_presets)`);
        opts = { name, format: pr!.format, resolution: 'source', quality: pr!.bitrate === 'low' ? 'standard' : 'high', bitrate: pr!.bitrate, fps: presetFps(pr!, p.canvas.fps), mute: a.include_audio === false, size: presetSize(pr!, p.canvas), range };
        const L = outputLayout(p.canvas, opts);
        detail = `${pr!.label} · ${L.W}×${L.H}${L.letterbox ? ' letterboxed' : ''}`;
      } else {
        const format = (a.format ?? 'h264') as VideoFormat;
        const bitrate = a.quality ?? 'recommended';
        opts = { name, format, resolution: a.resolution ?? 'source', quality: bitrate === 'low' ? 'standard' : 'high', bitrate, fps: a.fps, mute: a.include_audio === false, range };
        const L = outputLayout(p.canvas, opts);
        detail = `Custom · ${L.W}×${L.H}`;
      }
      if (range) detail += ` · ${stamp(span.from)}–${stamp(span.to)}`;
      const chapters = chaptersFrom(p.markers, span.from, span.to);
      const withChapters = a.chapters !== false && opts.format !== 'gif' && !(opts.format === 'mp3' || opts.format === 'wav') && p.markers.some((m) => m.note && m.t >= span.from && m.t < span.to);
      const id = enqueueExport(opts, detail, { chapters: withChapters ? chaptersText(chapters, span.dur) : undefined });
      const L = opts.format === 'mp3' || opts.format === 'wav' ? null : outputLayout(p.canvas, opts);
      const alphaNote = ALPHA_FORMATS.has(opts.format) && p.canvas.bgMode !== 'transparent' ? ' The canvas background is not transparent, so the frames are opaque (set_canvas background_mode "transparent" for an alpha channel).' : '';
      const note = L?.letterbox ? ` Note: the canvas is ${aspectOf(p.canvas) ?? `${p.canvas.w}×${p.canvas.h}`}, so the video is letterboxed inside ${L.W}×${L.H}.` : '';
      if (a.wait_seconds) return waitExport(id, a.wait_seconds, ctx);
      return reply(`Export queued (${detail}, ${r3(span.dur)} s).${note}${alphaNote} Poll get_export_status with job_id "${id}".`, { job_id: id, detail });
    },
  },
  {
    name: 'get_export_status', title: 'Export status', readOnly: true,
    input: obj({ job_id: str('Export job id (default: the latest export)'), wait_seconds: num('Wait up to this long for it to finish (default 30)', { min: 0, max: 900 }) }),
    description: 'Progress of an export, and the output file path when it is done. Waits up to wait_seconds.',
    run: (a, ctx) => {
      const items = queue.get().items;
      const it = a.job_id ? items.find((x) => x.id === a.job_id) : items[items.length - 1];
      if (!it) fail(a.job_id ? `No export ${a.job_id}` : 'No exports yet');
      return waitExport(it!.id, a.wait_seconds ?? 30, ctx);
    },
  },
  {
    name: 'cancel_export', title: 'Cancel an export', readOnly: true,
    input: obj({ job_id: str('Export job id') }, ['job_id']),
    description: 'Stop a queued or running export.',
    run: (a) => {
      const it = queue.get().items.find((x) => x.id === a.job_id);
      if (!it) fail(`No export ${a.job_id}`);
      if (it!.status !== 'queued' && it!.status !== 'running') return text(`Export ${a.job_id} already ended (${it!.status})`);
      cancelExport(a.job_id);
      return text(`Canceling export ${a.job_id}`);
    },
  },
]);
