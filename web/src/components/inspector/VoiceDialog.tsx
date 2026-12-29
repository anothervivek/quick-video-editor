// A new voice from a short recording: read a few lines into the microphone, or
// take the speech of a file in this project.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, Square } from 'lucide-react';
import { editor, useProjectMedia, toast } from '../../lib/editor';
import { createVoice } from '../../lib/tts';
import { thisComputer } from '../../lib/platform';
import { CloseButton, Dialog } from '../Dialog';
import './VoiceDialog.css';

const READ = 'I am reading this in my normal voice, the way I would talk to a friend. Some days the train is late, and that is fine. Did you hear the rain last night? It started small, then it shook the windows, and by morning the whole street smelled like summer.';
const MAX = 20; // s

export function VoiceDialog({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const media = useProjectMedia().filter((m) => m.kind === 'audio' || m.hasAudio);
  const [from, setFrom] = useState(''); // '' = the microphone
  const [name, setName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [secs, setSecs] = useState<number | null>(null); // recording since
  const [take, setTake] = useState<{ blob: Blob; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; timer: number } | null>(null);

  const release = () => { const x = rec.current; rec.current = null; if (!x) return; clearInterval(x.timer); if (x.r.state !== 'inactive') x.r.stop(); x.stream.getTracks().forEach((t) => t.stop()); setSecs(null); };
  useEffect(() => release, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (take) URL.revokeObjectURL(take.url); }, [take]);

  const record = async () => {
    if (rec.current) return release();
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { toast(`Microphone unavailable: ${(e as Error).message}`); return; }
    const r = new MediaRecorder(stream), chunks: Blob[] = [], t0 = performance.now();
    r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    r.onstop = () => { const blob = new Blob(chunks, { type: r.mimeType }); setTake({ blob, url: URL.createObjectURL(blob) }); };
    r.start();
    setTake(null); setSecs(0);
    rec.current = { r, stream, timer: window.setInterval(() => { const s = (performance.now() - t0) / 1000; setSecs(s); if (s >= MAX) release(); }, 200) };
  };

  const can = !!name.trim() && agreed && (from ? true : !!take) && !busy && secs === null;
  const save = async () => {
    setBusy(true);
    try {
      const clip = from ? editor.get().project.clips.find((c) => c.media === from && !c.reverse) : undefined;
      const v = await createVoice(name, from ? { media: from, in: clip?.in ?? 0, out: clip?.out ?? 0 } : take!.blob);
      toast(`Voice “${v.name}” is ready`);
      onMade(v.id);
      onClose();
    } catch (e) { toast((e as Error).message); setBusy(false); }
  };

  return createPortal(
    <Dialog label="New voice" className="voice-modal" testid="voice-dialog" onClose={onClose} onEnter={can ? save : undefined}>
      <div className="row space"><h2>New voice</h2><CloseButton onClick={onClose} /></div>
      <label className="field"><span>Name</span><input className="text-input" value={name} maxLength={40} placeholder="My voice" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></label>
      <label className="field"><span>From</span>
        <select className="select" value={from} onChange={(e) => { release(); setFrom(e.target.value); }}>
          <option value="">Microphone</option>
          {media.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      </label>
      {from
        ? <p className="hint">Takes the first 15 seconds of speech. Pick a file where only this person talks, without music.</p>
        : <>
          <p className="voice-read">{READ}</p>
          <div className="row">
            <button className={'btn' + (secs === null && !take ? ' primary' : '')} onClick={record}>{secs === null ? <><Mic size={14} /> {take ? 'Record again' : 'Record'}</> : <><Square size={12} fill="currentColor" /> Stop · {Math.floor(secs)} s</>}</button>
            {take ? <audio controls src={take.url} /> : <span className="hint">{secs === null ? 'Read the lines aloud, about 15 seconds.' : secs < 8 ? 'Keep reading…' : 'That is enough, or read on to the end.'}</span>}
          </div>
        </>}
      <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>This is my own voice, or this person agreed to me using it.</span></label>
      <button className="btn primary full" disabled={!can} onClick={save}>{busy ? 'Saving…' : 'Save voice'}</button>
      <p className="hint">The recording stays on {thisComputer}. The first time you use your own voice, its model is downloaded once (720 MB). It speaks English.</p>
    </Dialog>, document.body);
}
