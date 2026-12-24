import { Fragment, memo } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { cutOnBeat } from '../../lib/audio/beatgrid';
import { Clip, Project } from '../../lib/project';
import { TRANSITIONS, TRANSITION_CATEGORIES, TransitionDef, transitionById } from '../../lib/transitions';
import { cutsOn, maxTransitionDur, removeTransition, setTransition, setTransitionDur } from '../../lib/timeline-actions';
import { Slider } from '../Controls';
import { Anchor, Popover, anchorOf } from './Popover';
import './Timeline.css';

/** Cut handles and transition markers on one lane. */
export const CutLayer = memo(function CutLayer({ project, track, pps, selectedTransition, dropCut, onOpen, beats }: {
  project: Project; track: string; pps: number; selectedTransition: string | null; dropCut: string | null; beats: number[];
  onOpen: (clipId: string, anchor: Anchor) => void;
}) {
  const cuts = cutsOn(project, track);
  return (
    <>
      {cuts.map(({ t, to }) => {
        const tr = to.transition;
        const hot = dropCut === to.id;
        const beat = cutOnBeat(t, project, beats);
        const dot = beat && <i className={'tlx-beat ' + beat} style={{ left: t * pps }} title={beat === 'on' ? 'This cut is on the beat' : 'This cut is off the beat (snap it to a beat tick on the music)'} />;
        if (tr) {
          const def = transitionById(tr.id);
          const w = Math.max(16, tr.dur * pps);
          return (
            <Fragment key={to.id}>{dot}
            <button
              className={'tlx-trans' + (selectedTransition === to.id ? ' on' : '') + (hot ? ' hot' : '')}
              style={{ left: t * pps - w / 2, width: w }}
              title={`${def?.name ?? 'Transition'} · ${tr.dur.toFixed(2)} s · click to change`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => onOpen(to.id, anchorOf(e.currentTarget))}
            >
              <svg viewBox="0 0 20 12" preserveAspectRatio="none"><path d="M1 1L10 6L1 11ZM19 1L10 6L19 11Z" /></svg>
            </button>
            </Fragment>
          );
        }
        return (
          <Fragment key={to.id}>{dot}
          <button
            className={'tlx-cut' + (hot ? ' hot' : '')}
            style={{ left: t * pps }}
            title="Add a transition"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => onOpen(to.id, anchorOf(e.currentTarget))}
          ><Plus size={11} strokeWidth={2.6} /></button>
          </Fragment>
        );
      })}
    </>
  );
});

// Small looping previews (CSS) by transition id; unknown ids fall back to their category.
const PREVIEW: Record<string, string> = {
  dissolve: 'fade', blur: 'blur', 'fade-black': 'black', 'fade-white': 'white', flash: 'white',
  'push-left': 'push-l', 'push-right': 'push-r', 'push-up': 'push-u', 'slide-over': 'slide', whip: 'whip',
  'wipe-left': 'wipe-l', 'wipe-right': 'wipe-r', 'wipe-down': 'wipe-d', diagonal: 'wipe-diag',
  circle: 'iris', 'circle-close': 'iris-close', blinds: 'blinds', pixel: 'pixel', glitch: 'glitch',
  'zoom-in': 'zoom-in', 'zoom-out': 'zoom-out', spin: 'spin',
};
const BY_CATEGORY: Record<TransitionDef['category'], string> = {
  Basic: 'fade', Slide: 'push-l', Wipe: 'wipe-l', Zoom: 'zoom-in', Light: 'white', Glitch: 'glitch', Shape: 'iris',
};

export function TransitionPreview({ def }: { def: TransitionDef }) {
  return (
    <span className={'tlx-tp-prev k-' + (PREVIEW[def.id] ?? BY_CATEGORY[def.category] ?? 'fade')}>
      <i className="a" /><i className="b" />
    </span>
  );
}

/** Quick picker for the transition into clip `clipId`. */
export function TransitionPicker({ clipId, anchor, onClose }: { clipId: string; anchor: Anchor; onClose: () => void }) {
  const project = useEditor((s) => s.project);
  const clip: Clip | undefined = project.clips.find((c) => c.id === clipId);
  if (!clip) return null;
  const max = maxTransitionDur(project, clip);
  const current = clip.transition;
  return (
    <Popover anchor={anchor} onClose={onClose} className="tlx-tp">
      <header className="tlx-pop-head">
        <b>Transition</b>
        {current && <span className="dim">{transitionById(current.id)?.name}</span>}
      </header>
      <div className="tlx-tp-body">
        {TRANSITION_CATEGORIES.map((cat) => (
          <section key={cat}>
            <h4>{cat}</h4>
            <div className="tlx-tp-grid">
              {TRANSITIONS.filter((t) => t.category === cat).map((t) => (
                <button key={t.id} className={'tlx-tp-item' + (current?.id === t.id ? ' on' : '')} onClick={() => setTransition(clipId, t.id)} title={t.name}>
                  <TransitionPreview def={t} />
                  <span>{t.name}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      {current && (
        <footer className="tlx-tp-foot">
          <div className="tlx-tp-dur">
            <Slider label="Duration" value={current.dur} min={0.1} max={Math.max(0.1, max)} step={0.05} defaultValue={Math.min(0.5, max)}
              format={(v) => `${v.toFixed(2)} s`} onChange={(v) => setTransitionDur(clipId, v)} />
          </div>
          <button className="tlx-btn danger" onClick={() => { removeTransition(clipId); onClose(); }} title="Remove the transition"><Trash2 size={13} /> Remove</button>
        </footer>
      )}
    </Popover>
  );
}
