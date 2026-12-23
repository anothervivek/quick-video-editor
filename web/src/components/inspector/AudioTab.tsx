import { ReactNode } from 'react';
import { AudioWaveform, Bot, Building2, Megaphone, Mic, MoveDown, Phone, Repeat2, Rabbit } from 'lucide-react';
import { updateClip } from '../../lib/actions';
import { Clip, ClipAudio, DEFAULT_CLIP_AUDIO } from '../../lib/project';
import { Section, Switch } from '../Controls';
import { KeyframeStrip, KfSlider } from './keyframes';
import { FadeSection } from './AnimationTab';

export const VOICES: { id: string; label: string; icon: ReactNode }[] = [
  { id: 'none', label: 'Original', icon: <Mic size={16} /> },
  { id: 'chipmunk', label: 'Tiny', icon: <Rabbit size={16} /> },
  { id: 'deep', label: 'Deep', icon: <MoveDown size={16} /> },
  { id: 'robot', label: 'Robot', icon: <Bot size={16} /> },
  { id: 'echo', label: 'Echo', icon: <Repeat2 size={16} /> },
  { id: 'telephone', label: 'Phone call', icon: <Phone size={16} /> },
  { id: 'megaphone', label: 'Megaphone', icon: <Megaphone size={16} /> },
  { id: 'hall', label: 'Big room', icon: <Building2 size={16} /> },
];

/** Sound controls for video clips with audio and audio clips. */
export function AudioTab({ clip }: { clip: Clip }) {
  const a = clip.audio ?? DEFAULT_CLIP_AUDIO;
  const set = (patch: Partial<ClipAudio>) => updateClip(clip.id, { audio: { ...a, ...patch } });
  const retimed = clip.speed !== 1 || !!clip.curve;
  return (
    <>
      <KeyframeStrip clip={clip} paths={['volume']} title="Volume keyframes" />
      <Section id="audio-volume" title="Volume" dirty={clip.volume !== 100 || !!clip.kf?.volume?.length} onReset={() => { const kf = { ...clip.kf }; delete kf.volume; updateClip(clip.id, { volume: 100, kf }); }}>
        <KfSlider clip={clip} path="volume" label="Volume" min={0} max={200} defaultValue={100} format={(v) => (v <= 0 ? 'Muted' : `${Math.round(v)}%`)} />
      </Section>
      <FadeSection clip={clip} sound />
      <Section id="audio-enhance" title="Clean up" dirty={a.denoise || a.normalize} onReset={() => set({ denoise: false, normalize: false })}>
        <label className="switch-row">
          <span>Reduce noise<span className="dim small sub">Lowers hiss, hum and background noise</span></span>
          <Switch checked={a.denoise} onChange={(denoise) => set({ denoise })} label="Reduce noise" />
        </label>
        <label className="switch-row">
          <span>Even out loudness<span className="dim small sub">Brings quiet and loud clips to a standard level</span></span>
          <Switch checked={a.normalize} onChange={(normalize) => set({ normalize })} label="Even out loudness" />
        </label>
        {retimed && (
          <label className="switch-row">
            <span>Keep voice pitch<span className="dim small sub">For sped-up or slowed-down sound</span></span>
            <Switch checked={clip.preservePitch} onChange={(preservePitch) => updateClip(clip.id, { preservePitch })} label="Keep voice pitch" />
          </label>
        )}
      </Section>
      <Section id="audio-voice" title="Voice effect" dirty={a.voice !== 'none'} onReset={() => set({ voice: 'none' })}>
        <div className="voice-grid">
          {VOICES.map((v) => (
            <button key={v.id} className={'voice-card' + (a.voice === v.id ? ' on' : '')} onClick={() => set({ voice: v.id })}>
              {v.icon}
              <span>{v.label}</span>
            </button>
          ))}
        </div>
      </Section>
      {(a.denoise || a.voice !== 'none') && (
        <p className="hint inline row"><AudioWaveform size={13} /> The player switches to the processed sound a few seconds after a change.</p>
      )}
      {a.normalize && (
        <p className="hint inline row"><AudioWaveform size={13} /> Loudness leveling is applied when you export.</p>
      )}
    </>
  );
}
