// See tools: the composed frame at a time (same renderer as the export) and a
// contact sheet of several moments, returned as MCP image content.

import { editor } from '../editor';
import { projectDuration } from '../project';
import { renderFrame } from '../../components/viewer/snapshot';
import { arr, defineTools, fail, int, num, obj, str, ToolResult } from './registry';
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
]);
