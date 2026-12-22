import { useState } from 'react';
import { ImageIcon, MonitorPlay } from 'lucide-react';
import { previewOnFrame } from '../../lib/library-preview';
import { activeVideo } from '../../lib/engine';
import { toast } from '../../lib/editor';

let frameOn = false;

/** Switch the preview picture between our sample image and the current frame of the edit. */
export function SampleToggle() {
  const [on, setOn] = useState(frameOn);
  const flip = () => {
    const next = !on;
    if (next && !activeVideo()) return toast('Add a video to preview effects on your own footage');
    frameOn = next;
    setOn(next);
    previewOnFrame(next);
  };
  return (
    <button className={'icon-btn' + (on ? ' on' : '')} onClick={flip} title={on ? 'Previewing on the current frame. Click for the sample picture' : 'Preview on the current frame of your edit'}>
      {on ? <MonitorPlay size={16} strokeWidth={1.7} /> : <ImageIcon size={16} strokeWidth={1.7} />}
    </button>
  );
}
