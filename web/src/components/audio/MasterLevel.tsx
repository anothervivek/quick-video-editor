import { useEditor } from '../../lib/editor';
import { soloActive } from '../../lib/audio/mix';
import { MiniMeter } from './Meter';
import './audio.css';

/** The master level in the timeline toolbar. */
export function MasterLevel() {
  const soloing = useEditor((s) => soloActive(s.project));
  return (
    <span className={'ax-tb-meter' + (soloing ? ' solo' : '')} title={soloing ? 'Master level · solo is on' : 'Master level'}>
      <MiniMeter width={56} />
      {soloing && <b>S</b>}
    </span>
  );
}
