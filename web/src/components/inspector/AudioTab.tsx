import { ReactNode, useEffect, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import {
  AudioLines, AudioWaveform, Bot, Building2, Loader2, Megaphone, Mic, MoveDown, Music2, Phone, Repeat2, Rabbit, Scissors, Sparkles, VolumeX,
} from 'lucide-react';
import { updateClip } from '../../lib/actions';
import { useEditor } from '../../lib/editor';
import { AudioRole, Clip, ClipAudio, DEFAULT_CLIP_AUDIO, DEFAULT_DUCK, remapped } from '../../lib/project';
import { AUDIO_PRESETS, QUICK, QUICK_FOR, ROLES, audioOf, applyPreset, resetAudio, roleOf, setAudio } from '../../lib/audio/fx';
import { duckSummary, normGain } from '../../lib/audio/mix';
import { loudness } from '../../lib/audio/analysis';
import { fxProgress, onFxProgress } from '../../lib/audiofx';
import { cutToBeats } from '../../lib/audio/beats';
import { markBeats } from '../../lib/ai/smart';
import { toast } from '../../lib/editor';
import { Section, Segmented, Slider, Switch } from '../Controls';
import { KeyframeStrip, KfSlider } from './keyframes';
import { FadeSection } from './AnimationTab';
import { FxRack } from '../audio/FxRack';
import { SongMoves } from '../audio/SongMoves';
import '../audio/audio.css';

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

const LUFS_TARGETS = [
  { value: -14, label: '−14', hint: 'Streaming, social' },
  { value: -16, label: '−16', hint: 'Voice, podcasts' },
  { value: -20, label: '−20', hint: 'Music under voice' },
  { value: -23, label: '−23', hint: 'Broadcast' },
];

const fmtDb = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} dB`;

/** Re-render when processed sound or measurements progress. */
function useAudioProgress() {
  const [, force] = useState(0);
  useEffect(() => {
    const off = onFxProgress(() => force((n) => n + 1));
    const on = () => force((n) => n + 1);
    window.addEventListener('qve:audio-analysis', on);
    const t = setInterval(on, 700); // settings that wait for a rest
    return () => { off(); window.removeEventListener('qve:audio-analysis', on); clearInterval(t); };
  }, []);
}

function Status({ clip }: { clip: Clip }) {
  const st = fxProgress(clip);
  if (st.state === 'none') return null;
  if (st.state === 'error') return <p className="ax-status bad"><AudioWaveform size={13} /> Couldn't process the sound: {st.error}</p>;
  if (st.state === 'done') return <p className="ax-status ok"><AudioWaveform size={13} /> The player plays the processed sound, exactly as it will export.</p>;
  return (
    <p className="ax-status"><Loader2 size={13} className="spin" /> Processing the sound{st.state === 'running' ? `… ${Math.round(st.progress * 100)}%` : '…'}
      <i style={{ width: `${Math.round(st.progress * 100)}%` }} /></p>
  );
}

/** Sound controls for video clips with audio and audio clips. */
export function AudioTab({ clip }: { clip: Clip }) {
  useAudioProgress();
  const project = useEditor((s) => s.project);
  const a = audioOf(clip);
  const set = (patch: Partial<ClipAudio>, key?: string) => setAudio([clip.id], (x) => ({ ...x, ...patch }), key);
  const retimed = clip.speed !== 1 || !!clip.curve;
  const role = roleOf(clip);
  const norm = normGain(clip);
  const meas = a.normalize ? loudness.get(clip) : null;
  const duck = role !== 'dialogue' ? duckSummary(project, clip) : null;
  const [every, setEvery] = useState<1 | 2 | 4>(2);
  const [busy, setBusy] = useState<string | null>(null);
  useBusyTask(busy && 'Working on the audio');
  const run = async (id: string, fn: () => Promise<string>) => {
    setBusy(id);
    try { toast(await fn()); } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <>
      <Status clip={clip} />
      <div className="ax-type">
        <div className="ax-type-chips" role="radiogroup" aria-label="Sound type">
          {ROLES.map((r) => (
            <button key={r.id} role="radio" aria-checked={role === r.id} className={role === r.id ? 'on' : ''} title={r.hint + (a.role === 'auto' && role === r.id ? ' (guessed)' : '')}
              onClick={() => set({ role: r.id as AudioRole })}>{r.label}</button>
          ))}
        </div>
        <button className={'icon-btn sm' + (a.mute ? ' warn' : '')} onClick={() => set({ mute: !a.mute })} title={a.mute ? 'Unmute this clip' : 'Mute this clip'}>
          <VolumeX size={15} />
        </button>
      </div>
      {remapped(clip) && <p className="hint inline ax-muted-note">This clip has a time remap (Speed tab): its own sound is silent.</p>}
      {a.mute && <p className="hint inline ax-muted-note">This clip is muted: it plays and exports silent.</p>}

      <KeyframeStrip clip={clip} paths={['volume', 'audio.pan']} title="Volume and pan keyframes" />
      <Section id="audio-volume" title="Level" dirty={clip.volume !== 100 || !!clip.kf?.volume?.length || a.gain !== 0 || a.pan !== 0 || !!clip.kf?.['audio.pan']?.length}
        onReset={() => { const kf = { ...clip.kf }; delete kf.volume; delete kf['audio.pan']; updateClip(clip.id, { volume: 100, kf, audio: { ...a, gain: 0, pan: 0 } }); }}>
        <KfSlider clip={clip} path="volume" label="Volume" min={0} max={200} defaultValue={100} format={(v) => (v <= 0 ? 'Muted' : `${Math.round(v)}%`)} />
        <Slider label="Gain" value={a.gain} min={-24} max={24} step={0.5} defaultValue={0} onChange={(gain) => set({ gain }, `gain:${clip.id}`)} format={fmtDb} />
        <KfSlider clip={clip} path="audio.pan" label="Pan" min={-100} max={100} defaultValue={0}
          format={(v) => (Math.abs(v) < 0.5 ? 'Center' : v < 0 ? `${Math.round(-v)}% left` : `${Math.round(v)}% right`)} />
      </Section>
      <FadeSection clip={clip} sound />

      <Section id="audio-quick" title={<span className="row">Quick fixes <span className="ax-role-tag">{ROLES.find((r) => r.id === role)?.label}</span></span>}
        dirty={QUICK_FOR[role].some((id) => QUICK[id].get(a) !== (id === 'width' ? 100 : 0))}
        onReset={() => setAudio([clip.id], (x) => QUICK_FOR[role].reduce((acc, id) => QUICK[id].set(acc, id === 'width' ? 100 : 0), x))}>
        {QUICK_FOR[role].map((id) => {
          const q = QUICK[id];
          return (
            <Slider key={id} label={q.label} value={q.get(a)} min={q.min} max={q.max} step={q.step ?? 1} defaultValue={id === 'width' ? 100 : 0}
              onChange={(v) => setAudio([clip.id], (x) => q.set(x, v), `quick:${clip.id}:${id}`)}
              format={(v) => (q.unit === 'dB' ? fmtDb(v) : v === (id === 'width' ? 100 : 0) ? 'Off' : `${Math.round(v)}%`)} />
          );
        })}
        <p className="hint inline">Each fix adds or adjusts an effect in the rack below.</p>
      </Section>

      <Section id="audio-loudness" title="Loudness" dirty={a.normalize} onReset={() => set({ normalize: false, normMode: 'loudness', lufs: -16, peak: -1 })}>
        <label className="switch-row">
          <span>Level automatically<span className="dim small sub">Measures the clip and sets its gain to a target</span></span>
          <Switch checked={a.normalize} onChange={(normalize) => set({ normalize })} label="Level automatically" />
        </label>
        {a.normalize && (
          <>
            <Segmented value={a.normMode} options={[{ value: 'loudness', label: 'Loudness (LUFS)' }, { value: 'peak', label: 'Peak (dB)' }]} onChange={(normMode) => set({ normMode })} />
            {a.normMode === 'loudness' ? (
              <div className="chips ax-targets">
                {LUFS_TARGETS.map((t) => (
                  <button key={t.value} className={a.lufs === t.value ? 'on' : ''} onClick={() => set({ lufs: t.value })} title={t.hint}>{t.label} <span className="dim">{t.hint}</span></button>
                ))}
              </div>
            ) : (
              <Slider label="Peak target" value={a.peak} min={-12} max={0} step={0.1} defaultValue={-1} onChange={(peak) => set({ peak }, `peak:${clip.id}`)} format={fmtDb} />
            )}
            <p className="ax-readout num">
              {meas ? (
                <>Measured {a.normMode === 'loudness' ? `${meas.lufs.toFixed(1)} LUFS` : `peak ${meas.peak.toFixed(1)} dB`} → {fmtDb(norm.db)}
                  {loudness.pending(clip) && <Loader2 size={11} className="spin" />}</>
              ) : <><Loader2 size={11} className="spin" /> Measuring…</>}
            </p>
            {norm.limited && <p className="hint inline">Held back so peaks stay under −1 dB. Add a Limiter to the rack to go louder.</p>}
          </>
        )}
      </Section>

      {role !== 'dialogue' && (
        <Section id="audio-duck" title="Duck" dirty={a.duck.on} onReset={() => set({ duck: DEFAULT_DUCK })}>
          <label className="switch-row">
            <span>Lower under other sound<span className="dim small sub">Gets quieter whenever someone speaks or a hit lands</span></span>
            <Switch checked={a.duck.on} onChange={(on) => set({ duck: { ...a.duck, on } })} label="Lower under other sound" />
          </label>
          {a.duck.on && (
            <>
              <Segmented value={a.duck.under ?? 'dialogue'} options={[{ value: 'dialogue', label: 'Speech' }, { value: 'sfx', label: 'Hits' }, { value: 'both', label: 'Both' }]} onChange={(under) => set({ duck: { ...a.duck, under } })} />
              <Slider label="Lower by" value={a.duck.amount} min={1} max={30} step={0.5} defaultValue={12} onChange={(amount) => set({ duck: { ...a.duck, amount } }, `duck:${clip.id}`)} format={(v) => `${v.toFixed(1)} dB`} />
              <Slider label="Fade down" value={a.duck.attack} min={0.01} max={2} step={0.01} defaultValue={0.4} onChange={(attack) => set({ duck: { ...a.duck, attack } }, `duck:${clip.id}`)} format={(v) => `${v.toFixed(2)} s`} />
              <Slider label="Fade back up" value={a.duck.release} min={0.05} max={3} step={0.05} defaultValue={0.8} onChange={(release) => set({ duck: { ...a.duck, release } }, `duck:${clip.id}`)} format={(v) => `${v.toFixed(2)} s`} />
              <p className="hint inline">
                {a.duck.under === 'sfx' ? (duck?.hits ? `Dips at ${duck.hits} hit${duck.hits === 1 ? '' : 's'}. A short fade back up makes it pump.` : 'No sound effect overlaps this clip yet. Mark hits as Effects.') : duck && duck.clips === 0 ? 'No dialogue overlaps this clip yet. Mark clips as Dialogue (videos with speech count automatically).'
                  : duck?.analyzing ? <><Loader2 size={11} className="spin" /> Finding speech in {duck.clips} clip{duck.clips > 1 ? 's' : ''}…</>
                    : `Ducks under ${duck?.passages} speech passage${duck?.passages === 1 ? '' : 's'} in ${duck?.clips} clip${duck?.clips === 1 ? '' : 's'}.`}
              </p>
            </>
          )}
        </Section>
      )}

      {(role === 'music' || role === 'ambience') && !clip.freeze && <SongMoves clip={clip} />}

      <Section id="audio-rack" title="Effects" dirty={a.fx.length > 0} onReset={() => set({ fx: [], denoise: false })}>
        <FxRack clip={clip} />
      </Section>

      <Section id="audio-presets" title="Presets" defaultOpen={false}>
        <div className="ax-presets">
          {AUDIO_PRESETS.map((p: { id: string; name: string; hint: string; role: string }) => (
            <button key={p.id} className="ax-preset" onClick={() => applyPreset([clip.id], p.id)} title={p.hint}>
              <Sparkles size={13} />
              <span><b>{p.name}</b><span className="dim">{p.hint}</span></span>
            </button>
          ))}
        </div>
        <p className="hint inline">A preset replaces the effect rack, type and loudness of this clip.</p>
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

      {clip.kind === 'audio' && role === 'music' && (
        <Section id="audio-beats" title="Beat sync" defaultOpen>
          <Segmented value={every} options={[{ value: 1, label: 'Every beat' }, { value: 2, label: 'Every 2nd' }, { value: 4, label: 'Every 4th' }]} onChange={setEvery} />
          <div className="row ax-beat-btns">
            <button className="btn sm" disabled={!!busy} onClick={() => run('mark', () => markBeats({ every, color: '#ffd60a' }))}>
              {busy === 'mark' ? <Loader2 size={13} className="spin" /> : <Music2 size={13} />} Mark beats
            </button>
            <button className="btn sm" disabled={!!busy} onClick={() => run('cut', () => cutToBeats(every))}>
              {busy === 'cut' ? <Loader2 size={13} className="spin" /> : <Scissors size={13} />} Cut video to the beat
            </button>
          </div>
          <p className="hint inline">Cuts the main track's clips under this music so every cut lands on a beat. To pick clips, select them together with the music and right-click.</p>
        </Section>
      )}

      {retimed && (
        <label className="switch-row">
          <span>Keep voice pitch<span className="dim small sub">For sped-up or slowed-down sound</span></span>
          <Switch checked={clip.preservePitch} onChange={(preservePitch) => updateClip(clip.id, { preservePitch })} label="Keep voice pitch" />
        </label>
      )}
      {JSON.stringify(a) !== JSON.stringify(DEFAULT_CLIP_AUDIO) && (
        <button className="btn sm ghost ax-reset-all" onClick={() => resetAudio([clip.id])}><AudioLines size={13} /> Reset all audio settings</button>
      )}
    </>
  );
}
