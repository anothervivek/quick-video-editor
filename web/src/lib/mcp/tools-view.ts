// See tools: the composed frame at a time (same renderer as the export) and a
// contact sheet of several moments, returned as MCP image content.

import { editor } from '../editor';
import * as engine from '../engine';
import { seek } from '../actions';
import { heaviest, recordWhile, weighAnew, weighNext } from '../playstats';
import { projectDuration } from '../project';
import { renderPreview } from '../prerender';
import { renderFrame } from '../../components/viewer/snapshot';
import { arr, defineTools, fail, int, num, obj, reply, str, ToolResult } from './registry';
import { stamp } from './describe';

export async function b64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

const clampT = (t: number) => Math.max(0, Math.min(t, Math.max(0, projectDuration(editor.get().project) - 1 / (editor.get().project.canvas.fps || 30))));

defineTools([
  {
    name: 'render_frame', title: 'Render a frame', readOnly: true,
    input: obj({
      time: num('Timeline time in seconds (default: the playhead)', { min: 0 }),
      size: int('Longest side of the image in px (default 768, max 1920)', { min: 64, max: 1920 }),
      format: str('jpeg (smaller, default) or png', ['jpeg', 'png']),
    }),
    description: 'Look at the edit: the frame at a time, composed exactly as the export will look (all layers, text, effects, transitions, color). Use it to check framing, caption placement and effects after editing.',
    run: async (a) => {
      const p = editor.get().project;
      if (!p.clips.length) fail('The timeline is empty, there is nothing to render yet');
      const t = clampT(a.time ?? editor.get().time);
      const type = a.format === 'png' ? 'image/png' : 'image/jpeg';
      const blob = await renderFrame({ t, maxSide: a.size ?? 768, type, quality: 0.85 });
      return { content: [
        { type: 'image', data: await b64(blob), mimeType: type },
        { type: 'text', text: `Frame at ${stamp(t)} (${t.toFixed(2)} s) of ${stamp(projectDuration(p))}, canvas ${p.canvas.w}×${p.canvas.h}` },
      ] } as ToolResult;
    },
  },
  {
    name: 'render_contact_sheet', title: 'Render a contact sheet', readOnly: true,
    input: obj({
      times: arr({ type: 'number', minimum: 0 }, 'Timeline times in seconds (max 16). Default: evenly spaced over the edit.', { max: 16 }),
      count: int('Number of evenly spaced frames when times is not given (default 8)', { min: 2, max: 16 }),
      size: int('Longest side of each frame in px (default 320)', { min: 120, max: 640 }),
    }),
    description: 'Several frames of the edit in one image, each labeled with its time: a quick overview of the whole video, or of the moments you changed.',
    run: async (a) => {
      const p = editor.get().project;
      const dur = projectDuration(p);
      if (!p.clips.length || dur <= 0) fail('The timeline is empty, there is nothing to render yet');
      const n = a.count ?? 8;
      const times: number[] = (a.times?.length ? a.times : Array.from({ length: n }, (_, i) => (dur * (i + 0.5)) / n)).map(clampT);
      const size = a.size ?? 320;
      const k = Math.min(1, size / Math.max(p.canvas.w, p.canvas.h));
      const fw = Math.round(p.canvas.w * k), fh = Math.round(p.canvas.h * k);
      const cols = Math.min(times.length, fw >= fh ? 4 : 6);
      const rows = Math.ceil(times.length / cols);
      const label = 22, gap = 6;
      const sheet = document.createElement('canvas');
      sheet.width = cols * fw + (cols + 1) * gap;
      sheet.height = rows * (fh + label) + (rows + 1) * gap;
      const ctx = sheet.getContext('2d')!;
      ctx.fillStyle = '#111114';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      for (let i = 0; i < times.length; i++) {
        const blob = await renderFrame({ t: times[i], maxSide: size, type: 'image/jpeg', quality: 0.9 });
        const bmp = await createImageBitmap(blob);
        const x = gap + (i % cols) * (fw + gap), y = gap + Math.floor(i / cols) * (fh + label + gap);
        ctx.drawImage(bmp, x, y, fw, fh);
        ctx.fillStyle = '#e8e8ee';
        ctx.font = '600 13px -apple-system, sans-serif';
        ctx.fillText(`${i + 1} · ${stamp(times[i])}`, x + 2, y + fh + 16);
      }
      const out = await new Promise<Blob>((res, rej) => sheet.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the sheet'))), 'image/jpeg', 0.85));
      return { content: [
        { type: 'image', data: await b64(out), mimeType: 'image/jpeg' },
        { type: 'text', text: `${times.length} frames at ${times.map((t) => t.toFixed(2)).join(', ')} s` },
      ] } as ToolResult;
    },
  },
  {
    name: 'render_preview', title: 'Render the preview', readOnly: true,
    input: obj({ from: num('Start (s, default 0)', { min: 0 }), to: num('End (s, default the end)', { min: 0 }) }),
    description: 'Finish a heavy part of the timeline into a file, so it plays smoothly in the viewer at full quality (a green line shows what is ready). Edits only undo the pieces they touch. Exports are not affected.',
    run: async (a) => {
      const dur = projectDuration(editor.get().project);
      if (dur <= 0) fail('The timeline is empty');
      const from = Math.min(a.from ?? 0, dur), to = Math.min(a.to ?? dur, dur);
      if (to <= from) fail('`to` must be after `from`');
      const r = await renderPreview({ from, to });
      return reply(r.made ? `Rendered ${from.toFixed(1)} to ${to.toFixed(1)} s for the preview` : 'That part is ready already', { from, to, pieces: r.made });
    },
  },
  {
    name: 'measure_playback', title: 'Measure playback', readOnly: true,
    input: obj({
      from: num('Start (s, default the playhead)', { min: 0 }),
      to: num('End (s, default 10 s after the start; at most 60 s at a time)', { min: 0 }),
    }),
    description: 'Play a part of the edit in the viewer once and measure how smooth it is: frames lost, the slowest second, freezes, how many videos play at once, and the clips and effects that cost the graphics card the most. The user sees and hears it play.',
    run: async (a) => {
      const p = editor.get().project, fps = p.canvas.fps || 30, dur = projectDuration(p);
      if (!p.clips.length || dur <= 0) fail('The timeline is empty, there is nothing to play yet');
      const from = Math.min(a.from ?? editor.get().time, Math.max(0, dur - 0.5)), to = Math.min(dur - 0.05, a.to ?? from + 10, from + 60);
      if (to - from < 0.3) fail('`to` must be at least 0.3 s after `from`');
      const back = editor.get().time;
      engine.pause();
      seek(from);
      await new Promise((r) => setTimeout(r, 800)); // the first pictures
      let seen = performance.now(), at = -1;
      const got = await recordWhile(async () => {
        engine.play();
        while (engine.isPlaying() && editor.get().time < to) {
          await new Promise((r) => setTimeout(r, 30));
          const t = editor.get().time;
          if (t !== at) { at = t; seen = performance.now(); } else if (performance.now() - seen > 6000) { engine.pause(); fail('The preview stands still: is the editor window hidden or minimized?'); }
        }
      }, fps).finally(() => engine.pause());
      if (!got) return fail('Nothing was drawn: is the editor window hidden or minimized?');
      // What costs the most, where it was slowest and at a few other moments: single frames, standing still.
      weighAnew();
      const span = got.to - got.from;
      for (const t of [...new Set([...(got.lost ? [got.slowest.at, got.slowest.at + 0.5] : []), ...got.freezes.slice(0, 2).map((f) => f.at), got.from + span * 0.2, got.from + span * 0.5, got.from + span * 0.8])]) {
        seek(clampT(t));
        await new Promise((r) => setTimeout(r, 400));
        weighNext(2);
        for (let i = 0; i < 2; i++) { engine.invalidate(); await new Promise((r) => setTimeout(r, 60)); }
      }
      got.heavy = heaviest();
      seek(back);
      const say = [
        `${got.lost} of ${got.frames} frames lost from ${got.from.toFixed(1)} to ${got.to.toFixed(1)} s, drawn at ${got.size}`,
        `Slowest second: ${got.slowest.fps} of ${fps} fps${got.lost ? ` around ${got.slowest.at.toFixed(1)} s` : ''}`,
        got.freezes.length ? `Freezes: ${got.freezes.slice(0, 20).map((f) => `${f.ms} ms at ${f.at.toFixed(1)} s`).join(', ')}` : 'No freezes',
        `Up to ${got.videos.most} videos at once; one was still loading ${Math.round(got.videos.waiting * 100)}% of the time`,
        got.heavy.length ? `Most graphics time per frame: ${got.heavy.map((h) => `${h.name} ${h.ms} ms`).join(', ')}` : 'This computer gives no graphics times',
      ];
      return { content: [{ type: 'text', text: say.join('\n') }] };
    },
  },
]);
