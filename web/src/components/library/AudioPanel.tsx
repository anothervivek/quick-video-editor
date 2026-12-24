import { useEffect, useMemo, useRef, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import { Mic, Music, Pause, Play, Plus, Search, Square, Upload, AudioLines } from 'lucide-react';
import { useProjectMedia, editor, toast, useEditor } from '../../lib/editor';
import * as engine from '../../lib/engine';
import { MediaItem } from '../../lib/api';
import { addAudioAt, extractClipAudio, importAudioFiles, listSfx, saveVoiceover, SfxEntry, sfxUrl, useSfx } from '../../lib/library-actions';
import { dnd } from '../Timeline';
import { fmtTime } from '../Controls';
import { PanelHead } from './PanelHead';
import './Library.css';

// ---------------------------------------------------------------- one shared preview player

let player: HTMLAudioElement | null = null;
let playing: string | null = null;
const playerListeners = new Set<() => void>();
const notify = () => { for (const fn of playerListeners) fn(); };

function togglePreview(key: string, url: string) {
  if (!player) {
    player = new Audio();
    player.addEventListener('ended', () => { playing = null; notify(); });
    player.addEventListener('timeupdate', notify);
  }
  if (playing === key) { player.pause(); playing = null; notify(); return; }
  if (engine.isPlaying()) engine.pause();
  player.src = url;
  player.currentTime = 0;
  player.play().catch(() => {});
  playing = key;
  notify();
}

function stopPreview() {
  if (player && playing) { player.pause(); playing = null; notify(); }
}

function usePreview(key: string) {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    playerListeners.add(fn);
    return () => { playerListeners.delete(fn); };
  }, []);
  const on = playing === key;
  const progress = on && player && player.duration ? player.currentTime / player.duration : 0;
  return { on, progress };
}

// ---------------------------------------------------------------- panel

/** Audio library: your music, our sound effects, voiceover recording and extracting a video's sound. */
export function AudioPanel() {
  useEffect(() => stopPreview, []);
  return (
    <>
      <PanelHead title="Audio" />
      <div className="panel-body">
        <YourMusic />
        <SoundEffects />
        <Voiceover />
        <ExtractAudio />
      </div>
    </>
  );
}

function SoundRow({ id, name, meta, url, onAdd, drag }: { id: string; name: string; meta: string; url: string; onAdd: () => void; drag?: MediaItem }) {
  const { on, progress } = usePreview(id);
  return (
    <div
      className="snd"
      draggable={!!drag}
      onDragStart={drag ? (e) => { dnd.item = { type: 'media', media: drag }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', drag.name); } : undefined}
      onDragEnd={() => { dnd.item = null; }}
      onDoubleClick={onAdd}
      style={drag ? undefined : { cursor: 'default' }}
    >
      <button className={'snd-play' + (on ? ' on' : '')} onClick={() => togglePreview(id, url)} title={on ? 'Stop' : 'Listen'}>
        {on ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" style={{ marginLeft: 1 }} />}
      </button>
      <div className="snd-name">
        <b title={name}>{name}</b>
        {on ? <div className="snd-bar"><div style={{ width: `${progress * 100}%` }} /></div> : <span>{meta}</span>}
      </div>
      <button className="snd-add" onClick={onAdd} title="Add at the playhead"><Plus size={15} /></button>
    </div>
  );
}

function YourMusic() {
  const media = useProjectMedia();
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const audio = useMemo(() => media.filter((m) => m.kind === 'audio' && !m.error && !/\(SFX( \d+)?\)\.m4a$/.test(m.name)), [media]);
  const shown = audio.filter((m) => !query || m.name.toLowerCase().includes(query.toLowerCase()));
  const [over, setOver] = useState(false);
  const pick = async (files: File[]) => {
    await importAudioFiles(files);
    editor.set({ leftTab: 'audio' });
  };
  return (
    <section
      className={'lib-section' + (over ? ' drop-over' : '')}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); setOver(false); pick([...e.dataTransfer.files]); }}
    >
      <header>
        <h3>Your music</h3>
        <button className="btn sm" onClick={() => input.current?.click()} title="Music or voice files, or a video to use its sound"><Upload size={12} /> Import</button>
        <input ref={input} type="file" multiple accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.aiff,.aif,.opus,.mov,.mkv" hidden onChange={(e) => { pick([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </header>
      {audio.length > 6 && (
        <div className="search">
          <Search size={14} />
          <input placeholder="Search your music" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}
      {audio.length === 0 ? (
        <button className="drop-card" onClick={() => input.current?.click()} style={{ padding: '16px 12px' }}>
          <Music size={18} />
          <b>Import music, or drop files here</b>
          <span>MP3, WAV, M4A, FLAC… or a video to use just its sound</span>
        </button>
      ) : (
        <div className="snd-list">
          {shown.map((m) => (
            <SoundRow key={m.name} id={'m:' + m.name} name={m.name.replace(/\.[^.]+$/, '')} meta={fmtTime(m.duration)} url={`/media/${encodeURIComponent(m.name)}`} onAdd={() => addAudioAt(m)} drag={m} />
          ))}
        </div>
      )}
    </section>
  );
}

let sfxCache: SfxEntry[] | null = null;

function SoundEffects() {
  const [list, setList] = useState<SfxEntry[]>(sfxCache ?? []);
  const [cat, setCat] = useState<string | null>(null);
  useEffect(() => {
    if (sfxCache) return;
    listSfx().then((l) => { sfxCache = l; setList(l); }).catch(() => {});
  }, []);
  const cats = [...new Set(list.map((s) => s.category))];
  const shown = list.filter((s) => !cat || s.category === cat);
  return (
    <section className="lib-section">
      <header><h3>Sound effects</h3></header>
      {cats.length > 1 && (
        <div className="chips">
          <button className={cat === null ? 'on' : ''} onClick={() => setCat(null)}>All</button>
          {cats.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(cat === c ? null : c)}>{c}</button>)}
        </div>
      )}
      <div className="snd-list">
        {shown.map((s) => (
          <SoundRow key={s.id} id={'sfx:' + s.id} name={s.name} meta={`${s.duration.toFixed(1)} s · ${s.category}`} url={sfxUrl(s)} onAdd={() => useSfx(s)} />
        ))}
      </div>
      {!list.length && <p className="hint inline">Loading sounds…</p>}
    </section>
  );
}

// ---------------------------------------------------------------- voiceover

const METER_BARS = 20;

function Voiceover() {
  const [state, setState] = useState<'idle' | 'countdown' | 'recording' | 'saving'>('idle');
  const [count, setCount] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [playAlong, setPlayAlong] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState('');
  const rec = useRef<{ stream: MediaStream; recorder: MediaRecorder; ctx: AudioContext; raf: number; start: number; at: number; muted: boolean; chunks: Blob[]; timer: number } | null>(null);
  const countTimer = useRef(0);

  const refreshDevices = () => navigator.mediaDevices?.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === 'audioinput' && x.deviceId))).catch(() => {});
  useEffect(() => { refreshDevices(); }, []);
  useEffect(() => () => { clearInterval(countTimer.current); stop(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: device ? { exact: device } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      setState('idle');
      return toast(`Microphone unavailable: ${(e as Error).message}. Allow microphone access in System Settings › Privacy & Security.`);
    }
    refreshDevices();
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const s = editor.get();
    const r = { stream, recorder, ctx, raf: 0, start: performance.now(), at: s.time, muted: s.previewMuted, chunks, timer: 0 };
    rec.current = r;
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      setLevel((l) => Math.max(peak, l * 0.85));
      r.raf = requestAnimationFrame(tick);
    };
    tick();
    r.timer = window.setInterval(() => setElapsed((performance.now() - r.start) / 1000), 100);
    recorder.start(250);
    setElapsed(0);
    setState('recording');
    if (playAlong) {
      editor.set({ previewMuted: true }); // the speakers would echo into the mic
      engine.play();
    }
  };

  const start = () => {
    stopPreview();
    setState('countdown');
    setCount(3);
    let n = 3;
    countTimer.current = window.setInterval(() => {
      n--;
      if (n > 0) return setCount(n);
      clearInterval(countTimer.current);
      begin();
    }, 700);
  };

  const stop = async (discard = false) => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    cancelAnimationFrame(r.raf);
    clearInterval(r.timer);
    if (engine.isPlaying()) engine.pause();
    editor.set({ previewMuted: r.muted });
    const done = new Promise<void>((res) => { r.recorder.onstop = () => res(); });
    if (r.recorder.state !== 'inactive') r.recorder.stop();
    await done;
    r.stream.getTracks().forEach((t) => t.stop());
    r.ctx.close().catch(() => {});
    setLevel(0);
    if (discard) return setState('idle');
    const blob = new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' });
    if (blob.size < 2000) { setState('idle'); return toast('Nothing was recorded'); }
    setState('saving');
    try {
      await saveVoiceover(blob, r.at);
      toast('Voiceover added to the timeline');
    } catch (e) {
      toast((e as Error).message);
    }
    setState('idle');
  };

  const lit = Math.round(Math.min(1, Math.sqrt(level) * 1.1) * METER_BARS);
  const busy = state === 'saving';

  return (
    <section className="lib-section">
      <header><h3>Record voiceover</h3></header>
      <div className="rec">
        <div className="rec-row">
          <button
            className={'rec-btn' + (state === 'recording' ? ' on' : '')}
            disabled={busy}
            onClick={() => (state === 'recording' ? stop() : state === 'countdown' ? (clearInterval(countTimer.current), setState('idle')) : start())}
            title={state === 'recording' ? 'Stop and add to the timeline' : state === 'countdown' ? 'Cancel' : 'Start recording at the playhead'}
          >
            {state === 'recording' ? <Square size={16} fill="currentColor" /> : state === 'countdown' ? <b style={{ fontSize: 18 }}>{count}</b> : <Mic size={19} />}
          </button>
          <div className="rec-info">
            {state === 'recording' ? <span className="rec-time">{fmtTime(elapsed)}.{Math.floor((elapsed % 1) * 10)}</span>
              : <span className="rec-time idle">{busy ? 'Saving…' : state === 'countdown' ? 'Get ready…' : 'Records from the playhead. Click again to stop.'}</span>}
            <div className="meter" aria-label="Microphone level">
              {Array.from({ length: METER_BARS }, (_, i) => (
                <i key={i} className={(i < lit ? 'lit' : '') + (i >= METER_BARS * 0.7 ? ' hot' : '') + (i >= METER_BARS * 0.9 ? ' clip' : '')} />
              ))}
            </div>
          </div>
        </div>
        {state === 'idle' && devices.length > 1 && (
          <select className="text-input" value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="">Default microphone</option>
            {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Microphone'}</option>)}
          </select>
        )}
        {state === 'idle' && (
          <label><input type="checkbox" checked={playAlong} onChange={(e) => setPlayAlong(e.target.checked)} /> Play the edit while recording (muted)</label>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- extract audio

function ExtractAudio() {
  const clips = useEditor((s) => s.project.clips);
  const selection = useEditor((s) => s.selection);
  const media = useEditor((s) => s.media);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  useBusyTask(busy && 'Extracting audio');
  const videos = useMemo(() => clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start), [clips]);
  const selectedVideo = videos.find((c) => selection.includes(c.id));
  const id = selectedVideo?.id ?? (videos.some((c) => c.id === pick) ? pick : videos[0]?.id ?? '');
  const clip = videos.find((c) => c.id === id);
  const info = clip && media.find((m) => m.name === clip.media);
  const silent = info && !info.hasAudio;
  const extracted = clip && clips.some((c) => c.linkedTo === clip.id && c.kind === 'audio');

  const run = async () => {
    if (!clip) return;
    setBusy(true);
    await extractClipAudio(clip.id);
    setBusy(false);
  };

  return (
    <section className="lib-section">
      <header><h3>Extract audio from a video</h3></header>
      {!videos.length ? (
        <p className="hint inline">Add a video to the timeline first. Its sound moves to its own track, where you can trim, move or replace it separately.</p>
      ) : (
        <div className="extract">
          {selectedVideo ? (
            <p className="hint inline">Selected clip: <b>{selectedVideo.media}</b> at {fmtTime(selectedVideo.start)}</p>
          ) : (
            <select className="text-input" value={id} onChange={(e) => setPick(e.target.value)}>
              {videos.map((c) => <option key={c.id} value={c.id}>{c.media} · {fmtTime(c.start)}</option>)}
            </select>
          )}
          <button className="btn sm" disabled={!clip || busy || !!silent} onClick={run} title={silent ? 'This video has no sound' : 'Put the sound on an audio track under the clip and mute the clip'}>
            <AudioLines size={13} /> {busy ? 'Extracting…' : silent ? 'No sound in this clip' : extracted ? 'Extract again' : 'Extract audio'}
          </button>
        </div>
      )}
    </section>
  );
}

