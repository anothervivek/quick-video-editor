import { rendered, useRuns } from '../../lib/prerender';
import { useStore } from '../../lib/store';

/** The green line under the ruler: parts that play from a finished file (Render preview). */
export function RenderedLine({ pps }: { pps: number }) {
  const runs = useRuns();
  return <>{runs.map((r) => <i key={r.x.clip.id} className="tl-rendered" title="Rendered: plays from a finished file" style={{ left: r.from * pps, width: (r.to - r.from) * pps }} />)}</>;
}
export const useRendering = () => useStore(rendered, (s) => s.progress) !== null;
