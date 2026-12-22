import { useEffect, useState } from 'react';
import { editor, useEditor, getLut, toast } from '../lib/editor';
import { api, ExportJob } from '../lib/api';
import { bakeGrade } from '../lib/grade';
import { ImageLayout, lutToCube, lutToImage } from '../lib/lut';
import { projectDuration } from '../lib/project';
import { buildExport, outputSize } from '../lib/exporter';
import { pendingStab } from '../lib/stabilize';
import { Segmented, fmtTime } from './Controls';
import { Close } from './Icons';

type Kind = 'video' | 'lut';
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
  const waiting = pendingStab(project.clips, stab);
  const stabPct = waiting.length ? Math.round((waiting.reduce((a, c) => a + (stab[`${c.media}|${c.stabilize}`]?.progress ?? 0), 0) / waiting.length) * 100) : 100;
  const duration = projectDuration(project);
  const hasEdit = duration > 0;
  const firstName = project.clips.find((c) => c.media)?.media;
  const hasAudio = project.clips.some((c) => c.kind === 'audio' || (c.kind === 'video' && media.find((m) => m.name === c.media)?.hasAudio));
  const [kind, setKind] = useState<Kind>(hasEdit ? 'video' : 'lut');
  const [name, setName] = useState(hasEdit ? (firstName ? firstName.replace(/\.[^.]+$/, '') + ' edit' : 'My Edit') : 'My Grade');
  const [format, setFormat] = useState<'h264' | 'hevc' | 'prores'>('h264');
  const [resolution, setResolution] = useState<'source' | number>('source');
  const [quality, setQuality] = useState<'high' | 'standard'>('high');
  const [audio, setAudio] = useState(true);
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

  // Poll the running job.
  useEffect(() => {
    if (job?.status !== 'running') return;
    const t = setInterval(() => api.job(job.id).then(setJob).catch(() => {}), 400);
    return () => clearInterval(t);
  }, [job?.id, job?.status]);

  const startVideo = async () => {
    if (!hasEdit) return;
    setBusy(true);
    try {
      const body = await buildExport({ name, format, resolution, quality, mute: !audio });
      setJob(await api.startExport(body));
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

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
          <Segmented value={kind} onChange={(k) => { setKind(k); setSavedLut(null); }} options={[{ value: 'video', label: 'Video' }, { value: 'lut', label: 'LUT' }]} />
          <button className="icon-btn" onClick={close} disabled={running}><Close /></button>
        </header>

        <label className="field">
          <span>Name</span>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} disabled={running} />
        </label>

        {kind === 'video' && !hasEdit && <p className="hint">Add clips to the timeline first.</p>}

        {kind === 'video' && hasEdit && !job && (
          <>
            <div className="field"><span>Format</span>
              <Segmented value={format} onChange={setFormat} options={[{ value: 'h264', label: 'MP4 · H.264' }, { value: 'hevc', label: 'MP4 · HEVC' }, { value: 'prores', label: 'MOV · ProRes' }]} />
            </div>
            <div className="field"><span>Resolution</span>
              <Segmented value={resolution} onChange={setResolution} options={[{ value: 'source', label: 'Source' }, { value: 2160, label: '4K' }, { value: 1080, label: '1080p' }, { value: 720, label: '720p' }]} />
            </div>
            <div className="field"><span>Quality</span>
              <Segmented value={quality} onChange={setQuality} options={[{ value: 'high', label: 'High' }, { value: 'standard', label: 'Standard' }]} />
            </div>
            {hasAudio && (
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

        {kind === 'video' && job && (
          <div className="progress-block">
            <div className="bar big"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
            <div className="row space">
              <span>{job.status === 'running' ? `Exporting… ${Math.round(job.progress * 100)}%` : job.status === 'done' ? 'Done' : job.status === 'canceled' ? 'Canceled' : 'Failed'}</span>
              <span className="dim">{job.fileName}</span>
            </div>
            {job.error && <pre className="error">{job.error}</pre>}
            <div className="row end">
              {running && <button className="btn ghost" onClick={() => api.cancel(job.id).then(setJob)}>Cancel</button>}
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
