import { Fragment, KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronUp, Download, Eraser, FileText, Maximize2, Minimize2, Pause, RotateCcw, Scissors, Search, Sparkles, UserRound, X,
} from 'lucide-react';
import { PanelHead } from '../library/PanelHead';
import { editor, toast, useEditor } from '../../lib/editor';
import { useStore } from '../../lib/store';
import { LANGUAGES } from '../../lib/ai/captions';
import {
  TRANSCRIPT_FORMATS, TWord, Transcript, buildTranscript, deleteWords, downloadTranscript, fillerWords, longPauses, paragraphs, removeAllFillers,
  renameSpeaker, restoreWords, searchTranscript, seekToWord, setSpeaker, shortClock, shortenPauses, speakerName, speechTracks, transcribeEdit,
  loadCachedTranscripts, transcriptMedia, transcriptStore, transcriptTrack, wordAt,
} from '../../lib/transcript/transcript';
import './TranscriptPanel.css';

const WIDE = 600;
const COLLAPSE = 14; // cut runs longer than this fold into a chip
const PAUSE_OPTIONS = [0.3, 0.5, 0.75, 1, 1.5];

/** Text-based editing: the edit's words; delete words to cut the video. */
export function TranscriptPanel() {
  const project = useEditor((s) => s.project);
  const media = useEditor((s) => s.media);
  const byMedia = useStore(transcriptStore, (s) => s.byMedia);
  const job = useStore(transcriptStore, (s) => s.job);
  const error = useStore(transcriptStore, (s) => s.error);
  const chosenTrack = useStore(transcriptStore, (s) => s.track);
  const language = useStore(transcriptStore, (s) => s.language);
  const leftW = useEditor((s) => s.leftW);

  const track = useMemo(() => transcriptTrack(project), [project, chosenTrack, media]);
  const tracks = useMemo(() => speechTracks(project), [project, media]);
  const needed = useMemo(() => transcriptMedia(project, track), [project, track, media]);
  const t: Transcript = useMemo(() => buildTranscript(project, byMedia, track), [project, byMedia, track, media]);
  const missing = needed.filter((m) => !byMedia[m]);

  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [pauseMax, setPauseMax] = useState(0.5);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [speakerMenu, setSpeakerMenu] = useState<{ x: number; y: number; indices: number[] } | null>(null);
  const cancel = useRef<{ canceled: boolean } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const spans = useRef(new Map<number, HTMLSpanElement>());
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  const narrowW = useRef(leftW < WIDE ? leftW : 320);

  // Files transcribed before load instantly from the cache; once the edit has a transcript,
  // media added later is transcribed automatically so it stays complete.
  const autoTried = useRef(new Set<string>());
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    const todo = missing.filter((m) => !autoTried.current.has(m));
    if (!todo.length) { setChecking(false); return; }
    todo.forEach((m) => autoTried.current.add(m));
    let live = true;
    setChecking(true);
    loadCachedTranscripts(todo, language).then(() => {
      if (!live) return;
      setChecking(false);
      const still = todo.filter((m) => !transcriptStore.get().byMedia[m]);
      if (still.length && Object.keys(transcriptStore.get().byMedia).length && !transcriptStore.get().job) void run();
    });
    return () => { live = false; };
  }, [missing.join('|')]);

  const run = async () => {
    cancel.current = { canceled: false };
    try { await transcribeEdit(language, cancel.current); }
    catch (err) { const m = (err as Error).message; if (m !== 'Canceled') toast(m); }
    finally { cancel.current = null; }
  };

  const range = sel ? [Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)] as const : null;
  const picked = useMemo(() => (range ? t.words.slice(range[0], range[1] + 1).map((w) => w.i) : []), [range?.[0], range?.[1], t]);
  const pickedWords = picked.map((i) => t.words[i]).filter(Boolean);
  const anyKept = pickedWords.some((w) => !w.removed);
  const fillers = useMemo(() => fillerWords(t), [t]);
  const pauses = useMemo(() => longPauses(pauseMax + 0.05, t), [t, pauseMax]);
  const matches = useMemo(() => searchTranscript(query, t), [query, t]);
  const matchSet = useMemo(() => { const s = new Set<number>(); for (const [a, b] of matches) for (let i = a; i <= b; i++) s.add(i); return s; }, [matches]);
  const paras = useMemo(() => paragraphs(t.words), [t]);
  const fillerSet = useMemo(() => new Set(fillers.map((w) => w.i)), [fillers]);

  // Keep the selection inside the transcript after edits.
  useEffect(() => { if (sel && (sel.a >= t.words.length || sel.b >= t.words.length)) setSel(null); }, [t.words.length]);

  // The word being spoken lights up (imperatively: no re-render per frame).
  useEffect(() => {
    let last = -1;
    const kept = t.words;
    const update = () => {
      const s = editor.get();
      const i = wordAt(kept, s.time);
      if (i === last) return;
      spans.current.get(last)?.classList.remove('now');
      last = i;
      const el = spans.current.get(i);
      if (!el) return;
      el.classList.add('now');
      if (s.playing && body.current) {
        const r = el.getBoundingClientRect(), b = body.current.getBoundingClientRect();
        if (r.top < b.top + 30 || r.bottom > b.bottom - 30) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    };
    update();
    const off = editor.subscribe(update);
    return () => { off(); spans.current.get(last)?.classList.remove('now'); };
  }, [t]);

  // Search: jump to the current match.
  useEffect(() => {
    if (!matches.length) return;
    const m = matches[Math.min(hit, matches.length - 1)];
    spans.current.get(m[0])?.scrollIntoView({ block: 'center' });
  }, [hit, matches]);
  useEffect(() => setHit(0), [query]);

  useEffect(() => {
    const up = () => {
      const d = drag.current;
      drag.current = null;
      if (d && !d.moved) seekToWord(d.start);
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const onWordDown = (e: React.MouseEvent, i: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    body.current?.focus();
    if (e.shiftKey && sel) { setSel({ a: sel.a, b: i }); return; }
    setSel({ a: i, b: i });
    drag.current = { start: i, moved: false };
  };
  const onWordEnter = (i: number) => {
    const d = drag.current;
    if (!d) return;
    if (i !== d.start) d.moved = true;
    setSel({ a: d.start, b: i });
  };

  const cutOrRestore = () => {
    if (!picked.length) return;
    if (anyKept) {
      const n = pickedWords.filter((w) => !w.removed).length;
      const secs = deleteWords(picked);
      if (secs > 0) toast(`Cut ${n} word${n === 1 ? '' : 's'} (${secs.toFixed(1)} s)`);
    } else {
      const n = restoreWords(picked);
      if (n) toast(`Restored ${n} word${n === 1 ? '' : 's'}`);
    }
    setSel(null);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if ((e.key === 'Backspace' || e.key === 'Delete') && picked.length) {
      e.preventDefault();
      e.stopPropagation();
      cutOrRestore();
    } else if (e.key === 'Escape' && sel) {
      e.preventDefault();
      setSel(null);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && sel && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const d = e.key === 'ArrowLeft' ? -1 : 1;
      const b = Math.max(0, Math.min(t.words.length - 1, sel.b + d));
      setSel(e.shiftKey ? { a: sel.a, b } : { a: b, b });
      spans.current.get(b)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'a' && (e.metaKey || e.ctrlKey) && t.words.length) {
      e.preventDefault();
      setSel({ a: 0, b: t.words.length - 1 });
    }
  };

  const toggleWide = () => {
    if (leftW >= WIDE) editor.set({ leftW: Math.min(narrowW.current, WIDE - 1) });
    else { narrowW.current = leftW; editor.set({ leftW: Math.max(WIDE, Math.round(window.innerWidth * 0.42)) }); }
  };

  const openSpeakerMenu = (e: React.MouseEvent, indices: number[]) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setSpeakerMenu({ x: r.left, y: r.bottom + 4, indices });
  };

  const names = project.transcript?.names ?? [];
  const hasWords = t.words.length > 0;
  const keptCount = t.words.filter((w) => !w.removed).length;

  return (
    <>
      <PanelHead title="Transcript">
        <button className="icon-btn" title={leftW >= WIDE ? 'Narrow panel' : 'Wide panel for reading'} onClick={toggleWide}>{leftW >= WIDE ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <ExportMenu disabled={!keptCount} />
      </PanelHead>
      <div className="tx-panel">
        {!needed.length ? (
          <div className="tx-empty">
            <FileText size={28} strokeWidth={1.4} />
            <b>Edit video by editing text</b>
            <p className="hint">Add a video with speech (or a voice recording) to the timeline. Its words show up here: delete words to cut them from the video.</p>
          </div>
        ) : missing.length && !hasWords && checking ? (
          <div className="tx-empty"><span className="tx-spinner" /></div>
        ) : missing.length && !hasWords ? (
          <div className="tx-start">
            <div className="tx-start-icon"><FileText size={22} /></div>
            <b>Edit video by editing text</b>
            <p className="hint">Transcribe the speech in your edit, then select words and press <kbd>⌫</kbd> to cut them. Fillers and long pauses go in one click. It all runs on this Mac.</p>
            <label className="field">
              <span>Spoken language</span>
              <select className="select" value={language} onChange={(e) => transcriptStore.set({ language: e.target.value })}>
                {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </label>
            {job ? <Progress job={job} onCancel={() => { if (cancel.current) cancel.current.canceled = true; }} /> : (
              <button className="btn primary full lg" onClick={run}><Sparkles size={14} /> Transcribe {needed.length > 1 ? `${needed.length} files` : 'the edit'}</button>
            )}
            {error && <p className="tx-error">{error}</p>}
          </div>
        ) : (
          <>
            <div className="tx-tools">
              {tracks.length > 1 && (
                <label className="tx-track" title="The track whose speech the transcript follows">
                  <span>From</span>
                  <select className="select" value={track ?? ''} onChange={(e) => transcriptStore.set({ track: e.target.value })}>
                    {tracks.map((id) => <option key={id} value={id}>{project.tracks.find((x) => x.id === id)?.name ?? id}</option>)}
                  </select>
                </label>
              )}
              <div className="tx-search">
                <Search size={13} />
                <input
                  placeholder="Search the transcript"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && matches.length) { const n = (hit + (e.shiftKey ? matches.length - 1 : 1)) % matches.length; setHit(n); setSel({ a: matches[n][0], b: matches[n][1] }); seekToWord(matches[n][0]); }
                    if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur(); }
                  }}
                />
                {query && (
                  <>
                    <span className="tx-count">{matches.length ? `${Math.min(hit, matches.length - 1) + 1}/${matches.length}` : '0'}</span>
                    <button className="icon-btn xs" title="Previous (⇧↩)" disabled={!matches.length} onClick={() => { const n = (hit + matches.length - 1) % matches.length; setHit(n); setSel({ a: matches[n][0], b: matches[n][1] }); seekToWord(matches[n][0]); }}><ChevronUp size={13} /></button>
                    <button className="icon-btn xs" title="Next (↩)" disabled={!matches.length} onClick={() => { const n = (hit + 1) % matches.length; setHit(n); setSel({ a: matches[n][0], b: matches[n][1] }); seekToWord(matches[n][0]); }}><ChevronDown size={13} /></button>
                    <button className="icon-btn xs" title="Clear" onClick={() => setQuery('')}><X size={12} /></button>
                  </>
                )}
              </div>
              <div className="tx-actions">
                <button className="tx-pill filler" disabled={!fillers.length} onClick={() => { const n = removeAllFillers(); if (n) toast(`Removed ${n} filler word${n === 1 ? '' : 's'}`); setSel(null); }} title="Cut every um, uh, “like,” and “you know”">
                  <Eraser size={13} /> {fillers.length ? `Remove ${fillers.length} filler${fillers.length === 1 ? '' : 's'}` : 'No fillers'}
                </button>
                <div className="tx-pill-group" title="Shorten every pause longer than this">
                  <button className="tx-pill pause" disabled={!pauses.length} onClick={() => { const r = shortenPauses(pauseMax); if (r.count) toast(`Shortened ${r.count} pause${r.count === 1 ? '' : 's'} (${r.removed.toFixed(1)} s saved)`); setSel(null); }}>
                    <Pause size={13} /> {pauses.length ? `Shorten ${pauses.length} pause${pauses.length === 1 ? '' : 's'}` : 'No long pauses'}
                  </button>
                  <select className="tx-pause-max" value={pauseMax} onChange={(e) => setPauseMax(Number(e.target.value))} aria-label="Longest pause to keep">
                    {PAUSE_OPTIONS.map((v) => <option key={v} value={v}>to {v} s</option>)}
                  </select>
                </div>
              </div>
            </div>
            {job && <div className="tx-inline-job"><Progress job={job} onCancel={() => { if (cancel.current) cancel.current.canceled = true; }} /></div>}
            <div className="tx-body" ref={body} tabIndex={0} onKeyDown={onKey} onMouseDown={(e) => { if (e.target === e.currentTarget) setSel(null); }}>
              {!hasWords && <p className="hint tx-none">No words were heard in this edit.</p>}
              {paras.map((para, pi) => {
                const first = para.find((w) => !w.removed) ?? para[0];
                const sp = para[0].speaker;
                return (
                  <div className="tx-para" key={pi}>
                    <div className="tx-gutter">
                      <button className="tx-time" onClick={() => seekToWord(first.i)} title="Go here">{shortClock(first.t0)}</button>
                      <button className={'tx-speaker' + (sp === null ? ' none' : '')} style={sp !== null ? { ['--sp' as string]: SPEAKER_COLORS[sp % SPEAKER_COLORS.length] } : undefined}
                        onClick={(e) => openSpeakerMenu(e, para.map((w) => w.i))} title="Who is speaking">
                        <UserRound size={11} /> {sp === null ? 'Speaker' : speakerName(sp, project.transcript)}
                      </button>
                    </div>
                    <p className="tx-text">
                      {runs(para).map((run, ri) => {
                        const gapId = run[0].gap?.id ?? `r${pi}:${ri}`;
                        if (run[0].removed && run.length > COLLAPSE && !expanded.has(gapId) && !run.some((w) => matchSet.has(w.i))) {
                          const on = range && run[0].i >= range[0] && run[run.length - 1].i <= range[1];
                          return (
                            <span key={ri} className={'tx-fold' + (on ? ' sel' : '')} title="Cut words. Click to show them, or select and press ⌫ to put them back."
                              onMouseDown={(e) => { e.preventDefault(); body.current?.focus(); setSel({ a: run[0].i, b: run[run.length - 1].i }); }}>
                              <Scissors size={11} /> {run.length} cut words
                              <button className="tx-fold-btn" title="Show" onMouseDown={(e) => e.stopPropagation()} onClick={() => setExpanded((s) => new Set(s).add(gapId))}>show</button>
                              <button className="tx-fold-btn" title="Put these words back" onMouseDown={(e) => e.stopPropagation()} onClick={() => { const n = restoreWords(run.map((w) => w.i)); if (n) toast(`Restored ${n} words`); }}>restore</button>
                            </span>
                          );
                        }
                        return (
                          <Fragment key={ri}>
                            {run.map((w) => (
                              <WordSpan key={w.i} w={w} sel={!!range && w.i >= range[0] && w.i <= range[1]} match={matchSet.has(w.i)} filler={fillerSet.has(w.i)}
                                setRef={(el) => { if (el) spans.current.set(w.i, el); else spans.current.delete(w.i); }}
                                onDown={onWordDown} onEnter={onWordEnter} />
                            ))}
                          </Fragment>
                        );
                      })}
                    </p>
                  </div>
                );
              })}
            </div>
            <div className={'tx-bar' + (picked.length ? ' on' : '')}>
              {picked.length ? (
                <>
                  <span className="tx-bar-label"><b>{picked.length}</b> word{picked.length === 1 ? '' : 's'}</span>
                  <button className={'btn sm ' + (anyKept ? 'danger' : 'primary')} onClick={cutOrRestore}>
                    {anyKept ? <><Scissors size={12} /> Cut <kbd>⌫</kbd></> : <><RotateCcw size={12} /> Restore <kbd>⌫</kbd></>}
                  </button>
                  <button className="btn sm ghost" onClick={(e) => openSpeakerMenu(e, picked)}><UserRound size={12} /> Speaker</button>
                  <button className="icon-btn sm" title="Clear the selection (Esc)" onClick={() => setSel(null)}><X size={13} /></button>
                </>
              ) : (
                <span className="tx-bar-hint">{keptCount} words · click a word to jump there · drag to select · <kbd>⌫</kbd> cuts</span>
              )}
            </div>
          </>
        )}
      </div>
      {speakerMenu && (
        <SpeakerMenu at={speakerMenu} names={names} onClose={() => setSpeakerMenu(null)}
          onPick={(n) => { setSpeaker(speakerMenu.indices, n); setSpeakerMenu(null); }}
          onRename={(n, name) => renameSpeaker(n, name)} />
      )}
    </>
  );
}

const SPEAKER_COLORS = ['#20d0da', '#ffb340', '#bf5af2', '#32d74b', '#ff6b6b', '#5e9eff'];

/** Consecutive words that are all kept or all cut. */
function runs(words: TWord[]): TWord[][] {
  const out: TWord[][] = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && last[0].removed === w.removed && (!w.removed || last[0].gap?.id === w.gap?.id)) last.push(w);
    else out.push([w]);
  }
  return out;
}

function WordSpan({ w, sel, match, filler, setRef, onDown, onEnter }: {
  w: TWord; sel: boolean; match: boolean; filler: boolean;
  setRef: (el: HTMLSpanElement | null) => void; onDown: (e: React.MouseEvent, i: number) => void; onEnter: (i: number) => void;
}) {
  const cls = 'tx-w' + (w.removed ? ' cut' : '') + (sel ? ' sel' : '') + (match ? ' match' : '') + (filler ? ' filler' : '');
  return (
    <>
      <span ref={setRef} className={cls} onMouseDown={(e) => onDown(e, w.i)} onMouseEnter={() => onEnter(w.i)} title={filler ? 'Filler word' : undefined}>{w.text}</span>{' '}
    </>
  );
}

function Progress({ job, onCancel }: { job: { progress: number; label: string }; onCancel: () => void }) {
  return (
    <div className="progress-block">
      <div className="row space"><span className="dim small">{job.label}</span><span className="num dim small">{Math.round(job.progress * 100)}%</span></div>
      <div className="bar big"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>
      <button className="btn sm ghost" onClick={onCancel}><X size={12} /> Cancel</button>
    </div>
  );
}

function ExportMenu({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="tx-menu-wrap" ref={ref}>
      <button className="icon-btn" title="Export the transcript" disabled={disabled} onClick={() => setOpen(!open)}><Download size={15} /></button>
      {open && (
        <div className="tx-menu">
          <div className="tx-menu-title">Export transcript</div>
          {TRANSCRIPT_FORMATS.map((f) => (
            <button key={f.value} onClick={() => { downloadTranscript(f.value); setOpen(false); }}>
              <b>{f.label}</b><span>{f.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SpeakerMenu({ at, names, onPick, onRename, onClose }: {
  at: { x: number; y: number }; names: string[]; onPick: (n: number | null) => void; onRename: (n: number, name: string) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const count = Math.max(2, names.length);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, []);
  return (
    <div className="tx-menu floating" ref={ref} style={{ left: Math.min(at.x, window.innerWidth - 220), top: Math.min(at.y, window.innerHeight - 260) }}>
      <div className="tx-menu-title">Who is speaking?</div>
      {Array.from({ length: count + 1 }, (_, n) => n).map((n) => (
        <div key={n} className="tx-sp-row">
          <span className="tx-sp-dot" style={{ background: SPEAKER_COLORS[n % SPEAKER_COLORS.length] }} />
          {editing === n ? (
            <input autoFocus defaultValue={names[n] || `Speaker ${n + 1}`} onKeyDown={(e) => { if (e.key === 'Enter') { onRename(n, (e.target as HTMLInputElement).value); setEditing(null); } if (e.key === 'Escape') setEditing(null); }} onBlur={(e) => { onRename(n, e.target.value); setEditing(null); }} />
          ) : (
            <button className="tx-sp-pick" onClick={() => onPick(n)}>{n < count ? names[n] || `Speaker ${n + 1}` : `+ Speaker ${n + 1}`}</button>
          )}
          {n < count && editing !== n && <button className="tx-sp-rename" onClick={() => setEditing(n)}>Rename</button>}
        </div>
      ))}
      <button className="tx-sp-clear" onClick={() => onPick(null)}>No speaker</button>
    </div>
  );
}
