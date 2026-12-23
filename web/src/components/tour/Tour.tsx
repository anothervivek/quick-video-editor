import { useEffect, useLayoutEffect, useState } from 'react';
import { editor } from '../../lib/editor';
import { app } from '../../lib/appState';
import { settings, updateSettings } from '../../lib/settings';
import './Tour.css';

interface Step { title: string; body: string; target?: string; place?: 'right' | 'left' | 'top' | 'bottom'; before?: () => void }

const STEPS: Step[] = [
  {
    title: 'Welcome to Quick Video Editor',
    body: 'A quick look around: five stops, under a minute. You can skip it now and open it again from Help → Guided Tour.',
  },
  {
    title: 'Bring in your media',
    body: 'Import videos, photos and music here, or drop files anywhere in the window. Click + on a file to add it to the end of the timeline.',
    target: '.panel.left .btn.primary', place: 'right',
    before: () => editor.set({ leftTab: 'media' }),
  },
  {
    title: 'Everything you can add',
    body: 'Audio, text, stickers, effects, transitions, captions and filters each have a tab. Drag anything onto the timeline.',
    target: '.rail', place: 'right',
  },
  {
    title: 'Build your edit on the timeline',
    body: 'Drag clips to arrange them, pull their edges to trim, and press S to split at the playhead. Right-click a clip for more.',
    target: '.timeline', place: 'top',
  },
  {
    title: 'Fine-tune in the inspector',
    body: 'Select a clip to change its size, speed, color, animation and sound. With nothing selected, this shows the project: canvas shape, frame rate, background.',
    target: '.panel.right', place: 'left',
  },
  {
    title: 'Export when it looks right',
    body: 'One-click presets for vertical, square and widescreen video. Exports run in the background, so you can keep editing.',
    target: '[data-tour="export"]', place: 'bottom',
  },
];

/** Show the tour once, on first run, as soon as the editor is on screen. */
export function maybeStartTour() {
  const go = () => {
    if (settings.get().tourDone || app.get().tourOpen) return true;
    if (app.get().homeOpen) return false;
    app.set({ tourOpen: true });
    return true;
  };
  if (go()) return;
  const unsub = app.subscribe(() => { if (go()) unsub(); });
}

function finish() {
  app.set({ tourOpen: false });
  if (!settings.get().tourDone) updateSettings({ tourDone: true });
}

export function Tour() {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = STEPS[i];

  useLayoutEffect(() => {
    step.before?.();
    const measure = () => {
      const el = step.target ? document.querySelector(step.target) : null;
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    const t = window.setTimeout(measure, 60); // after the tab switch rendered
    window.addEventListener('resize', measure);
    return () => { clearTimeout(t); window.removeEventListener('resize', measure); };
  }, [i]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); finish(); }
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft') { e.stopPropagation(); e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const next = () => (i < STEPS.length - 1 ? setI(i + 1) : finish());
  const pad = 6;
  const W = 320;
  let card: React.CSSProperties = { left: Math.max(12, (window.innerWidth - W) / 2), top: Math.max(12, window.innerHeight / 2 - 120) };
  if (rect) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const clampX = (x: number) => Math.max(12, Math.min(vw - W - 12, x));
    const clampY = (y: number) => Math.max(12, Math.min(vh - 220, y));
    if (step.place === 'right') card = { left: clampX(rect.right + 16), top: clampY(rect.top + Math.min(40, rect.height / 2 - 60)) };
    else if (step.place === 'left') card = { left: clampX(rect.left - W - 16), top: clampY(rect.top + 40) };
    else if (step.place === 'top') card = { left: clampX(rect.left + rect.width / 2 - W / 2), top: Math.max(12, rect.top - 200) };
    else card = { left: clampX(rect.right - W), top: clampY(rect.bottom + 14) };
  }

  return (
    <div className="tour-layer" onPointerDown={(e) => e.stopPropagation()}>
      {rect
        ? <div className="tour-spot" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
        : <div className="tour-dim" />}
      <div className="tour-card" style={{ ...card, width: W }} role="dialog" aria-label={step.title}>
        <div className="tour-count">{i + 1} of {STEPS.length}</div>
        <h3>{step.title}</h3>
        <p>{step.body}</p>
        <div className="tour-dots">{STEPS.map((_, k) => <i key={k} className={k === i ? 'on' : ''} />)}</div>
        <div className="row space">
          <button className="btn ghost sm" onClick={finish}>{i === STEPS.length - 1 ? 'Close' : 'Skip tour'}</button>
          <div className="row">
            {i > 0 && <button className="btn sm" onClick={() => setI(i - 1)}>Back</button>}
            <button className="btn primary sm" onClick={next} autoFocus>{i === 0 ? 'Show me' : i === STEPS.length - 1 ? 'Start editing' : 'Next'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
