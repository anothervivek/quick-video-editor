import { AudioWaveform, SlidersVertical } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { toggleMixer, toggleTall, useAudioView } from '../../lib/audio/actions';
import { soloActive } from '../../lib/audio/mix';
import { Tool } from '../timeline/Toolbar';
import { MiniMeter } from './Meter';
import './audio.css';

/** Timeline toolbar group: mixer, taller waveforms and the master level. */
export function AudioToolbar() {
  const mixer = useAudioView((s) => s.mixer);
  const tall = useAudioView((s) => s.tall);
  const soloing = useEditor((s) => soloActive(s.project));
  return (
    <div className="tlx-group ax-tb">
      <Tool icon={<SlidersVertical size={15} />} label="Mixer: track levels, pan, solo and meters" on={mixer} onClick={toggleMixer} />
      <Tool icon={<AudioWaveform size={15} />} label={tall ? 'Smaller waveforms' : 'Bigger waveforms (taller tracks)'} on={tall} onClick={toggleTall} />
      <span className={'ax-tb-meter' + (soloing ? ' solo' : '')} title={soloing ? 'Master level · solo is on' : 'Master level'}>
        <MiniMeter width={56} />
        {soloing && <b>S</b>}
      </span>
    </div>
  );
}
