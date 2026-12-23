import { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import {
  AudioLines, Check, ChevronRight, Gauge, Link2, ListMusic, Music2, RotateCcw, Scissors, SlidersHorizontal, Sparkles, SquareSplitVertical,
  TrendingDown, TrendingUp, Unlink, Volume2, VolumeX,
} from 'lucide-react';
import { Clip } from '../../lib/project';
import { editor, toast } from '../../lib/editor';
import { AUDIO_PRESETS, ROLES, applyPreset, audioOf, resetAudio, roleOf } from '../../lib/audio/fx';
import { hasSound } from '../../lib/audio/mix';
import {
  detachAudio, linkAudio, normalizeClips, openAudioTools, setFades, setGain, setRole, toggleMute, unlinkAudio,
} from '../../lib/audio/actions';
import { cutToBeats } from '../../lib/audio/beats';
import { markBeats } from '../../lib/ai/smart';
import { Popover, Anchor } from './Popover';
import '../audio/audio.css';
import './Timeline.css';

function Item({ icon, label, onClick, disabled, checked, hint }: { icon?: ReactNode; label: string; onClick: () => void; disabled?: boolean; checked?: boolean; hint?: string }) {
  return (
    <button className="tlx-menu-item" onClick={onClick} disabled={disabled} title={hint}>
      <span className="tlx-menu-icon">{checked ? <Check size={14} /> : icon}</span>
      <span>{label}</span>
      {hint && <span className="ax-menu-hint">{hint}</span>}
    </button>
  );
}

/** A menu row that opens a nested menu beside it on hover. */
export function SubMenu({ icon, label, children, disabled }: { icon: ReactNode; label: string; children: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'right' | 'left'>('right');
  const [shift, setShift] = useState(0);
  const row = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  useLayoutEffect(() => {
    if (!open || !row.current || !sub.current) return;
    const r = row.current.getBoundingClientRect();
    const w = sub.current.offsetWidth, h = sub.current.offsetHeight;
    setSide(r.right + w + 8 > window.innerWidth ? 'left' : 'right');
    setShift(Math.min(0, window.innerHeight - 8 - (r.top - 5 + h)));
  }, [open]);
  const enter = () => { clearTimeout(timer.current); if (!disabled) setOpen(true); };
  const leave = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 180); };
  return (
    <div className="ax-sub" ref={row} onMouseEnter={enter} onMouseLeave={leave}>
      <button className={'tlx-menu-item' + (open ? ' open' : '')} disabled={disabled} onClick={() => setOpen(true)}>
        <span className="tlx-menu-icon">{icon}</span>
        <span>{label}</span>
        <ChevronRight size={13} className="ax-sub-chev" />
      </button>
      {open && (
        <div ref={sub} className={'tlx-pop tlx-menu ax-sub-menu ' + side} style={{ top: -5 + shift }} onMouseEnter={enter}>
          {children}
        </div>
      )}
    </div>
  );
}

/** Clip gain in dB: set it, or change it by an amount. */
export function GainPopover({ anchor, clips, onClose }: { anchor: Anchor; clips: Clip[]; onClose: () => void }) {
  const first = clips[0];
  const [mode, setMode] = useState<'set' | 'adjust'>('set');
  const [text, setText] = useState(String(mode === 'set' ? audioOf(first).gain : 0));
  const apply = () => {
    const n = parseFloat(text.replace(',', '.').replace('−', '-'));
    if (!Number.isFinite(n)) return toast('Type a number of dB, like 3 or -6');
    setGain(clips.map((c) => c.id), n, mode);
    onClose();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} className="ax-gain" placement="point">
      <header className="tlx-pop-head"><b>Audio gain</b><span className="dim">{clips.length > 1 ? `${clips.length} clips` : first.media}</span></header>
      <div className="segmented">
        <button className={mode === 'set' ? 'on' : ''} onClick={() => { setMode('set'); setText(String(audioOf(first).gain)); }}>Set gain to</button>
        <button className={mode === 'adjust' ? 'on' : ''} onClick={() => { setMode('adjust'); setText('0'); }}>Change by</button>
      </div>
      <label className="tlx-field">
        <input className="tlx-input num" autoFocus value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') apply(); if (e.key === 'Escape') onClose(); }} />
        <span className="dim">dB</span>
      </label>
      <div className="chips">
        {[-6, -3, 3, 6].map((v) => <button key={v} onClick={() => { setMode('adjust'); setText(String(v)); }}>{v > 0 ? '+' : ''}{v} dB</button>)}
      </div>
      <p className="tlx-note">Gain is added to the clip volume (−60 to +24 dB). 6 dB is about twice as loud.</p>
      <div className="row space">
        <button className="btn sm ghost" onClick={onClose}>Cancel</button>
        <button className="btn sm primary" onClick={apply}>Apply</button>
      </div>
    </Popover>
  );
}

/** Everything audio, as a submenu of the clip's right-click menu. */
export function AudioSubmenu({ sel, run, onGain }: { sel: Clip[]; run: (fn: () => void) => () => void; onGain: () => void }) {
  const sound = sel.filter(hasSound);
  const ids = sound.map((c) => c.id);
  const one = sound.length === 1 ? sound[0] : null;
  const allMuted = sound.length > 0 && sound.every((c) => audioOf(c).mute);
  const videos = sel.filter((c) => c.kind === 'video');
  const audios = sel.filter((c) => c.kind === 'audio');
  const p = editor.get().project;
  const linked = sel.some((c) => c.linkedTo || p.clips.some((o) => o.linkedTo === c.id && o.kind === 'audio'));
  const canLink = videos.length === 1 && audios.length > 0 && audios.some((a) => a.linkedTo !== videos[0].id);
  const roles = new Set(sound.map(roleOf));
  const musicSel = audios.length === 1 && roleOf(audios[0]) === 'music';
  const beatTarget = musicSel || (audios.length > 0 && videos.length > 0) || (videos.length > 1 && p.clips.some((c) => c.kind === 'audio'));
  const async = (fn: () => Promise<string | void>) => run(() => { fn().then((m) => m && toast(m)).catch((e) => toast((e as Error).message)); });

  return (
    <SubMenu icon={<AudioLines size={14} />} label="Audio" disabled={!sound.length && !beatTarget}>
      <Item icon={<Volume2 size={14} />} label="Audio gain…" onClick={onGain} disabled={!sound.length} />
      <SubMenu icon={<Gauge size={14} />} label="Normalize" disabled={!sound.length}>
        <Item label="Loudness −14 LUFS" hint="Social" onClick={run(() => normalizeClips(ids, 'loudness', -14))} />
        <Item label="Loudness −16 LUFS" hint="Voice" onClick={run(() => normalizeClips(ids, 'loudness', -16))} />
        <Item label="Loudness −23 LUFS" hint="Broadcast" onClick={run(() => normalizeClips(ids, 'loudness', -23))} />
        <hr />
        <Item label="Peaks to −1 dB" onClick={run(() => normalizeClips(ids, 'peak', -1))} />
        <Item label="Peaks to −3 dB" onClick={run(() => normalizeClips(ids, 'peak', -3))} />
      </SubMenu>
      <Item icon={allMuted ? <Volume2 size={14} /> : <VolumeX size={14} />} label={allMuted ? 'Unmute clip' : 'Mute clip'} onClick={run(() => toggleMute(ids))} disabled={!sound.length} />
      <SubMenu icon={<TrendingUp size={14} />} label="Fades" disabled={!sound.length}>
        <Item icon={<TrendingUp size={14} />} label="Fade in 0.5 s" onClick={run(() => setFades(ids, 0.5, null))} />
        <Item icon={<TrendingUp size={14} />} label="Fade in 1 s" onClick={run(() => setFades(ids, 1, null))} />
        <Item icon={<TrendingDown size={14} />} label="Fade out 0.5 s" onClick={run(() => setFades(ids, null, 0.5))} />
        <Item icon={<TrendingDown size={14} />} label="Fade out 1 s" onClick={run(() => setFades(ids, null, 1))} />
        <Item label="Fade in and out 1 s" onClick={run(() => setFades(ids, 1, 1))} />
        <hr />
        <Item label="Remove fades" onClick={run(() => setFades(ids, 0, 0))} />
      </SubMenu>
      <hr />
      <SubMenu icon={<ListMusic size={14} />} label="Sound type" disabled={!sound.length}>
        {ROLES.map((r) => (
          <Item key={r.id} label={r.label} hint={r.hint} checked={roles.size === 1 && roles.has(r.id)} onClick={run(() => setRole(ids, r.id))} />
        ))}
      </SubMenu>
      <SubMenu icon={<Sparkles size={14} />} label="Apply audio preset" disabled={!sound.length}>
        {AUDIO_PRESETS.map((pr: { id: string; name: string; hint: string }) => (
          <Item key={pr.id} label={pr.name} hint={pr.hint} onClick={run(() => applyPreset(ids, pr.id))} />
        ))}
      </SubMenu>
      <Item icon={<SlidersHorizontal size={14} />} label="Open audio tools" onClick={run(() => one && openAudioTools(one.id))} disabled={!one} />
      <hr />
      {videos.length === 1 && (
        <Item icon={<SquareSplitVertical size={14} />} label="Detach audio" hint="Own clip, linked" onClick={async(() => detachAudio(videos[0].id))} disabled={!hasSound(videos[0])} />
      )}
      {canLink && <Item icon={<Link2 size={14} />} label="Link audio to video" onClick={run(() => linkAudio(sel.map((c) => c.id)))} />}
      {linked && <Item icon={<Unlink size={14} />} label="Unlink audio" onClick={run(() => unlinkAudio(sel.map((c) => c.id)))} />}
      {beatTarget && (
        <SubMenu icon={<Scissors size={14} />} label="Cut to the beat">
          <Item label="Every beat" onClick={async(() => cutToBeats(1))} />
          <Item label="Every 2nd beat" onClick={async(() => cutToBeats(2))} />
          <Item label="Every 4th beat" onClick={async(() => cutToBeats(4))} />
        </SubMenu>
      )}
      {musicSel && <Item icon={<Music2 size={14} />} label="Mark beats" onClick={async(() => markBeats({ every: 1, color: '#ffd60a' }))} />}
      <Item icon={<RotateCcw size={14} />} label="Reset audio" onClick={run(() => resetAudio(ids))} disabled={!sound.length} />
    </SubMenu>
  );
}
