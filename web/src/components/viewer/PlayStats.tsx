// Over the player: a small sign while the preview is drawn smaller to keep up, and the numbers of View → Show what slows it down.

import { useEffect } from 'react';
import { useEditor, editor } from '../../lib/editor';
import { playStats, report, usePlayStats } from '../../lib/playstats';

export function LoweredSign() {
  const k = usePlayStats((s) => s.lowered);
  if (k === 1) return null;
  return <div className="lowered-sign" title="This part is heavy: the preview is drawn smaller while it plays. Sharp again when you pause; the export is always full quality.">{k === 0.5 ? 'Half' : 'Quarter'}</div>;
}

export function PlayStats() {
  const on = usePlayStats((s) => s.on), live = usePlayStats((s) => s.live);
  const playing = useEditor((s) => s.playing);
  useEffect(() => {
    if (!on || !playing) return;
    const show = () => { const now = performance.now(), fps = editor.get().project.canvas.fps || 30; const r = report(fps, now - 2000); if (r) playStats.set({ live: r }); };
    const timer = setInterval(show, 500);
    return () => clearInterval(timer);
  }, [on, playing]);
  if (!on) return null;
  const wait = live ? Math.round(live.videos.waiting * 100) : 0;
  return (
    <div className="play-stats">
      {!live ? <p>Play to see what slows the preview down.</p> : (
        <>
          <div><b>{Math.round((live.frames - live.lost) / Math.max(0.1, live.to - live.from))}</b> fps · {live.lost} lost · {live.size}</div>
          <div>{live.videos.most} video{live.videos.most === 1 ? '' : 's'} playing{wait > 0 ? ` · waiting ${wait}%` : ''}</div>
          {live.heavy.map((h, i) => <div key={i} className="play-cost"><span>{h.name}</span><i>{h.ms.toFixed(1)} ms</i></div>)}
        </>
      )}
    </div>
  );
}
