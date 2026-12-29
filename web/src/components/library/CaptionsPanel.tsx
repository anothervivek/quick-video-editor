import { ReactNode, useEffect, useRef, useState } from 'react';
import { useBusyTask } from '../../lib/busy';

const BUSY_LABEL: Record<string, string> = { captions: 'Making captions', tighten: 'Tightening speech', silence: 'Removing silences', filler: 'Cutting filler words', scenes: 'Finding scene changes', beats: 'Marking beats' };
import { AudioLines, Download, Eraser, FileUp, Film, ListChecks, Scissors, Sparkles, Trash2, UserRound, Wand2, X } from 'lucide-react';
import { PanelHead } from './PanelHead';
import { Segmented, Slider, Switch } from '../Controls';
import { toast, useEditor } from '../../lib/editor';
import { TextThumb } from './TextPanel';
import {
  CAPTION_POSITIONS, CAPTION_STYLES, CAPTION_TRACK, CaptionOptions, CaptionPosition, DEFAULT_CAPTION_OPTIONS, LANGUAGES, captionText,
  clearCaptions, downloadSrt, generateCaptions, importSrt, removeFillerWordsFromCaptions, restyleCaptions, selectCaptions,
} from '../../lib/ai/captions';
import { BEAT_NOTE, DEFAULT_SILENCE, clearBeatMarkers, cutFillerWords, markBeats, removeSilences, splitScenes, toggleRemoveBg } from '../../lib/ai/smart';
import { aiApi, ModelStatus } from '../../lib/ai/api';
import { TIGHTEN_LEVELS, tightenSpeech } from '../../lib/transcript/transcript';
import './CaptionsPanel.css';
import { thisComputer } from '../../lib/platform';

const OPTS_KEY = 'qve.captions';

function loadOpts(): CaptionOptions {
  try { return { ...DEFAULT_CAPTION_OPTIONS, ...JSON.parse(localStorage.getItem(OPTS_KEY) || '{}') }; }
  catch { return DEFAULT_CAPTION_OPTIONS; }
}

/** Number of caption clips (stable primitive for the store selector). */
const useCaptionCount = () => useEditor((s) => {
  const ids = s.project.tracks.filter((t) => t.type === 'text' && t.name === CAPTION_TRACK).map((t) => t.id);
  return ids.length ? s.project.clips.filter((c) => ids.includes(c.track)).length : 0;
});

interface Busy { what: string; progress: number | null; label: string }

/** Captions library: speech to text, SRT, and the smart (AI) tools. */
export function CaptionsPanel() {
  const [opts, setOpts] = useState<CaptionOptions>(loadOpts);
  const [busy, setBusy] = useState<Busy | null>(null);
  useBusyTask(busy && (BUSY_LABEL[busy.what] ?? 'Working'), busy?.progress ?? null);
  const [models, setModels] = useState<ModelStatus | null>(null);
  const cancel = useRef<{ canceled: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const count = useCaptionCount();

  useEffect(() => { aiApi.models().then(setModels).catch(() => {}); }, [busy === null]);
  useEffect(() => { localStorage.setItem(OPTS_KEY, JSON.stringify(opts)); }, [opts]);

  const set = (patch: Partial<CaptionOptions>) => {
    const next = { ...opts, ...patch };
    setOpts(next);
    // Restyle captions that are already on the timeline.
    if (count && ('style' in patch || 'highlight' in patch || 'position' in patch || 'size' in patch)) restyleCaptions(next);
  };

  /** Run a tool with a busy state and a toast for the outcome. */
  const run = async (what: string, fn: (progress: (p: number, label: string) => void) => Promise<string | void>) => {
    if (busy) return;
    setBusy({ what, progress: null, label: 'Working…' });
    try {
      const msg = await fn((p, label) => setBusy({ what, progress: p, label }));
      if (msg) toast(msg);
    } catch (err) {
      const m = (err as Error).message;
      if (m !== 'Canceled') toast(m);
    } finally {
      setBusy(null);
      cancel.current = null;
    }
  };

  const generate = () => run('captions', async (progress) => {
    cancel.current = { canceled: false };
    const { count: n, language } = await generateCaptions(opts, progress, cancel.current);
    const lang = LANGUAGES.find((l) => l.value === language)?.label;
    const heard = lang && opts.language === 'auto' ? ` (${lang})` : '';
    if (opts.translate && language && language !== 'en') return `Added ${n} caption${n === 1 ? '' : 's'}, translated from ${lang ?? language} into English`;
    return `Added ${n} caption${n === 1 ? '' : 's'}${heard}`;
  });

  const onSrt = async (file: File | undefined) => {
    if (!file) return;
    try {
      const n = await importSrt(await file.text(), opts);
      toast(`Imported ${n} caption${n === 1 ? '' : 's'}`);
    } catch (err) { toast((err as Error).message); }
  };

  const capBusy = busy?.what === 'captions';
  const needsModel = models && !models.whisper.ready;

  return (
    <>
      <PanelHead title="Captions">
        <button className="icon-btn" title="Import an .srt or .vtt file" onClick={() => fileInput.current?.click()}><FileUp size={15} /></button>
        <input ref={fileInput} type="file" accept=".srt,.vtt,text/plain" hidden onChange={(e) => { onSrt(e.target.files?.[0]); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body cap-panel">
        <div className="cap-card">
          <div className="cap-title"><Wand2 size={15} /> <b>Auto captions</b></div>
          <p className="hint">Turns the speech in your edit into captions, timed to every word. It all runs on {thisComputer}.</p>

          <label className="field">
            <span>Spoken language</span>
            <select className="select" value={opts.language} onChange={(e) => set({ language: e.target.value })}>
              {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </select>
          </label>

          <div className="field">
            <span>Captions in</span>
            <Segmented<'spoken' | 'en'>
              value={opts.translate ? 'en' : 'spoken'}
              options={[{ value: 'spoken', label: 'Spoken language' }, { value: 'en', label: 'English (translate)' }]}
              onChange={(v) => set({ translate: v === 'en' })}
            />
            {opts.translate && <span className="hint inline">Speech in any language becomes English captions. Each line is timed to its phrase.</span>}
          </div>

          <div className="field">
            <span>Look</span>
            <div className="cap-styles">
              {CAPTION_STYLES.map((st) => <StyleCard key={st.id} id={st.id} on={opts.style === st.id} highlight={opts.highlight} onClick={() => set({ style: st.id })} />)}
            </div>
          </div>

          <div className="field">
            <span>Position</span>
            <Segmented<CaptionPosition> value={opts.position} options={CAPTION_POSITIONS} onChange={(position) => set({ position })} />
          </div>
          <Slider label="Text size" value={opts.size} min={60} max={160} defaultValue={100} onChange={(v) => set({ size: Math.round(v) })} format={(v) => `${Math.round(v)}%`} />

          <SwitchRow label="Highlight each word as it's spoken" checked={opts.highlight} onChange={(v) => set({ highlight: v })} />
          <SwitchRow label="Leave out filler words (um, uh)" checked={opts.dropFillers} onChange={(v) => set({ dropFillers: v })} />
          <Slider label="Words per line" value={opts.maxWords} min={1} max={12} defaultValue={DEFAULT_CAPTION_OPTIONS.maxWords} onChange={(v) => set({ maxWords: Math.round(v) })} />

          {capBusy ? (
            <div className="progress-block">
              <div className="row space"><span className="dim small">{busy!.label}</span><span className="num dim small">{busy!.progress === null ? '' : `${Math.round(busy!.progress * 100)}%`}</span></div>
              <div className="bar big"><div style={{ width: `${Math.round((busy!.progress ?? 0) * 100)}%` }} /></div>
              <button className="btn sm ghost" onClick={() => { if (cancel.current) cancel.current.canceled = true; }}><X size={12} /> Cancel</button>
            </div>
          ) : (
            <button className="btn primary full lg" disabled={!!busy} onClick={generate}>
              <Sparkles size={14} /> {count ? 'Generate again' : 'Generate captions'}
            </button>
          )}
          {needsModel && !capBusy && (
            <p className="hint inline">The first time, the speech model (Whisper, about {Math.round(models!.whisper.bytes / 1e6)} MB) is downloaded once. Your videos never leave {thisComputer}.</p>
          )}
        </div>

        {count > 0 && (
          <div className="cap-card">
            <div className="row space">
              <span><b>{count}</b> <span className="dim">caption{count === 1 ? '' : 's'} on the “{CAPTION_TRACK}” track</span></span>
            </div>
            <div className="cap-actions">
              <button className="btn sm" onClick={selectCaptions} title="Select every caption to edit them together"><ListChecks size={13} /> Select all</button>
              <button className="btn sm" onClick={() => downloadSrt()} title="Save the captions as an .srt file"><Download size={13} /> Export SRT</button>
              <button className="btn sm" onClick={() => { const n = removeFillerWordsFromCaptions(true); toast(n ? `Removed ${n} filler word${n === 1 ? '' : 's'}` : 'No filler words found'); }} title="Remove um, uh, like… from the caption text"><Eraser size={13} /> Remove fillers</button>
              <button className="btn sm" onClick={clearCaptions} title="Delete all captions"><Trash2 size={13} /> Clear</button>
            </div>
          </div>
        )}
        {count === 0 && (
          <button className="btn full" onClick={() => fileInput.current?.click()}><FileUp size={13} /> Import SRT file</button>
        )}

        <SmartTools busy={busy} run={run} language={opts.language} />
      </div>
    </>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="cap-switch" onClick={() => onChange(!checked)}>
      <span>{label}</span>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

const MODE_HINT: Record<string, string> = { color: 'spoken word changes color', box: 'box behind the spoken word', pop: 'spoken word grows', fill: 'words fill in as they are said', dim: 'upcoming words faded' };

/** A look drawn by the real text renderer, second word "spoken". */
function StyleCard({ id, on, highlight, onClick }: { id: string; on: boolean; highlight: boolean; onClick: () => void }) {
  const st = CAPTION_STYLES.find((s) => s.id === id)!;
  const text = captionText(st, { size: 100 }, 'Say it loud');
  if (highlight) text.highlight = { color: st.highlight, words: [{ t0: 0, t1: 1 }, { t0: 1, t1: 2 }, { t0: 2, t1: 3 }], ...(st.mode && st.mode !== 'color' ? { mode: st.mode } : {}), ...(st.hlText ? { textColor: st.hlText } : {}) };
  return (
    <button className={'cap-style' + (on ? ' on' : '')} onClick={onClick} title={`${st.label}${highlight ? ' · ' + MODE_HINT[st.mode ?? 'color'] : ''}`}>
      <span className="cap-style-sample">
        <TextThumb id={'cap:' + id + (highlight ? ':hl' : '')} style={text} w={92} h={40} opts={highlight ? { activeWord: 1 } : undefined} />
      </span>
      <span className="cap-style-label">{st.label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- smart tools

type Run = (what: string, fn: (progress: (p: number, label: string) => void) => Promise<string | void>) => Promise<void>;

function Tool({ icon, title, hint, children, open, onToggle }: { icon: ReactNode; title: string; hint: string; children: ReactNode; open: boolean; onToggle: () => void }) {
  return (
    <div className={'smart-tool' + (open ? ' open' : '')}>
      <button className="smart-tool-head" onClick={onToggle}>
        <span className="smart-icon">{icon}</span>
        <span className="smart-text"><b>{title}</b><span>{hint}</span></span>
        <span className={'chev' + (open ? ' open' : '')}>›</span>
      </button>
      {open && <div className="smart-tool-body">{children}</div>}
    </div>
  );
}

function SmartTools({ busy, run, language }: { busy: Busy | null; run: Run; language: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [noise, setNoise] = useState(DEFAULT_SILENCE.noise);
  const [silenceMode, setSilenceMode] = useState<'words' | 'pauses'>('words');
  const [tighten, setTighten] = useState<number>(0.15);
  const [minLen, setMinLen] = useState(DEFAULT_SILENCE.min);
  const [softFillers, setSoftFillers] = useState(false);
  const [sensitivity, setSensitivity] = useState(70);
  const [every, setEvery] = useState<1 | 2 | 4>(1);
  const selected = useEditor((s) => s.selection.length);
  const beatCount = useEditor((s) => s.project.markers.filter((m) => m.note === BEAT_NOTE).length);
  const toggle = (id: string) => setOpen(open === id ? null : id);
  const working = (what: string) => busy?.what === what;
  const btn = (what: string, label: string, fn: Parameters<Run>[1]) => (
    <button className="btn primary full" disabled={!!busy || !selected} onClick={() => run(what, fn)}>
      {working(what) ? (busy!.progress !== null ? `${busy!.label} ${Math.round(busy!.progress * 100)}%` : 'Working…') : label}
    </button>
  );
  const needSel = !selected && <p className="hint inline">Select a clip on the timeline first.</p>;

  return (
    <div className="smart">
      <h3 className="smart-heading">Smart tools</h3>

      <Tool icon={<UserRound size={16} />} title="Remove background" hint="Cut out the person in a video or photo" open={open === 'bg'} onToggle={() => toggle('bg')}>
        <p className="hint">Finds the person in every frame and hides everything else. Put a background on a track below.</p>
        <button className="btn primary full" disabled={!!busy || !selected} onClick={() => { try { toast(toggleRemoveBg()); } catch (e) { toast((e as Error).message); } }}>Remove or restore background</button>
        {needSel}
      </Tool>

      <Tool icon={<Scissors size={16} />} title="Remove silences" hint="Cut long pauses, or tighten the gaps between words" open={open === 'silence'} onToggle={() => toggle('silence')}>
        <Segmented value={silenceMode} onChange={setSilenceMode} options={[{ value: 'words', label: 'Between words' }, { value: 'pauses', label: 'Long pauses' }]} />
        {silenceMode === 'words' ? (
          <>
            <Segmented value={tighten} onChange={setTighten} options={TIGHTEN_LEVELS.map((l) => ({ value: l.value, label: l.label }))} />
            <p className="hint">Listens to the talking track and trims every gap between words down to {tighten} s. The whole edit follows (ripple), as one undo step.</p>
            <button className="btn primary full" disabled={!!busy} onClick={() => run('tighten', (progress) => tightenSpeech(tighten, progress))}>
              {working('tighten') ? (busy!.progress !== null ? `${busy!.label} ${Math.round(busy!.progress * 100)}%` : 'Working…') : 'Tighten speech'}
            </button>
          </>
        ) : (
          <>
            <Slider label="Quieter than" value={noise} min={-60} max={-20} defaultValue={DEFAULT_SILENCE.noise} format={(v) => `${Math.round(v)} dB`} onChange={setNoise} />
            <Slider label="Pauses longer than" value={minLen} min={0.2} max={3} step={0.1} defaultValue={DEFAULT_SILENCE.min} format={(v) => `${v.toFixed(1)} s`} onChange={setMinLen} />
            {btn('silence', 'Remove silences', () => removeSilences({ noise, min: minLen, pad: DEFAULT_SILENCE.pad }))}
            {needSel}
          </>
        )}
      </Tool>

      <Tool icon={<Eraser size={16} />} title="Cut filler words" hint="Remove um and uh from the clip itself" open={open === 'filler'} onToggle={() => toggle('filler')}>
        <div className="cap-switch" onClick={() => setSoftFillers(!softFillers)}>
          <span>Also “like” and “you know”</span>
          <Switch checked={softFillers} onChange={setSoftFillers} label="Also like and you know" />
        </div>
        {btn('filler', 'Cut filler words', (progress) => cutFillerWords(softFillers, language, progress))}
        {needSel}
      </Tool>

      <Tool icon={<Film size={16} />} title="Split scenes" hint="Cut a video wherever the shot changes" open={open === 'scenes'} onToggle={() => toggle('scenes')}>
        <Slider label="Sensitivity" value={sensitivity} min={10} max={95} defaultValue={70} format={(v) => `${Math.round(v)}%`} onChange={setSensitivity} />
        {btn('scenes', 'Split at scene changes', () => splitScenes(Math.max(0.05, 1 - sensitivity / 100)))}
        {needSel}
      </Tool>

      <Tool icon={<AudioLines size={16} />} title="Beat markers" hint="Mark the beat of a song to cut to the music" open={open === 'beats'} onToggle={() => toggle('beats')}>
        <div className="field">
          <span>Mark</span>
          <Segmented value={every} options={[{ value: 1, label: 'Every beat' }, { value: 2, label: 'Every 2nd' }, { value: 4, label: 'Every 4th' }]} onChange={setEvery} />
        </div>
        {btn('beats', 'Mark beats', () => markBeats({ every, color: '#ffd60a' }))}
        {beatCount > 0 && <button className="btn sm ghost" onClick={clearBeatMarkers}>Clear {beatCount} beat marker{beatCount === 1 ? '' : 's'}</button>}
        {needSel}
      </Tool>
    </div>
  );
}

