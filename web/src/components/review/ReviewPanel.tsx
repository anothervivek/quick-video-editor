import { useMemo, useRef, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import { AlertTriangle, Check, CheckCircle2, ClipboardCheck, MessageSquare, RotateCcw, Trash2, Wand2 } from 'lucide-react';
import { PanelHead } from '../library/PanelHead';
import { editor, toast, useEditor } from '../../lib/editor';
import { seek } from '../../lib/actions';
import { addComment, clearAddressed, commentsOf, deleteComment, setCommentStatus } from '../../lib/review/comments';
import { EditIssue, ISSUE_LABEL, checkEdit, fixIssue } from '../../lib/review/check';
import { fmtTime } from '../Controls';
import './Review.css';
import { thisComputer } from '../../lib/platform';

/** Review: timestamped comments (you or an AI assistant address them) and the edit check. */
export function ReviewPanel() {
  return (
    <>
      <PanelHead title="Review" />
      <div className="panel-body rv-panel">
        <Comments />
        <EditCheck />
      </div>
    </>
  );
}

function Comments() {
  const project = useEditor((s) => s.project);
  const at = useEditor((s) => fmtTime(s.time));
  const list = useMemo(() => commentsOf(project), [project]);
  const [text, setText] = useState('');
  const [show, setShow] = useState<'open' | 'all'>('all');
  const input = useRef<HTMLTextAreaElement>(null);
  const open = list.filter((c) => c.status === 'open').length;
  const shown = show === 'open' ? list.filter((c) => c.status === 'open') : list;
  const post = () => {
    if (!text.trim()) return;
    addComment(text, editor.get().time);
    setText('');
  };
  return (
    <section className="rv-card">
      <div className="rv-title">
        <MessageSquare size={15} /> <b>Comments</b>
        <span className="rv-count">{open ? `${open} open` : list.length ? 'all addressed' : ''}</span>
        {list.length > 0 && (
          <span className="rv-seg">
            <button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>All</button>
            <button className={show === 'open' ? 'on' : ''} onClick={() => setShow('open')}>Open</button>
          </span>
        )}
      </div>
      <div className="rv-compose">
        <textarea
          ref={input} className="text-input" rows={2} value={text} placeholder={`Comment at ${at}… e.g. “Hold the opening shot a beat longer”`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); post(); } }}
          data-testid="comment-input"
        />
        <button className="btn primary sm" onClick={post} disabled={!text.trim()}>Comment</button>
      </div>
      <p className="hint inline">Notes are pinned to the playhead. Ask your AI assistant to “address the review comments” and it marks each one with what it changed.</p>
      {shown.length > 0 && (
        <ul className="rv-list">
          {shown.map((c) => (
            <li key={c.id} className={'rv-comment ' + c.status} data-testid="comment">
              <button className="rv-time" onClick={() => seek(c.t)} title="Go to this moment">{fmtTime(c.t)}</button>
              <div className="rv-body">
                <div className="rv-meta"><b>{c.author}</b><span className="dim">{new Date(c.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span></div>
                <p>{c.text}</p>
                {c.status === 'addressed' && (
                  <div className="rv-reply"><CheckCircle2 size={12} /> <span><b>{c.replyBy ?? 'Addressed'}</b>{c.reply ? `: ${c.reply}` : ''}</span></div>
                )}
              </div>
              <div className="rv-actions">
                {c.status === 'open'
                  ? <button className="icon-btn sm" title="Mark addressed" onClick={() => setCommentStatus(c.id, 'addressed')}><Check size={13} /></button>
                  : <button className="icon-btn sm" title="Open again" onClick={() => setCommentStatus(c.id, 'open')}><RotateCcw size={13} /></button>}
                <button className="icon-btn sm" title="Delete" onClick={() => deleteComment(c.id)}><Trash2 size={13} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.some((c) => c.status === 'addressed') && <button className="btn ghost sm" onClick={clearAddressed}>Clear addressed</button>}
    </section>
  );
}

function EditCheck() {
  const [issues, setIssues] = useState<EditIssue[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useBusyTask(busy && 'Checking the edit');
  const [deep, setDeep] = useState(false);
  const run = async () => {
    setBusy('Checking…');
    try {
      setIssues(await checkEdit({ transcribe: deep, onProgress: (_p, label) => setBusy(label) }));
    } catch (e) { toast((e as Error).message); } finally { setBusy(null); }
  };
  const fix = async (i: EditIssue) => {
    if (fixIssue(i)) { toast('Fixed'); await run(); }
  };
  const errors = issues?.filter((i) => i.severity === 'error').length ?? 0;
  return (
    <section className="rv-card">
      <div className="rv-title"><ClipboardCheck size={15} /> <b>Edit check</b>
        {issues && <span className={'rv-count' + (issues.length ? ' warn' : ' ok')}>{issues.length ? `${issues.length} to look at` : 'all clear'}</span>}
      </div>
      <p className="hint inline">Finds black screens and black frames, flash frames, cuts that clip a word, words repeated across a cut, shots used twice and missing media.</p>
      <label className="rv-check">
        <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} />
        <span>Also listen for clipped and repeated words <span className="dim">(transcribes speech, on {thisComputer})</span></span>
      </label>
      <button className="btn primary full" onClick={run} disabled={!!busy} data-testid="check-edit">
        {busy ? <><span className="mc-spin" /> {busy}</> : <><ClipboardCheck size={14} /> {issues ? 'Check again' : 'Check the edit'}</>}
      </button>
      {issues && issues.length === 0 && <div className="rv-clear"><CheckCircle2 size={16} /> Nothing found. Looks clean.</div>}
      {issues && issues.length > 0 && (
        <ul className="rv-list">
          {issues.map((i) => (
            <li key={i.id} className={'rv-issue ' + i.severity} data-testid="issue">
              <button className="rv-time" onClick={() => { seek(i.t); if (i.clips.length) editor.set({ selection: i.clips }); }}>{fmtTime(i.t)}</button>
              <div className="rv-body">
                <div className="rv-meta"><AlertTriangle size={11} /><span className="rv-kind">{ISSUE_LABEL[i.kind]}</span></div>
                <p><b>{i.title}</b></p>
                <p className="dim">{i.detail}</p>
              </div>
              {i.fixable && <button className="btn sm" onClick={() => fix(i)} title="Close the gap"><Wand2 size={12} /> Fix</button>}
            </li>
          ))}
        </ul>
      )}
      {errors > 0 && <p className="hint inline">Red items show up in the export as they are.</p>}
    </section>
  );
}
