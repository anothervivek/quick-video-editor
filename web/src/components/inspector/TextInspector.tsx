import { useEffect, useMemo, useRef, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import {
  AlignCenter, AlignLeft, AlignRight, AudioLines, Bold, CaseLower, CaseSensitive, CaseUpper, Italic, Loader2, Play, Plus, Square, Trash2, Underline,
} from 'lucide-react';
import { updateText } from '../../lib/actions';
import { setProject, toast, useEditor } from '../../lib/editor';
import { Clip, TextStyle, clipDur } from '../../lib/project';
import { LOOK_GROUPS, TEXT_LOOKS, TextLook, applyLook, copyLook, lookStyle } from '../../lib/text-styles';
import {
  DEFAULT_RATE, Voice, isCharacterVoice, languages, voiceLabel, langBase, loadPrefs, pickVoice, previewVoice, regionName, savePrefs, speakTextClip, stopPreview, ttsVoices,
  VoiceStatus, deleteVoice, reloadVoices, voiceStatus,
} from '../../lib/tts';
import { Slider, Section, Segmented, Switch, ColorField } from '../Controls';
import { TextThumb, findLooks, lookHint, lookOpts } from '../library/TextPanel';
import { FontPicker } from './FontPicker';
import { VoiceDialog } from './VoiceDialog';
import './TextInspector.css';
import { thisComputer, trashLabel } from '../../lib/platform';

const pct = (v: number) => `${Math.round(v)}%`;

/** '#rrggbb' + alpha (0..100) <-> '#rrggbbaa'. Plain '#rrggbb' shadows are 55% opaque. */
function splitAlpha(hex: string, def = 55): [string, number] {
  const h = (hex || '#000000').slice(0, 9);
  if (h.length === 9) return [h.slice(0, 7), Math.round((parseInt(h.slice(7), 16) / 255) * 100)];
  return [h.slice(0, 7), def];
}
function joinAlpha(rgb: string, a: number, def = 55): string {
  if (Math.round(a) === def) return rgb;
  return rgb + Math.round((Math.min(100, Math.max(0, a)) / 100) * 255).toString(16).padStart(2, '0');
}

/** Karaoke timing spread over the clip, longer words get more time. */
function evenWords(content: string, dur: number) {
  const words = content.match(/\S+/g) ?? [];
  const weight = words.map((w) => 1 + w.length);
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  let t = 0;
  return words.map((_, i) => {
    const t0 = t;
    t += (weight[i] / total) * dur;
    return { t0: Math.round(t0 * 1000) / 1000, t1: Math.round(t * 1000) / 1000 };
  });
}

/** Text settings for a selected text clip. */
export function TextInspector({ clip }: { clip: Clip }) {
  const t = clip.text!;
  const set = (patch: Partial<TextStyle>) => updateText(clip.id, patch);
  const siblings = useEditor((s) => s.project.clips.filter((c) => c.track === clip.track && c.kind === 'text' && c.id !== clip.id).length);

  const restyle = (look: TextLook) => {
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => (c.id === clip.id && c.text ? { ...c, text: applyLook(c.text, look), anim: look.anim ?? c.anim } : c)),
    }));
  };
  const applyToTrack = () => {
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => (c.track === clip.track && c.kind === 'text' && c.text && c.id !== clip.id ? { ...c, text: copyLook(t, c.text) } : c)),
    }));
    toast(`Styled ${siblings} more text clip${siblings === 1 ? '' : 's'} on this track`);
  };

  const [group, setGroup] = useState('all');
  const grad = t.gradient, line2 = t.outline2 ?? { width: 0, color: '#ffffff' };
  const depth = t.depth ?? { size: 14, color: '#111111', angle: 45 }, border = t.bgLine ?? { width: 0, color: '#ffffff' };
  const [shadowRGB, shadowA] = splitAlpha(t.shadowColor);
  const caps = t.caps ?? 'none';

  return (
    <>
      <Section title="Styles">
        <select className="select" value={group} onChange={(e) => setGroup(e.target.value)} title="Kind of style">
          <option value="all">All {TEXT_LOOKS.length} styles</option>
          {LOOK_GROUPS.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <div className="look-strip" key={group}>
          {findLooks('', group).map((l) => (
            <button key={l.id} className={'look-chip' + (t.preset === l.id ? ' on' : '')} title={lookHint(l)} onClick={() => restyle(l)}>
              <TextThumb id={l.id} style={lookStyle(l)} w={84} h={48} opts={lookOpts(l)} />
            </button>
          ))}
        </div>
        {siblings > 0 && (
          <button className="btn sm full" onClick={applyToTrack} title="Copy this look (not the words) to every text clip on this track">
            Apply this style to all {siblings + 1} texts on the track
          </button>
        )}
      </Section>

      <Section title="Text">
        <textarea id="text-content" className="text-area" value={t.content} rows={Math.min(6, Math.max(2, t.content.split('\n').length))} onChange={(e) => set({ content: e.target.value })} />
        <FontPicker value={t.font} onChange={(font) => set({ font })} />
        <div className="text-tools">
          <div className="text-toolgroup">
            <button className={'icon-btn' + (t.bold ? ' on' : '')} onClick={() => set({ bold: !t.bold })} title="Bold"><Bold size={15} /></button>
            <button className={'icon-btn' + (t.italic ? ' on' : '')} onClick={() => set({ italic: !t.italic })} title="Italic"><Italic size={15} /></button>
            <button className={'icon-btn' + (t.underline ? ' on' : '')} onClick={() => set({ underline: !t.underline })} title="Underline"><Underline size={15} /></button>
          </div>
          <div className="text-toolgroup">
            <button className={'icon-btn' + (caps === 'none' ? ' on' : '')} onClick={() => set({ caps: 'none' })} title="As typed"><CaseSensitive size={16} /></button>
            <button className={'icon-btn' + (caps === 'upper' ? ' on' : '')} onClick={() => set({ caps: 'upper' })} title="ALL CAPS"><CaseUpper size={16} /></button>
            <button className={'icon-btn' + (caps === 'lower' ? ' on' : '')} onClick={() => set({ caps: 'lower' })} title="lower case"><CaseLower size={16} /></button>
          </div>
          <div className="text-toolgroup">
            <button className={'icon-btn' + (t.align === 'left' ? ' on' : '')} onClick={() => set({ align: 'left' })} title="Align left"><AlignLeft size={15} /></button>
            <button className={'icon-btn' + (t.align === 'center' ? ' on' : '')} onClick={() => set({ align: 'center' })} title="Center"><AlignCenter size={15} /></button>
            <button className={'icon-btn' + (t.align === 'right' ? ' on' : '')} onClick={() => set({ align: 'right' })} title="Align right"><AlignRight size={15} /></button>
          </div>
        </div>
        <Slider label="Size" value={t.size} min={8} max={400} defaultValue={72} onChange={(v) => set({ size: v })} format={(v) => `${Math.round(v)} px`} />
        <ColorField label="Color" value={t.color} onChange={(color) => set({ color })} />
        <Slider label="Opacity" value={t.opacity} min={0} max={100} defaultValue={100} onChange={(v) => set({ opacity: v })} format={pct} />
      </Section>

      <Section title="Gradient" defaultOpen={!!grad} right={<Switch label="Gradient" checked={!!grad} onChange={(on) => set({ gradient: on ? { color: '#ff3d81', angle: 90 } : undefined })} />}>
        <ColorField label="Second color" value={grad?.color ?? '#ff3d81'} onChange={(color) => set({ gradient: { angle: grad?.angle ?? 90, color } })} />
        <Slider label="Direction" value={grad?.angle ?? 90} min={-180} max={180} defaultValue={90} onChange={(angle) => set({ gradient: { color: grad?.color ?? '#ff3d81', angle } })} format={(v) => `${Math.round(v)}°`} />
      </Section>

      <Section title="Spacing" defaultOpen={false} dirty={t.spacing !== 0 || t.lineHeight !== 122} onReset={() => set({ spacing: 0, lineHeight: 122 })}>
        <Slider label="Letter spacing" value={t.spacing} min={-10} max={80} defaultValue={0} onChange={(v) => set({ spacing: v })} format={pct} />
        <Slider label="Line height" value={t.lineHeight} min={70} max={250} defaultValue={122} onChange={(v) => set({ lineHeight: v })} format={pct} />
      </Section>

      <Section title="Outline" defaultOpen={t.stroke > 0} right={<Switch label="Outline" checked={t.stroke > 0} onChange={(on) => set({ stroke: on ? 4 : 0 })} />}>
        <Slider label="Width" value={t.stroke} min={0} max={24} step={0.5} defaultValue={0} onChange={(v) => set({ stroke: v })} format={(v) => `${v.toFixed(1)} px`} />
        <ColorField label="Outline color" value={t.strokeColor} onChange={(strokeColor) => set({ strokeColor, stroke: t.stroke || 4 })} />
        <Slider label="Second outline" value={line2.width} min={0} max={24} step={0.5} defaultValue={0} onChange={(width) => set({ outline2: width ? { ...line2, width } : undefined })} format={(v) => (v ? `${v.toFixed(1)} px` : 'Off')} />
        {line2.width > 0 && <ColorField label="Its color" value={line2.color} onChange={(color) => set({ outline2: { ...line2, color } })} />}
      </Section>

      <Section title="3D" defaultOpen={!!t.depth} right={<Switch label="3D letters" checked={!!t.depth} onChange={(on) => set({ depth: on ? depth : undefined })} />}>
        <Slider label="Depth" value={depth.size} min={0} max={60} defaultValue={14} onChange={(size) => set({ depth: { ...depth, size } })} format={pct} />
        <Slider label="Direction" value={depth.angle} min={-180} max={180} defaultValue={45} onChange={(angle) => set({ depth: { ...depth, angle } })} format={(v) => `${Math.round(v)}°`} />
        <ColorField label="Side color" value={depth.color} onChange={(color) => set({ depth: { ...depth, color } })} />
      </Section>

      <Section title="Background" defaultOpen={t.background} right={<Switch label="Background" checked={t.background} onChange={(background) => set({ background })} />}>
        <ColorField label="Box color" value={t.bgColor} onChange={(bgColor) => set({ bgColor, background: true })} />
        <Slider label="Opacity" value={t.bgOpacity} min={0} max={100} defaultValue={60} onChange={(v) => set({ bgOpacity: v, background: true })} format={pct} />
        <Slider label="Corner radius" value={t.bgRadius} min={0} max={100} defaultValue={22} onChange={(v) => set({ bgRadius: v, background: true })} format={pct} />
        <Slider label="Padding" value={t.bgPad} min={0} max={150} defaultValue={38} onChange={(v) => set({ bgPad: v, background: true })} format={pct} />
        <Segmented value={t.bgMode ?? 'block'} onChange={(m) => set({ bgMode: m === 'lines' ? 'lines' : undefined, background: true })} options={[{ value: 'block', label: 'One box' }, { value: 'lines', label: 'Box per line' }]} />
        <Slider label="Border" value={border.width} min={0} max={24} step={0.5} defaultValue={0} onChange={(width) => set({ bgLine: width ? { ...border, width } : undefined, background: true })} format={(v) => (v ? `${v.toFixed(1)} px` : 'Off')} />
        {border.width > 0 && <ColorField label="Border color" value={border.color} onChange={(color) => set({ bgLine: { ...border, color } })} />}
      </Section>

      <Section title="Shadow" defaultOpen={false} right={<Switch label="Shadow" checked={t.shadow} onChange={(shadow) => set({ shadow })} />}>
        {t.background && <p className="hint">The shadow shows when the background box is off.</p>}
        <ColorField label="Shadow color" value={shadowRGB} onChange={(c) => set({ shadowColor: joinAlpha(c, shadowA), shadow: true })} />
        <Slider label="Opacity" value={shadowA} min={0} max={100} defaultValue={55} onChange={(v) => set({ shadowColor: joinAlpha(shadowRGB, v), shadow: true })} format={pct} />
        <Slider label="Blur" value={t.shadowBlur} min={0} max={100} defaultValue={12} onChange={(v) => set({ shadowBlur: v, shadow: true })} format={pct} />
        <Slider label="Distance" value={t.shadowDist} min={0} max={60} defaultValue={4} onChange={(v) => set({ shadowDist: v, shadow: true })} format={pct} />
        <Slider label="Angle" value={t.shadowAngle} min={-180} max={180} defaultValue={90} onChange={(v) => set({ shadowAngle: v, shadow: true })} format={(v) => `${Math.round(v)}°`} />
      </Section>

      <Section title="Glow" defaultOpen={t.glow > 0} right={<Switch label="Glow" checked={t.glow > 0} onChange={(on) => set({ glow: on ? 50 : 0 })} />}>
        <Slider label="Amount" value={t.glow} min={0} max={100} defaultValue={0} onChange={(v) => set({ glow: v })} format={pct} />
        <ColorField label="Glow color" value={t.glowColor} onChange={(glowColor) => set({ glowColor, glow: t.glow || 50 })} />
      </Section>

      <Section title="Curve" defaultOpen={t.curve !== 0} dirty={t.curve !== 0} onReset={() => set({ curve: 0 })}>
        <Slider label="Bend" value={t.curve} min={-100} max={100} defaultValue={0} onChange={(v) => set({ curve: v })} format={(v) => (v === 0 ? 'Straight' : v > 0 ? `Arch ${Math.round(v)}` : `Smile ${Math.round(-v)}`)} />
      </Section>

      <HighlightSection clip={clip} />
      <SpeechSection clip={clip} />
    </>
  );
}

// ---------------------------------------------------------------- karaoke

function HighlightSection({ clip }: { clip: Clip }) {
  const t = clip.text!;
  const hl = t.highlight;
  const words = (t.content.match(/\S+/g) ?? []).length;
  const timed = hl?.words?.length ?? 0;
  const set = (highlight: TextStyle['highlight']) => updateText(clip.id, { highlight });
  const spread = () => evenWords(t.content, clipDur(clip));
  return (
    <Section
      title="Word highlight"
      defaultOpen={!!hl}
      right={<Switch label="Word highlight" checked={!!hl} onChange={(on) => set(on ? { color: '#ffd60a', words: hl?.words?.length ? hl.words : spread() } : undefined)} />}
    >
      <p className="hint">Lights up each word as it is spoken, karaoke style.{hl && timed !== words ? ` ${timed} timed words for ${words} words of text.` : ''}</p>
      {hl && (
        <>
          <ColorField label="Spoken word color" value={hl.color} onChange={(color) => set({ ...hl, color })} />
          <button className="btn sm full" onClick={() => set({ ...hl, words: spread() })} title="Give every word an even share of the clip, longer words a little more">Time words evenly across the clip</button>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- text to speech

function SpeechSection({ clip }: { clip: Clip }) {
  return (
    <Section title="Text to speech" defaultOpen={false}>
      <SpeechBody clip={clip} />
    </Section>
  );
}

function SpeechBody({ clip }: { clip: Clip }) {
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState(loadPrefs);
  const [busy, setBusy] = useState(false);
  useBusyTask(busy && 'Making the voiceover');
  const [playing, setPlaying] = useState(false);
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const stop = useRef<AbortController | null>(null);
  const working = busy || playing;
  // How far the model or the speech is, while one of our voices works.
  useEffect(() => {
    const look = () => voiceStatus().then(setStatus).catch(() => {});
    look();
    if (!working) return;
    const t = setInterval(look, 500);
    return () => clearInterval(t);
  }, [working]);
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => {
    ttsVoices().then(setVoices).catch((e) => setError((e as Error).message));
    return () => stopPreview();
  }, []);
  const langs = useMemo(() => (voices ? languages(voices) : []), [voices]);
  const lang = langs.some((l) => l.value === prefs.lang) ? prefs.lang : langs.find((l) => l.value === 'en')?.value ?? langs[0]?.value ?? 'en';
  const inLang = useMemo(() => (voices ?? []).filter((v) => langBase(v.lang) === lang), [voices, lang]);
  const voice = voices ? pickVoice(voices, lang, prefs.voice) : undefined;
  const update = (patch: Partial<typeof prefs>) => { const next = { ...prefs, ...patch }; setPrefs(next); savePrefs(next); };

  if (error) return <p className="hint">Speech isn't available: {error}</p>;
  if (!voices) return <p className="hint row"><Loader2 size={13} className="spin" /> Loading voices…</p>;

  const preview = async () => {
    if (!voice) return;
    if (playing) { stop.current?.abort(); stopPreview(); setPlaying(false); return; }
    stop.current = new AbortController();
    setPlaying(true);
    try {
      const audio = await previewVoice(voice, prefs.rate, clip.text?.content, stop.current.signal);
      audio.onended = () => setPlaying(false);
      audio.onpause = () => setPlaying(false);
    } catch (e) {
      setPlaying(false);
      if ((e as Error).name !== 'AbortError') toast((e as Error).message);
    }
  };
  const generate = async () => {
    if (!voice) return;
    stop.current = new AbortController();
    setBusy(true);
    try { await speakTextClip(clip.id, voice.id, prefs.rate, prefs.fit, stop.current.signal); }
    catch (e) { if ((e as Error).name !== 'AbortError') toast((e as Error).message); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!voice || !confirm(`Move the voice “${voice.name}” to the ${trashLabel}? Speech already made with it stays.`)) return;
    try { await deleteVoice(voice.id); setVoices(await reloadVoices()); } catch (e) { toast((e as Error).message); }
  };
  const made = (id: string) => { reloadVoices().then(setVoices).catch(() => {}); update({ lang: 'en', voice: id }); };
  const downloading = working && voice?.group && status?.state === 'download';
  const needs = voice?.group && status && !status.ready[voice.group] ? (voice.group === 'own' ? '720 MB' : '262 MB') : null;
  const option = (v: Voice) => <option key={v.id} value={v.id}>{voiceLabel(v)}{v.note ? ` · ${v.note}` : !v.group && regionName(v.lang) ? ` · ${regionName(v.lang)}` : ''}</option>;
  const groups: [string, Voice[]][] = [
    ['My voices', inLang.filter((v) => v.group === 'own')], ['Natural voices', inLang.filter((v) => v.group === 'natural')],
    [`From ${thisComputer}`, inLang.filter((v) => !v.group && !isCharacterVoice(v))], ['Character voices', inLang.filter((v) => !v.group && isCharacterVoice(v))],
  ];

  return (
    <div className="tts">
      {adding && <VoiceDialog onClose={() => setAdding(false)} onMade={made} />}
      <div className="tts-row">
        <label className="tts-label">Language</label>
        <select className="select" value={lang} onChange={(e) => update({ lang: e.target.value })}>
          {langs.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
      </div>
      <div className="tts-row">
        <label className="tts-label">Voice</label>
        <select className="select" value={voice?.id ?? ''} onChange={(e) => update({ voice: e.target.value })}>
          {groups.map(([label, list]) => (list.length ? <optgroup key={label} label={label}>{list.map(option)}</optgroup> : null))}
        </select>
        <button className={'icon-btn' + (playing ? ' on' : '')} onClick={preview} title={playing ? 'Stop' : 'Listen to this voice reading your text'}>
          {playing ? <Square size={13} /> : <Play size={14} />}
        </button>
        {voice?.group === 'own' && <button className="icon-btn" onClick={remove} title={`Move this voice to the ${trashLabel}`}><Trash2 size={13} /></button>}
        <button className="icon-btn" onClick={() => setAdding(true)} title="New voice from a recording"><Plus size={14} /></button>
      </div>
      {needs && !working && <p className="hint">Sounds like a person. Downloads its model the first time ({needs}).</p>}
      <Slider label="Speed" value={prefs.rate} min={80} max={360} step={5} defaultValue={DEFAULT_RATE} onChange={(rate) => update({ rate })} format={(v) => `${(v / DEFAULT_RATE).toFixed(2)}×`} />
      <label className="check"><input type="checkbox" checked={prefs.fit} onChange={(e) => update({ fit: e.target.checked })} /><span>Match the text's length to the speech</span></label>
      <button className="btn primary full" disabled={busy || !voice || !clip.text?.content.trim()} onClick={generate}>
        {busy ? <><Loader2 size={14} className="spin" /> {downloading ? `Downloading the voice… ${Math.round(status!.progress * 100)}%` : voice?.group && status?.state === 'speak' && status.progress > 0 ? `Speaking… ${Math.round(status.progress * 100)}%` : 'Generating…'}</> : <><AudioLines size={14} /> Generate speech</>}
      </button>
      {playing && downloading && <p className="hint">Downloading the voice… {Math.round(status!.progress * 100)}%</p>}
      {busy && voice?.group && <button className="btn full" onClick={() => stop.current?.abort()}>Cancel</button>}
      <p className="hint">Adds the voice-over on an audio track at this text's start. Voices run on {thisComputer}.</p>
    </div>
  );
}
