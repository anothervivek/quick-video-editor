import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, CornerLeftUp, History, Layers, Search, X } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import { historyEntries, jumpToHistory, toggleHistory, togglePalette, useEditingUi } from '../../lib/history';
import { Command, CommandCategory, allCommands, recentIds, runCommand, searchCommands } from '../../lib/commands';
import { closeCompound, useNest } from '../../lib/compound';
import { TwoUpSide, useTwoUp } from '../../lib/trim-tools';
import { api } from '../../lib/api';
import { sourceTimeAt } from '../../lib/anim';
import { fmtTime } from '../Controls';
import { useDialog } from '../focus';
import { shortcutLabel } from '../../lib/keymap';
import './editing.css';
import { keys } from '../../lib/platform';

// ---------------------------------------------------------------- history panel

const ago = (at?: number) => {
  if (!at) return '';
  const s = Math.round((Date.now() - at) / 1000);
  return s < 5 ? 'now' : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
};

/** Every undo step by name; click one to go back (or forward) to it. */
export function HistoryPanel() {
  const past = useEditor((s) => s.past);
  const future = useEditor((s) => s.future);
  const project = useEditor((s) => s.project);
  const params = useEditor((s) => s.params);
  const inside = useNest((s) => s.stack.length > 0);
  const entries = useMemo(() => historyEntries(), [past, future, project, params]);
  const listRef = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15000); return () => clearInterval(t); }, []);
  useLayoutEffect(() => {
    listRef.current?.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  }, [entries.length, past.length]);
  return (
    <aside className="ed-history" aria-label="History">
      <header className="ed-panel-head">
        <History size={13} strokeWidth={2} />
        <b>History</b>
        <span className="dim small num">{past.length}{future.length ? ` · ${future.length} undone` : ''}</span>
        <button className="icon-btn xs" onClick={() => toggleHistory(false)} title="Close"><X size={13} /></button>
      </header>
      {inside && <p className="ed-note">Steps inside this compound clip. Closing it adds them as one step.</p>}
      <div className="ed-steps" ref={listRef}>
        {entries.map((e) => (
          <button
            key={e.index}
            className={'ed-step' + (e.current ? ' cur' : '') + (e.undone ? ' undone' : '')}
            onClick={() => jumpToHistory(e.index)}
            title={e.current ? 'You are here' : e.undone ? 'Redo up to here' : 'Go back to here'}
          >
            <i className="ed-dot" />
            <span className="ed-step-label">{e.label}</span>
            <span className="ed-step-at num">{ago(e.at)}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- command palette

const CAT_LABEL: Record<CommandCategory, string> = {
  Action: 'Action', Tool: 'Tool', Edit: 'Edit', Effect: 'Effect', Filter: 'Filter', Transition: 'Transition', Template: 'Template', Text: 'Text', Sticker: 'Sticker', Panel: 'Panel', App: 'App',
};

/** ⌘K: search every command and run it. */
export function CommandPalette() {
  const open = useEditingUi((s) => s.palette);
  if (!open) return null;
  return <PaletteBox />;
}

function PaletteBox() {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const list = useMemo(() => allCommands(), []);
  const results = useMemo(() => searchCommands(q, list).slice(0, 80), [q, list]);
  const recentCount = useMemo(() => (q ? 0 : recentIds().filter((id) => list.some((c) => c.id === id)).length), [q, list]);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => togglePalette(false);
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, close);
  const run = (c: Command) => { close(); setTimeout(() => runCommand(c.id, list)); };
  useEffect(() => setI(0), [q]);
  useLayoutEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [i]);
  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((v) => Math.min(results.length - 1, v + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((v) => Math.max(0, v - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const c = results[i]; if (c) run(c); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); close(); }
  };
  return createPortal(
    <div className="modal-backdrop ed-palette-back" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div ref={box} className="ed-palette" role="dialog" aria-modal="true" aria-label="Command palette" tabIndex={-1} onKeyDown={onKey}>
        <div className="ed-palette-search">
          <Search size={15} strokeWidth={2} />
          <input autoFocus placeholder="Search commands, effects, transitions, templates…" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} />
          <kbd>esc</kbd>
        </div>
        <div className="ed-palette-list" ref={listRef}>
          {!results.length && <p className="ed-empty">Nothing matches “{q}”.</p>}
          {results.map((c, k) => (
            <div key={c.id}>
              {!q && k === 0 && recentCount > 0 && <h4>Recent</h4>}
              {!q && k === recentCount && <h4>All commands</h4>}
              <button className={'ed-cmd' + (k === i ? ' on' : '')} onPointerMove={() => k !== i && setI(k)} onClick={() => run(c)}>
                <span className={'ed-cat c-' + c.category.toLowerCase()}>{CAT_LABEL[c.category]}</span>
                <span className="ed-cmd-label">{c.label}</span>
                {c.keys && <kbd>{c.keys}</kbd>}
              </button>
            </div>
          ))}
        </div>
        <footer className="ed-palette-foot dim small">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>{keys('↩')}</kbd> run</span><span>{results.length} of {list.length}</span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- breadcrumb (open compound clips)

export function NestBar() {
  const stack = useNest((s) => s.stack);
  const projectName = useEditor((s) => (stack[0]?.root.name ?? s.project.name) || 'Project');
  if (!stack.length) return null;
  return (
    <div className="ed-nestbar">
      <Layers size={13} strokeWidth={2} />
      <button className="ed-crumb" onClick={() => closeCompound(stack.length)}>{projectName}</button>
      {stack.map((l, k) => (
        <span key={l.seqId + k} className="ed-crumb-wrap">
          <ChevronRight size={12} />
          <button className={'ed-crumb' + (k === stack.length - 1 ? ' cur' : '')} onClick={() => closeCompound(stack.length - 1 - k)}>
            {l.root.compounds?.[l.seqId]?.name ?? l.name}
          </button>
        </span>
      ))}
      <span className="ed-nest-hint dim small">Editing inside a compound clip</span>
      <button className="ed-nest-close" onClick={() => closeCompound()} title={`Close compound clip (${shortcutLabel('closeCompound')})`}><CornerLeftUp size={13} /> Close</button>
    </div>
  );
}

// ---------------------------------------------------------------- two-up preview while trimming

/** One source frame of a clip (from the server's frame reader) on a canvas. */
function FrameView({ side }: { side: TwoUpSide | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const media = useEditor((s) => s.media);
  const c = side?.clip;
  const item = c?.media ? media.find((m) => m.name === c.media) : undefined;
  const src = c && (c.kind === 'video' || c.kind === 'image') ? (c.kind === 'image' ? 0 : sourceTimeAt(c, side!.local)) : null;
  const key = c && item && src !== null ? `${item.name}@${src.toFixed(3)}` : '';
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !c || !item || src === null) return;
    const w = 320, h = Math.max(2, Math.round((w * (item.height || 9)) / (item.width || 16) / 2) * 2);
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        if (c.kind === 'image') {
          const img = new Image();
          img.src = api.thumbUrl(item.name);
          await img.decode();
          cv.width = w; cv.height = h;
          cv.getContext('2d')!.drawImage(img, 0, 0, w, h);
          return;
        }
        const fps = Math.round(item.fps || 30);
        const res = await fetch(api.framesUrl({ media: item.name, from: Math.max(0, src).toFixed(4), dur: (1 / fps).toFixed(4), fps, w, h }), { signal: ctrl.signal });
        const buf = new Uint8ClampedArray(await res.arrayBuffer());
        if (buf.length < w * h * 4) return;
        cv.width = w; cv.height = h;
        cv.getContext('2d')!.putImageData(new ImageData(buf.slice(0, w * h * 4), w, h), 0, 0);
      } catch { /* aborted or not decodable */ }
    }, 60);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [key]);
  return (
    <figure className="ed-frame">
      {item && src !== null ? <canvas ref={ref} width={320} height={180} /> : <div className="ed-frame-empty">{c ? (c.kind === 'text' ? c.text?.content.split('\n')[0] : c.kind) : '—'}</div>}
      <figcaption>
        <b>{side?.label}</b>
        <span className="num dim">{src !== null && src !== undefined && c?.kind === 'video' ? fmtTime(src, 100) : ''}</span>
      </figcaption>
    </figure>
  );
}

/** Live outgoing / incoming frames over the player while rolling, slipping or sliding. */
export function TwoUp() {
  const v = useTwoUp();
  const [box, setBox] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!v) return;
    const el = document.querySelector('.viewer');
    setBox(el ? el.getBoundingClientRect() : null);
  }, [!!v]);
  if (!v) return null;
  const style: React.CSSProperties = box ? { left: box.left + box.width / 2, top: box.top + Math.max(12, box.height / 2 - 130) } : { left: '50%', top: 80 };
  return createPortal(
    <div className="ed-twoup" style={style}>
      <header><b>{v.title}</b><span className="num">{v.delta}</span></header>
      <div className="ed-twoup-frames">
        <FrameView side={v.a} />
        <FrameView side={v.b} />
      </div>
    </div>,
    document.body,
  );
}
