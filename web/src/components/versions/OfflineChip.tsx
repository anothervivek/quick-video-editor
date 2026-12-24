import { useMemo } from 'react';
import { Link2 } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { openRelink } from '../../lib/versions';

/** A top-bar chip while clips are offline. */
export function OfflineChip() {
  const offline = useEditor((s) => s.project.offline);
  const n = useMemo(() => new Set((offline ?? []).map((c) => c.media)).size, [offline]);
  if (!offline?.length) return null;
  return (
    <button className="offline-chip" onClick={openRelink} title="Some media files are missing. Find them to bring the clips back." data-testid="offline-chip">
      <Link2 size={13} /> {n} missing file{n > 1 ? 's' : ''} · Relink
    </button>
  );
}
