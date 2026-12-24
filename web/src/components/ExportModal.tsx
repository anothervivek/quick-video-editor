import { useEffect, useMemo, useState } from 'react';
import {
  AtSign, Check, Clapperboard, Copy, MonitorPlay, RectangleVertical, SlidersHorizontal, Smartphone, Square, Tv, TriangleAlert, PlaySquare,
} from 'lucide-react';
import { editor, useEditor, loadLut, toast, setProject } from '../lib/editor';
import { api } from '../lib/api';
import { bakeGrade } from '../lib/grade';
import { ImageLayout, lutToCube, lutToImage } from '../lib/lut';
import { aspectOf, canvasFor, clipEnd, projectDuration } from '../lib/project';
import { ALPHA_FORMATS, OutputOptions, VideoFormat, exportRange, outputLayout } from '../lib/exporter';
import { NLE_FORMATS, NleFormat, sendToEditingApp } from '../lib/nle';
import { enqueueExport, enqueueStems, useQueue } from '../lib/exportQueue';
import { chaptersFrom, chaptersProblem, chaptersText } from '../lib/chapters';
import { pendingStab } from '../lib/stabilize';
import { pendingReverse } from '../lib/reverse';
import { pendingSmooth, useSmoothMap } from '../lib/ai/smooth';
import { Segmented, Switch, fmtTime } from './Controls';
import { Close } from './Icons';
import { BITRATE_LABEL, Bitrate, ExportPreset, FORMAT_LABEL, PRESETS, presetFps, presetSize, shapeMismatch } from './export/presets';
import './export/ExportModal.css';

type Kind = 'video' | 'audio' | 'nle' | 'lut';
type LutFormat = 'cube33' | 'cube65' | 'strip16' | 'strip32' | 'grid64';
type RangeMode = 'all' | 'selection' | 'custom';

const LUT_FORMATS: Record<LutFormat, { label: string; size: number; layout?: ImageLayout; desc: string }> = {
  cube33: { label: '.cube 33', size: 33, desc: 'Resolve, Premiere, Final Cut, CapCut' },
  cube65: { label: '.cube 65', size: 65, desc: 'Highest-precision .cube' },
  strip16: { label: 'PNG 256×16', size: 16, layout: 'strip', desc: '16³ horizontal strip' },
  strip32: { label: 'PNG 1024×32', size: 32, layout: 'strip', desc: '32³ horizontal strip' },
  grid64: { label: 'PNG 512×512', size: 64, layout: 'grid', desc: '64³ 8×8 grid' },
};

const ICONS: Record<ExportPreset['icon'], React.ReactNode> = {
  phone: <Smartphone size={16} />, reel: <Clapperboard size={16} />, short: <PlaySquare size={16} />, wide: <MonitorPlay size={16} />,
  uhd: <Tv size={16} />, portrait: <RectangleVertical size={16} />, square: <Square size={16} />, post: <AtSign size={16} />, custom: <SlidersHorizontal size={16} />,
};

const lastPreset = () => localStorage.getItem('qve.export.preset') || 'yt1080';

/** "1:23.5" / "83.5" / "01:02:03" -> seconds (NaN when it isn't a time). */
function parseTime(v: string): number {
  const parts = v.trim().split(':').map((x) => Number(x));
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return NaN;
  return parts.reduce((a, x) => a * 60 + x, 0);
}
const showTime = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};

export function ExportModal() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const selection = useEditor((s) => s.selection);
  const time = useEditor((s) => s.time);
  const stab = useEditor((s) => s.stab);
  const rev = useEditor((s) => s.rev);
  const queued = useQueue((s) => s.items);
  useSmoothMap();
  const waiting = [...pendingStab(project.clips, stab), ...pendingReverse(project.clips, rev), ...pendingSmooth(project.clips)];
  const stabPct = waiting.length ? Math.round((waiting.reduce((a, c) => a + (stab[`${c.media}|${c.stabilize}`]?.progress ?? 0), 0) / waiting.length) * 100) : 100;
  const duration = projectDuration(project);
  const hasEdit = duration > 0;
  const firstName = project.clips.find((c) => c.media)?.media;
  const hasAudio = project.clips.some((c) => c.kind === 'audio' || (c.kind === 'video' && media.find((m) => m.name === c.media)?.hasAudio));
  const [kind, setKind] = useState<Kind>(hasEdit ? 'video' : 'lut');
  const [name, setName] = useState(project.name || (hasEdit ? (firstName ? firstName.replace(/\.[^.]+$/, '') + ' edit' : 'My Edit') : 'My Grade'));
  const [presetId, setPresetId] = useState(lastPreset);
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[3];
  const [format, setFormat] = useState<VideoFormat>('h264');
  const [audioFormat, setAudioFormat] = useState<'mp3' | 'wav'>('mp3');
  const [resolution, setResolution] = useState<'source' | number>('source');
  const [bitrate, setBitrate] = useState<Bitrate>('recommended');
  const [fps, setFps] = useState<number>(0); // 0 = project
  const [audio, setAudio] = useState(true);
  const [rangeMode, setRangeMode] = useState<RangeMode>('all');
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(duration);
  const [chaptersOn, setChaptersOn] = useState(true);
  const [lutFormat, setLutFormat] = useState<LutFormat>('cube33');
  const [savedLut, setSavedLut] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(0);
  const [copied, setCopied] = useState(false);

  const close = () => editor.set({ exportOpen: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const isCustom = preset.id === 'custom';
  const pickPreset = (id: string) => { setPresetId(id); localStorage.setItem('qve.export.preset', id); };
  const mismatch = !isCustom && shapeMismatch(preset, project.canvas);
  const presetAspect = preset.aspect;

  // The selected clips' span, for "Selected clips".
  const selSpan = useMemo(() => {
    const sel = project.clips.filter((c) => selection.includes(c.id));
    if (!sel.length) return null;
    return { from: Math.min(...sel.map((c) => c.start)), to: Math.max(...sel.map(clipEnd)) };
  }, [project.clips, selection]);
  const range = rangeMode === 'all' ? undefined : rangeMode === 'selection' ? selSpan ?? undefined : { from, to };
  const span = exportRange(project, range);
  const rangeBad = rangeMode !== 'all' && span.dur < 0.05;

  const chapters = useMemo(() => chaptersFrom(project.markers, span.from, span.to), [project.markers, span.from, span.to]);
  const chapterText = chaptersText(chapters, span.dur);
  const chapterIssue = chaptersProblem(chapters, span.dur);
  const hasMarkers = project.markers.some((m) => m.t >= span.from && m.t < span.to);

  const videoOpts = (): OutputOptions => {
    if (isCustom) return { name, format, resolution, quality: bitrate === 'low' ? 'standard' : 'high', bitrate, fps: fps || undefined, mute: !audio, range };
    return {
      name, format: preset.format, resolution: 'source', quality: preset.bitrate === 'low' ? 'standard' : 'high', bitrate: preset.bitrate,
      fps: presetFps(preset, project.canvas.fps), mute: !audio, size: presetSize(preset, project.canvas), range,
    };
  };
  const opts = videoOpts();
  const layout = outputLayout(project.canvas, opts);
  const outFps = opts.fps || project.canvas.fps;
  const detail = `${isCustom ? 'Custom' : preset.label} · ${layout.W}×${layout.H}${layout.letterbox ? ' letterboxed' : ''}${range ? ` · ${showTime(span.from)}–${showTime(span.to)}` : ''}`;

  const queueVideo = (andClose: boolean) => {
    if (!hasEdit || rangeBad) return;
    enqueueExport(opts, detail, { chapters: hasMarkers && chaptersOn && opts.format !== 'gif' ? chapterText : undefined });
    if (andClose) close();
    else { setAdded((n) => n + 1); toast(`Added “${name}” to the export queue`); }
  };
  const queueAudio = (andClose: boolean) => {
    if (!hasEdit || rangeBad) return;
    enqueueExport({ name, format: audioFormat, resolution: 'source', quality: 'high', mute: false, range }, `Audio · ${audioFormat.toUpperCase()}${range ? ` · ${showTime(span.from)}–${showTime(span.to)}` : ''}`);
    if (andClose) close();
    else { setAdded((n) => n + 1); toast(`Added “${name}” to the export queue`); }
  };

  const switchCanvas = () => {
    if (!presetAspect) return;
    const short = Math.min(project.canvas.w, project.canvas.h);
    setProject((p) => ({ ...p, canvas: { ...p.canvas, ...canvasFor(presetAspect, short), auto: false } }), 'canvas');
    toast(`Canvas is now ${presetAspect}. Undo with ⌘Z.`);
  };

  const copyChapters = async () => {
    try { await navigator.clipboard.writeText(chapterText); setCopied(true); setTimeout(() => setCopied(false), 1600); }
    catch { toast('Could not copy to the clipboard'); }
  };

  const saveLut = async () => {
    setBusy(true);
    try {
      const { params } = editor.get();
      const f = LUT_FORMATS[lutFormat];
      const lut = bakeGrade(params, params.lut.id ? await loadLut(params.lut.id) : null, f.size);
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

  const activeCount = queued.filter((q) => q.status === 'queued' || q.status === 'running').length;

  const rangeBlock = hasEdit && (
    <div className="field"><span>Part of the timeline</span>
      <Segmented value={rangeMode} onChange={(m) => { setRangeMode(m); if (m === 'custom' && to <= from) { setFrom(0); setTo(duration); } }} options={[
        { value: 'all', label: `Whole edit (${fmtTime(duration)})` },
        { value: 'selection', label: 'Selected clips' },
        { value: 'custom', label: 'Custom range' },
      ]} />
      {rangeMode === 'selection' && !selSpan && <p className="hint inline">Select clips on the timeline first; their span is exported.</p>}
      {rangeMode === 'selection' && selSpan && <p className="hint inline">{showTime(selSpan.from)} – {showTime(selSpan.to)} ({(selSpan.to - selSpan.from).toFixed(1)} s)</p>}
      {rangeMode === 'custom' && (
        <div className="xp-range">
          <TimeField label="From" value={from} max={duration} onChange={setFrom} onPlayhead={() => setFrom(Math.min(time, duration))} />
          <TimeField label="To" value={to} max={duration} onChange={setTo} onPlayhead={() => setTo(Math.min(time, duration))} />
          <span className="dim small num">{Math.max(0, to - from).toFixed(2)} s</span>
        </div>
      )}
    </div>
  );

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={'modal' + (kind === 'video' && hasEdit ? ' xp-wide' : '')}>
        <header>
          <Segmented value={kind} onChange={(k) => { setKind(k); setSavedLut(null); }} options={[{ value: 'video', label: 'Video' }, { value: 'audio', label: 'Audio only' }, { value: 'nle', label: 'Editing app' }, { value: 'lut', label: 'LUT' }]} />
          <button className="icon-btn" onClick={close}><Close /></button>
        </header>

        <label className="field">
          <span>Name</span>
          <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        </label>

        {kind !== 'lut' && !hasEdit && <p className="hint">Add clips to the timeline first.</p>}

        {kind === 'audio' && hasEdit && (
          <>
            <div className="field"><span>Format</span>
              <Segmented value={audioFormat} onChange={setAudioFormat} options={[{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }]} />
            </div>
            {rangeBlock}
            <p className="summary">{fmtTime(span.dur, project.canvas.fps)} · every audible clip mixed, with its volume, fades, speed and effects</p>
            <div className="xp-actions">
              <button className="btn" onClick={() => queueAudio(false)} disabled={!hasAudio || rangeBad}>Add to queue</button>
              <button className="btn primary lg" onClick={() => queueAudio(true)} disabled={!hasAudio || rangeBad}>{hasAudio ? 'Export audio' : 'No audio in this edit'}</button>
            </div>
            <div className="xp-line" data-testid="stems">
              <span className="dim small">Stems: one file per track (dialogue, music, effects…) to mix in another app</span>
              <button className="btn sm" disabled={!hasAudio || rangeBad} onClick={async () => {
                const names = await enqueueStems({ name, format: audioFormat, range });
                toast(names.length ? `Added ${names.length} stem${names.length > 1 ? 's' : ''} to the export queue: ${names.join(', ')}` : 'No track has sound');
                if (names.length) setAdded((n) => n + names.length);
              }}>Export stems</button>
            </div>
          </>
        )}

        {kind === 'nle' && hasEdit && <SendToApp name={name} />}

        {kind === 'video' && hasEdit && (
          <>
            <div className="field"><span>Preset</span>
              <div className="xp-presets">
                {PRESETS.map((p) => (
                  <button key={p.id} className={'xp-preset' + (p.id === preset.id ? ' on' : '')} onClick={() => pickPreset(p.id)} data-preset={p.id}>
                    <span className="xp-ico">{ICONS[p.icon]}</span>
                    <span className="xp-txt"><b>{p.label}</b><span>{p.hint}</span></span>
                  </button>
                ))}
              </div>
            </div>

            {mismatch && (
              <div className="xp-warn">
                <TriangleAlert size={15} />
                <div>
                  <b>This edit is {aspectOf(project.canvas) ?? `${project.canvas.w}×${project.canvas.h}`}; {preset.label} is {presetAspect}.</b>
                  <p>Exporting as is adds black bars around the picture. Or switch the canvas to {presetAspect} and check the framing first.</p>
                  <div className="row">
                    <button className="btn sm" onClick={switchCanvas}>Switch canvas to {presetAspect}</button>
                    <span className="dim small">or keep it letterboxed</span>
                  </div>
                </div>
              </div>
            )}

            {isCustom && (
              <div className="xp-custom">
                <div className="field"><span>Format</span>
                  <Segmented value={format} onChange={setFormat} options={[{ value: 'h264', label: 'MP4 · H.264' }, { value: 'hevc', label: 'MP4 · HEVC' }, { value: 'prores', label: 'MOV · ProRes' }, { value: 'gif', label: 'GIF' }]} />
                </div>
                <div className="field"><span>Transparent / pro</span>
                  <Segmented value={format} onChange={setFormat} options={[{ value: 'prores4444', label: 'MOV · ProRes 4444' }, { value: 'webm', label: 'WebM · VP9' }, { value: 'png', label: 'PNG frames' }]} />
                </div>
                {ALPHA_FORMATS.has(format) && (
                  <p className="hint inline" data-testid="alpha-hint">
                    {project.canvas.bgMode === 'transparent'
                      ? 'Transparent background: kept as an alpha channel, so the video can go over other footage.'
                      : 'Keeps transparency when the canvas background is None (Project settings → Canvas background).'}
                    {format === 'png' ? ' Saved as a folder of numbered frames, with the sound as audio.wav.' : ''}
                  </p>
                )}
                <div className="field"><span>Resolution</span>
                  <Segmented value={resolution} onChange={setResolution} options={format === 'gif'
                    ? [{ value: 720, label: '720p' }, { value: 480, label: '480p' }, { value: 360, label: '360p' }]
                    : [{ value: 'source', label: 'Project' }, { value: 2160, label: '4K' }, { value: 1440, label: '2K' }, { value: 1080, label: '1080p' }, { value: 720, label: '720p' }, { value: 480, label: '480p' }]} />
                </div>
                <div className="field"><span>Frame rate</span>
                  <Segmented value={fps} onChange={setFps} options={[{ value: 0, label: `Project (${project.canvas.fps})` }, ...[24, 25, 30, 50, 60].filter((f) => f !== project.canvas.fps && (format !== 'gif' || f <= 30)).map((f) => ({ value: f, label: String(f) }))]} />
                </div>
                {(format === 'h264' || format === 'hevc' || format === 'webm') && (
                  <div className="field"><span>Bit rate</span>
                    <Segmented value={bitrate} onChange={setBitrate} options={[{ value: 'low', label: 'Smaller file' }, { value: 'recommended', label: 'Recommended' }, { value: 'high', label: 'Best quality' }]} />
                  </div>
                )}
              </div>
            )}

            {rangeBlock}

            {hasAudio && opts.format !== 'gif' && (
              <div className="xp-line">
                <span>Sound</span>
                <Segmented value={audio ? 'on' : 'off'} onChange={(v) => setAudio(v === 'on')} options={[{ value: 'on', label: 'Keep' }, { value: 'off', label: 'Remove' }]} />
              </div>
            )}

            {hasMarkers && opts.format !== 'gif' && (
              <div className="xp-chapters">
                <div className="row space">
                  <div className="row xp-check">
                    <Switch checked={chaptersOn} onChange={setChaptersOn} label="YouTube chapters file" />
                    <span onClick={() => setChaptersOn(!chaptersOn)}>Save YouTube chapters next to the video <span className="dim">(.txt, from your markers)</span></span>
                  </div>
                  <button className="btn ghost sm" onClick={copyChapters} title="Copy for the video description">{copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy chapters</>}</button>
                </div>
                <pre className="xp-chapter-text">{chapterText}</pre>
                {chapterIssue ? <p className="hint inline warn-text">{chapterIssue}</p> : <p className="hint inline">Marker notes become chapter titles. Paste these lines into the video description.</p>}
              </div>
            )}

            <p className="summary">
              {layout.W}×{layout.H}{layout.letterbox ? ` (picture ${layout.iw}×${layout.ih})` : ''} · {fmtTime(span.dur, project.canvas.fps)} · {outFps} fps · {FORMAT_LABEL[opts.format as VideoFormat]}
              {opts.format === 'h264' || opts.format === 'hevc' || opts.format === 'webm' ? ` · ${BITRATE_LABEL[(opts.bitrate ?? 'recommended') as Bitrate]}` : ''}
              {project.clips.some((c) => media.find((m) => m.name === c.media)?.hdr) ? ' · HDR sources exported as SDR' : ''}
            </p>
            {waiting.length > 0 && (
              <div className="stab-status">
                <div className="row space"><span>Waiting for stabilization to finish ({waiting.length} clip{waiting.length > 1 ? 's' : ''})…</span><span className="num">{stabPct}%</span></div>
                <div className="bar"><div style={{ width: `${stabPct}%` }} /></div>
              </div>
            )}
            <div className="xp-actions">
              {activeCount > 0 && <span className="dim small">{activeCount} in the queue{added ? ` · ${added} added now` : ''}</span>}
              <button className="btn" onClick={() => queueVideo(false)} disabled={waiting.length > 0 || rangeBad} title="Queue this and pick another preset or range">Add to queue</button>
              <button className="btn primary lg" onClick={() => queueVideo(true)} disabled={waiting.length > 0 || rangeBad}>Export video</button>
            </div>
            <p className="hint inline xp-foot">Exports render in the background from the edit as it is now, so you can keep working. Progress shows in the top bar.</p>
          </>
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

function TimeField({ label, value, max, onChange, onPlayhead }: { label: string; value: number; max: number; onChange: (t: number) => void; onPlayhead: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const t = parseTime(draft);
    if (Number.isFinite(t)) onChange(Math.max(0, Math.min(max, t)));
    setDraft(null);
  };
  return (
    <label className="xp-time">
      <span>{label}</span>
      <input className="text-input num" value={draft ?? showTime(value)} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); }} />
      <button className="btn ghost sm" onClick={(e) => { e.preventDefault(); onPlayhead(); }} title="Use the playhead position">Playhead</button>
    </label>
  );
}

/** "Send to your editing app": the timeline as FCPXML / Premiere XML, linked to the original files. */
function SendToApp({ name }: { name: string }) {
  const [format, setFormat] = useState<NleFormat>('fcpxml');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Awaited<ReturnType<typeof sendToEditingApp>> | null>(null);
  const f = NLE_FORMATS.find((x) => x.value === format)!;
  const go = async () => {
    setBusy(true);
    try { setDone(await sendToEditingApp(format, name)); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="field"><span>Format</span>
        <Segmented value={format} onChange={(v) => { setFormat(v); setDone(null); }} options={NLE_FORMATS.map((x) => ({ value: x.value, label: x.label }))} />
      </div>
      <p className="hint">For {f.apps}. The timeline opens there with your cuts, tracks, timing and clip volume, linked to the original media files.</p>
      {done && (
        <div className="xp-nle-done" data-testid="nle-done">
          <div className="row space"><b>Saved {done.file}</b><button className="btn ghost sm" onClick={() => api.reveal('exports', done.file).catch(() => {})}>Show in Finder</button></div>
          <span className="dim small">{done.report.clips} clips on {done.report.tracks} track{done.report.tracks === 1 ? '' : 's'}{done.report.skipped.length ? ` · not included: ${done.report.skipped.join(', ')}` : ''}</span>
          <ul>{done.report.notes.map((n) => <li key={n} className="dim small">{n}</li>)}</ul>
          <span className="dim small">In {format === 'fcpxml' ? 'Final Cut Pro: File › Import › XML. In DaVinci Resolve: File › Import › Timeline.' : 'Premiere Pro: File › Import. In DaVinci Resolve: File › Import › Timeline.'}</span>
        </div>
      )}
      <div className="xp-actions">
        <button className="btn primary lg" onClick={go} disabled={busy} data-testid="nle-save">{busy ? 'Saving…' : `Save ${f.ext} file`}</button>
      </div>
    </>
  );
}
