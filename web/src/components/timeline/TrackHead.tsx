import { Film, GripVertical, Lock, LockOpen, Music, Sparkles, Type } from 'lucide-react';
import { toggleTrackLock, renameTrack } from '../../lib/track-tools';
import { closeGaps, deleteTrack, moveTrack, updateTrack } from '../../lib/actions';
import { Track } from '../../lib/project';
import { ChevDown, ChevUp, Eye, EyeOff, Gap, Mute, Trash, Volume } from '../Icons';
import '../audio/audio.css';
import './Timeline.css';

const ICONS = { media: Film, text: Type, audio: Music, effect: Sparkles };
const KIND = { media: 'Video and overlays', text: 'Text', audio: 'Audio', effect: 'Effects: apply to everything below' };

export function TrackHead({ track, first, last, main, onGrip, onResize }: {
  track: Track; first: boolean; last: boolean; main: boolean;
  /** Drag the grip to reorder tracks; drag the bottom edge to resize (Timeline owns the gestures). */
  onGrip?: (e: React.PointerEvent) => void; onResize?: (e: React.PointerEvent) => void;
}) {
  const Icon = ICONS[track.type];
  return (
    <div className={'tl-head tlx-head ' + track.type + (main ? ' main' : '') + (track.locked ? ' locked' : '')}>
      <span className="tlx-grip" title="Drag to reorder" onPointerDown={onGrip}><GripVertical size={11} strokeWidth={2} /></span>
      <span className="tlx-head-icon" title={main ? 'Main track' : KIND[track.type]}><Icon size={13} strokeWidth={1.8} /></span>
      <input
        className="tl-name"
        value={track.name}
        title="Rename track"
        onChange={(e) => renameTrack(track.id, e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {main && <span className="tlx-main" title="Main track: the magnet keeps its clips together">Main</span>}
      <div className="tl-head-actions">
        <button className={'icon-btn xs tlx-lock' + (track.locked ? ' warn' : '')} onClick={() => toggleTrackLock(track.id)} title={track.locked ? 'Unlock track' : 'Lock track: its clips can\'t be changed'}>
          {track.locked ? <Lock size={12} strokeWidth={2} /> : <LockOpen size={12} strokeWidth={2} />}
        </button>
        {track.type !== 'audio' && (
          <button className={'icon-btn xs' + (track.hidden ? ' warn' : '')} onClick={() => updateTrack(track.id, { hidden: !track.hidden })} title={track.hidden ? 'Show track' : 'Hide track'}>
            {track.hidden ? <EyeOff width={13} height={13} /> : <Eye width={13} height={13} />}
          </button>
        )}
        {(track.type === 'media' || track.type === 'audio') && (
          <button className={'icon-btn xs ax-solo-btn' + (track.solo ? ' on' : '')} onClick={() => updateTrack(track.id, { solo: !track.solo })}
            title={track.solo ? 'Stop soloing this track' : 'Solo: hear only this track (and other soloed ones)'}>S</button>
        )}
        {(track.type === 'media' || track.type === 'audio') && (
          <button className={'icon-btn xs' + (track.muted ? ' warn' : '')} onClick={() => updateTrack(track.id, { muted: !track.muted })} title={track.muted ? 'Unmute track' : 'Mute track'}>
            {track.muted ? <Mute width={13} height={13} /> : <Volume width={13} height={13} />}
          </button>
        )}
        <span className="tl-head-more">
          <button className="icon-btn xs" onClick={() => closeGaps(track.id)} title="Close gaps"><Gap width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => moveTrack(track.id, -1)} disabled={first} title="Move layer up"><ChevUp width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => moveTrack(track.id, 1)} disabled={last} title="Move layer down"><ChevDown width={13} height={13} /></button>
          <button className="icon-btn xs" onClick={() => deleteTrack(track.id)} title="Delete track"><Trash width={13} height={13} /></button>
        </span>
      </div>
      {onResize && <span className="tlx-head-resize" title="Drag to resize · double-click to reset" onPointerDown={onResize} />}
    </div>
  );
}
