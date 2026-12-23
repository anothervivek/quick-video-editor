// Self-checks for the editing features that need the real renderer (run from
// __qveDebug.editing or an MCP tool). They build their own tiny project and
// draw it offscreen, so they need no media and don't touch the open project.
import type { MediaItem } from './api';
import { composeFrame, type SourceProvider } from './compose';
import { DEFAULT_TEXT, newClip, normalizeProject, type Project } from './project';
import { Renderer } from './renderer';

export interface CheckResult { ok: boolean; detail: string }

/**
 * A compound clip made of overlays (a text clip) above a picture must stay
 * see-through where it draws nothing: the picture underneath has to show.
 * (Regression: the nested pass used to come out opaque black.)
 */
export function checkCompoundTransparency(): CheckResult {
  const W = 192, H = 108;
  const tracks = [
    { id: 'tTop', type: 'media' as const, name: 'Overlay', hidden: false, muted: false },
    { id: 'tMain', type: 'media' as const, name: 'Video', hidden: false, muted: false },
  ];
  const under = newClip('image', 'tMain', 0, 2, { id: 'under', media: 'check-red', fit: 'cover' });
  const title = newClip('text', 'tIn', 0, 2, { id: 'title', text: { ...DEFAULT_TEXT, content: 'Lower third' }, y: 0.8, graded: false });
  const comp = newClip('compound', 'tTop', 0, 2, { id: 'comp', nest: 'qCheck', graded: false });
  const project: Project = normalizeProject({
    canvas: { w: 1920, h: 1080, fps: 30, background: '#000000', bgMode: 'color' } as Project['canvas'],
    tracks,
    clips: [under, comp],
    compounds: { qCheck: { id: 'qCheck', name: 'Check', tracks: [{ id: 'tIn', type: 'media', name: 'Text', hidden: false, muted: false }], clips: [title] } },
  });
  const media = [{ name: 'check-red', kind: 'image', duration: 0, width: 1920, height: 1080, fps: 0, codec: '', hasAudio: false, hdr: false, needsProxy: false, size: 0 } as MediaItem];

  const cv = document.createElement('canvas');
  const r = new Renderer(cv);
  try {
    r.setOutput(1920, 1080, W, H, '#000000');
    const red = document.createElement('canvas');
    red.width = 16; red.height = 9;
    const g = red.getContext('2d')!;
    g.fillStyle = '#ff0000'; g.fillRect(0, 0, 16, 9);
    r.upload('img:check-red', red, 16, 9);
    const src: SourceProvider = { video: () => null, image: () => 'img:check-red' };
    const st = { project, media, getLut: () => null };
    r.draw(composeFrame(1, st, r, src), false);
    const px = r.readPixels();
    const at = (x: number, y: number) => [...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)];
    const corner = at(8, 8);
    const middle = at(W >> 1, 20);
    const redOk = (c: number[]) => c[0] > 200 && c[1] < 60 && c[2] < 60;
    let drawn = 0;
    for (let i = 0; i < px.length; i += 4) if (!(px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60)) drawn++;
    const ok = redOk(corner) && redOk(middle) && drawn > 0;
    return { ok, detail: `under the compound: corner rgb(${corner}) top rgb(${middle}); overlay pixels: ${drawn}` };
  } finally {
    r.dispose();
  }
}

/** Every editing self-check. */
export function runEditingChecks(): Record<string, CheckResult> {
  return { compoundTransparency: checkCompoundTransparency() };
}
