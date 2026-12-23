import { useEditor } from '../../lib/editor';
import { useView } from './viewState';
import { SAFE_ZONES } from '../../lib/review/safezones';

/**
 * Composition guides drawn over the picture (never exported):
 *  - rule-of-thirds grid
 *  - safe zones: on a vertical canvas, the areas social apps cover with their
 *    own UI (top bar, caption + buttons at the bottom, action buttons on the
 *    right); on other canvases, title/action-safe frames plus a centered 9:16 crop.
 */
export function GuideOverlay() {
  const grid = useView((s) => s.grid);
  const safe = useView((s) => s.safe);
  const platform = useView((s) => s.safePlatform);
  const w = useEditor((s) => s.project.canvas.w);
  const h = useEditor((s) => s.project.canvas.h);
  if (!grid && !safe) return null;
  const vertical = h > w * 1.2;
  const vw = Math.min(1, ((h * 9) / 16) / w); // 9:16 crop width, fraction of the canvas
  return (
    <div className="guide-overlay">
      {grid && (
        <>
          <i className="thirds v" style={{ left: '33.333%' }} />
          <i className="thirds v" style={{ left: '66.666%' }} />
          <i className="thirds h" style={{ top: '33.333%' }} />
          <i className="thirds h" style={{ top: '66.666%' }} />
        </>
      )}
      {safe && vertical && (() => {
        const z = SAFE_ZONES[platform];
        const pc = (v: number) => `${v * 100}%`;
        return (
          <>
            <div className="safe-ui top" style={{ height: pc(z.top) }}><span>{z.label} header</span></div>
            <div className="safe-ui bottom" style={{ height: pc(z.bottom) }}><span>Caption, name and music</span></div>
            <div className="safe-ui right" style={{ top: pc(z.buttons[0]), height: pc(z.buttons[1] - z.buttons[0]), width: pc(z.right) }}><span>Buttons</span></div>
            <div className="safe-frame" style={{ left: pc(z.left), right: pc(z.right), top: pc(z.top), bottom: pc(z.bottom) }} />
          </>
        );
      })()}
      {safe && !vertical && (
        <>
          <div className="safe-frame dim" style={{ inset: '3.5%' }} title="Action safe" />
          <div className="safe-frame" style={{ inset: '5%' }}><span className="safe-tag">Title safe</span></div>
          {vw < 0.98 && (
            <div className="safe-frame vertical" style={{ left: `${(1 - vw) * 50}%`, width: `${vw * 100}%`, top: 0, bottom: 0 }}>
              <span className="safe-tag">9:16</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
