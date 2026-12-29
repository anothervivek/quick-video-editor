import { useState } from 'react';
import { Loader2, Pause, Waves } from 'lucide-react';
import { editor, toast, useEditor } from '../../lib/editor';
import { useBusyTask } from '../../lib/busy';
import { Clip, clipEnd } from '../../lib/project';
import { muffle, pauseSong } from '../../lib/audio/moves';
import { Section, Slider, Switch } from '../Controls';
import { fmtHz } from './EqCurve';

const loCut = Math.log(80), hiCut = Math.log(4000);

/** What songs do in an edit: go muffled for a moment, or stop and come back on the beat. Both start at the playhead. */
export function SongMoves({ clip }: { clip: Clip }) {
  const bpm = useEditor((s) => s.project.canvas.beat?.bpm);
  const over = useEditor((s) => s.time >= clip.start - 1e-6 && s.time < clipEnd(clip) - 0.02);
  const [cutoff, setCutoff] = useState(400);
  const [secs, setSecs] = useState(2);
  const [fade, setFade] = useState(0.12);
  const [beats, setBeats] = useState(8);
  const [inTime, setInTime] = useState(true);
  const [busy, setBusy] = useState(false);
  useBusyTask(busy && 'Finding the beat');
  const stop = async () => {
    setBusy(true);
    try {
      const r = await pauseSong(clip.id, editor.get().time, inTime ? { beats } : { seconds: secs }, inTime);
      toast(`Stopped for ${r.gap.toFixed(2)} s${r.beats ? ` (${r.beats} beats)` : ''}; it goes on where it stopped`);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Section id="audio-moves" title="Song moves" defaultOpen={false}>
      <Slider label="Length" value={secs} min={0.1} max={16} step={0.1} defaultValue={2} onChange={setSecs} format={(v) => `${v.toFixed(1)} s`} />
      <Slider label="Muffled to" value={((Math.log(cutoff) - loCut) / (hiCut - loCut)) * 100} min={0} max={100} defaultValue={((Math.log(400) - loCut) / (hiCut - loCut)) * 100}
        onChange={(x) => setCutoff(Math.round(Math.exp(loCut + (x / 100) * (hiCut - loCut))))} format={() => fmtHz(cutoff)} />
      <Slider label="Fade" value={fade} min={0.01} max={2} step={0.01} defaultValue={0.12} onChange={setFade} format={(v) => `${v.toFixed(2)} s`} />
      <button className="btn sm" disabled={!over} onClick={() => { const t = editor.get().time; muffle(clip.id, t, t + secs, cutoff, fade); toast('Muffled from the playhead; the Filter in the rack has the keyframes'); }}>
        <Waves size={13} /> Muffle from the playhead
      </button>
      <label className="switch-row">
        <span>Come back on the beat<span className="dim small sub">{bpm ? `The project's tempo, ${+bpm.toFixed(2)} BPM` : 'Finds the beat of this song'}</span></span>
        <Switch checked={inTime} onChange={setInTime} label="Come back on the beat" />
      </label>
      {inTime && <Slider label="Beats" value={beats} min={1} max={32} defaultValue={8} onChange={setBeats} />}
      <button className="btn sm" disabled={!over || busy} onClick={stop}>
        {busy ? <Loader2 size={13} className="spin" /> : <Pause size={13} />} Stop the song at the playhead
      </button>
      {!over && <p className="hint inline">Put the playhead on this clip first.</p>}
    </Section>
  );
}
