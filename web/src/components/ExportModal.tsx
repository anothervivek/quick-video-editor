import { useEffect, useRef, useState } from 'react';
import { editor, useEditor, getLut, toast } from '../lib/editor';
import { api, ExportJob } from '../lib/api';
import { bakeGrade } from '../lib/grade';
import { ImageLayout, lutToCube, lutToImage } from '../lib/lut';
import { projectDuration } from '../lib/project';
import { ExportRun, OutputOptions, outputSize, runExport } from '../lib/exporter';
import { pendingStab } from '../lib/stabilize';
import { pendingReverse } from '../lib/reverse';
import { pendingSmooth, useSmoothMap } from '../lib/ai/smooth';
import { Segmented, fmtTime } from './Controls';
import { Close } from './Icons';

type Kind = 'video' | 'audio' | 'lut';
type VFormat = 'h264' | 'hevc' | 'prores' | 'gif';
type LutFormat = 'cube33' | 'cube65' | 'strip16' | 'strip32' | 'grid64';

const LUT_FORMATS: Record<LutFormat, { label: string; size: number; layout?: ImageLayout; desc: string }> = {
  cube33: { label: '.cube 33', size: 33, desc: 'Resolve, Premiere, Final Cut, CapCut' },
  cube65: { label: '.cube 65', size: 65, desc: 'Highest-precision .cube' },
  strip16: { label: 'PNG 256×16', size: 16, layout: 'strip', desc: '16³ horizontal strip' },
  strip32: { label: 'PNG 1024×32', size: 32, layout: 'strip', desc: '32³ horizontal strip' },
  grid64: { label: 'PNG 512×512', size: 64, layout: 'grid', desc: '64³ 8×8 grid' },
};

export function ExportModal() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const stab = useEditor((s) => s.stab);
  const rev = useEditor((s) => s.rev);
  useSmoothMap();
  const waiting = [...pendingStab(project.clips, stab), ...pendingReverse(project.clips, rev), ...pendingSmooth(project.clips)];
  const stabPct = waiting.length ? Math.round((waiting.reduce((a, c) => a + (stab[`${c.media}|${c.stabilize}`]?.progress ?? 0), 0) / waiting.length) * 100) : 100;
  const duration = projectDuration(project);
  const hasEdit = duration > 0;
  const firstName = project.clips.find((c) => c.media)?.media;
  const hasAudio = project.clips.some((c) => c.kind === 'audio' || (c.kind === 'video' && media.find((m) => m.name === c.media)?.hasAudio));
  const [kind, setKind] = useState<Kind>(hasEdit ? 'video' : 'lut');
  const [name, setName] = useState(hasEdit ? (firstName ? firstName.replace(/\.[^.]+$/, '') + ' edit' : 'My Edit') : 'My Grade');
  const [format, setFormat] = useState<VFormat>('h264');
  const [audioFormat, setAudioFormat] = useState<'mp3' | 'wav'>('mp3');
  const [resolution, setResolution] = useState<'source' | number>('source');
  const [bitrate, setBitrate] = useState<'low' | 'recommended' | 'high'>('recommended');
  const [fps, setFps] = useState<number>(0); // 0 = project
  const [audio, setAudio] = useState(true);
  const [progress, setProgress] = useState<{ p: number; label: string }>({ p: 0, label: '' });
  const run = useRef<ExportRun | null>(null);
  const [lutFormat, setLutFormat] = useState<LutFormat>('cube33');
  const [job, setJob] = useState<ExportJob | null>(null);
  const [savedLut, setSavedLut] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (job?.status === 'running') return;
    editor.set({ exportOpen: false });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const start = async (opts: OutputOptions) => {
    if (!hasEdit) return;
    setBusy(true);
    setProgress({ p: 0, label: 'Starting' });
    try {
      const r = await runExport(opts, (p, label) => setProgress({ p, label }));
      run.current = r;
      setJob(r.job);
      const final = await r.done;
      setJob(final);
    } catch (err) {
      setJob((j) => (j ? { ...j, status: 'error', error: (err as Error).message } : j));
      toast((err as Error).message);
    } finally {
      run.current = null;
      setBusy(false);
    }
  };
  const startVideo = () => start({ name, format, resolution, quality: bitrate === 'low' ? 'standard' : 'high', bitrate, fps: fps || undefined, mute: !audio });
  const startAudio = () => start({ name, format: audioFormat, resolution: 'source', quality: 'high', mute: false });

  const saveLut = async () => {
    setBusy(true);
    try {
      const { params } = editor.get();
      const f = LUT_FORMATS[lutFormat];
      const lut = bakeGrade(params, getLut(params.lut.id), f.size);
      let res;
      if (f.layout) {
        const img = lutToImage(lut, f.layout);
        const canvas = new OffscreenCanvas(img.width, img.height);
        canvas.getContext('2d')!.putImageData(img, 0, 0);
        res = await api.saveLut(name, 'png', await canvas.convertToBlob({ type: 'image/png' }));
      } else {
        res = await api.saveLut(name, 'cube', lutToCube(lut, name));
      }
      setSavedLut(res.fileName);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const out = outputSize(project.canvas, resolution);
  const outDims = `${out.w}×${out.h}`;

  const running = job?.status === 'running';

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <header>
          <Segmented value={kind} onChange={(k) => { setKind(k); setSavedLut(null); }} options={[{ value: 'video', label: 'Video' }, { value: 'audio', label: 'Audio only' }, { value: 'lut', label: 'LUT' }]} />
          <button className="icon-btn" onClick={close} disabled={running}><Close /></button>
        </header>

        <label className="field">
          <span>Name</span>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} disabled={running} />
        </label>

        {kind !== 'lut' && !hasEdit && <p className="hint">Add clips to the timeline first.</p>}

        {kind === 'audio' && hasEdit && !job && (
          <>
            <div className="field"><span>Format</span>
              <Segmented value={audioFormat} onChange={setAudioFormat} options={[{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }]} />
            </div>
            <p className="summary">{fmtTime(duration, project.canvas.fps)} · every audible clip mixed, with its volume, fades, speed and effects</p>
            <button className="btn primary full lg" onClick={startAudio} disabled={busy || !hasAudio}>{hasAudio ? 'Export audio' : 'No audio in this edit'}</button>
          </>
        )}

        {kind === 'video' && hasEdit && !job && (
          <>
            <div className="field"><span>Format</span>
              <Segmented value={format} onChange={setFormat} options={[{ value: 'h264', label: 'MP4 · H.264' }, { value: 'hevc', label: 'MP4 · HEVC' }, { value: 'prores', label: 'MOV · ProRes' }, { value: 'gif', label: 'GIF' }]} />
            </div>
            <div className="field"><span>Resolution</span>
              <Segmented value={resolution} onChange={setResolution} options={format === 'gif'
                ? [{ value: 720, label: '720p' }, { value: 480, label: '480p' }, { value: 360, label: '360p' }]
                : [{ value: 'source', label: 'Project' }, { value: 2160, label: '4K' }, { value: 1440, label: '2K' }, { value: 1080, label: '1080p' }, { value: 720, label: '720p' }, { value: 480, label: '480p' }]} />
            </div>
            <div className="field"><span>Frame rate</span>
              <Segmented value={fps} onChange={setFps} options={[{ value: 0, label: `Project (${project.canvas.fps})` }, ...[24, 25, 30, 50, 60].filter((f) => f !== project.canvas.fps && (format !== 'gif' || f <= 30)).map((f) => ({ value: f, label: String(f) }))]} />
            </div>
            {format !== 'gif' && format !== 'prores' && (
              <div className="field"><span>Bit rate</span>
                <Segmented value={bitrate} onChange={setBitrate} options={[{ value: 'low', label: 'Smaller file' }, { value: 'recommended', label: 'Recommended' }, { value: 'high', label: 'Best quality' }]} />
              </div>
            )}
            {hasAudio && format !== 'gif' && (
              <div className="field"><span>Audio</span>
                <Segmented value={audio ? 'on' : 'off'} onChange={(v) => setAudio(v === 'on')} options={[{ value: 'on', label: 'Keep' }, { value: 'off', label: 'Remove' }]} />
              </div>
            )}
            <p className="summary">{outDims} · {fmtTime(duration, project.canvas.fps)} · {project.canvas.fps} fps · {project.clips.length} clip{project.clips.length === 1 ? '' : 's'} on {project.tracks.length} track{project.tracks.length === 1 ? '' : 's'}{project.clips.some((c) => media.find((m) => m.name === c.media)?.hdr) ? ' · HDR sources exported as SDR without tone mapping' : ''}</p>
            {waiting.length > 0 && (
              <div className="stab-status">
                <div className="row space"><span>Waiting for stabilization to finish ({waiting.length} clip{waiting.length > 1 ? 's' : ''})…</span><span className="num">{stabPct}%</span></div>
                <div className="bar"><div style={{ width: `${stabPct}%` }} /></div>
              </div>
            )}
            <button className="btn primary full lg" onClick={startVideo} disabled={busy || waiting.length > 0}>Export video</button>
          </>
        )}

        {kind !== 'lut' && job && (
          <div className="progress-block">
            <div className="bar big"><div style={{ width: `${Math.round((job.status === 'done' ? 1 : progress.p) * 100)}%` }} /></div>
            <div className="row space">
              <span>{job.status === 'running' ? `${progress.label || 'Exporting'}… ${Math.round(progress.p * 100)}%` : job.status === 'done' ? 'Done' : job.status === 'canceled' ? 'Canceled' : 'Failed'}</span>
              <span className="dim">{job.fileName}</span>
            </div>
            {job.error && <pre className="error">{job.error}</pre>}
            <div className="row end">
              {running && <button className="btn ghost" onClick={() => run.current?.cancel()}>Cancel</button>}
              {job.status === 'done' && <button className="btn ghost" onClick={() => api.reveal('exports', job.fileName)}>Show in Finder</button>}
              {!running && <button className="btn primary" onClick={() => setJob(null)}>{job.status === 'done' ? 'Export again' : 'Back'}</button>}
            </div>
          </div>
        )}

        {kind === 'lut' && (
          <>
            <div className="lut-formats">
              {(Object.keys(LUT_FORMATS) as LutFormat[]).map((k) => (
                <button key={k} className={'lut-format' + (lutFormat === k ? ' on' : '')} onClick={() => { setLutFormat(k); setSavedLut(null); }}>
                  <b>{LUT_FORMATS[k].label}</b>
                  <span>{LUT_FORMATS[k].desc}</span>
                </button>
              ))}
            </div>
            <p className="hint">Bakes the LUT and every adjustment, curve and wheel into one LUT. Vignette, grain and sharpen can't go in a LUT, so they're left out.</p>
            {savedLut ? (
              <div className="row space">
                <span>Saved <b>{savedLut}</b> to exports/</span>
                <button className="btn ghost" onClick={() => api.reveal('exports', savedLut)}>Show in Finder</button>
              </div>
            ) : (
              <button className="btn primary full lg" onClick={saveLut} disabled={busy}>Save LUT</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
