import { useEffect, useRef, useState } from 'react';
import { useBusyTask } from '../../lib/busy';
import { Clapperboard, FileText, ListChecks, Upload } from 'lucide-react';
import { PanelHead } from '../library/PanelHead';
import { toast, useEditor } from '../../lib/editor';
import { LineMatch, buildRoughCut, getBrief, matchScript, scriptLines, setBrief } from '../../lib/review/script';
import { fmtTime } from '../Controls';
import './Review.css';
import { thisComputer } from '../../lib/platform';

/**
 * Script: keep the brief or script with the edit (assistants can read it), and
 * build a rough cut from it: each line is found in the footage by its words.
 */
export function ScriptPanel() {
  const brief = useEditor((s) => s.project.brief ?? '');
  const [text, setText] = useState(brief);
  const [busy, setBusy] = useState<string | null>(null);
  useBusyTask(busy && 'Building the rough cut');
  const [results, setResults] = useState<LineMatch[] | null>(null);
  const [prefer, setPrefer] = useState<'best' | 'last'>('best');
  const [replace, setReplace] = useState(true);
  const file = useRef<HTMLInputElement>(null);
  const cancel = useRef({ canceled: false });
  useEffect(() => { if (brief !== text && document.activeElement?.tagName !== 'TEXTAREA') setText(brief); }, [brief]);
  const lines = scriptLines(text).length;

  const save = (v: string) => { setText(v); setBrief(v); };
  const load = async (f: File) => {
    if (!/\.(txt|md|markdown|fountain|srt|vtt)$/i.test(f.name)) { toast('Use a .txt, .md or .fountain file (or paste the text)'); return; }
    let v = await f.text();
    if (/\.(srt|vtt)$/i.test(f.name)) v = v.split('\n').filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !/-->/.test(l) && !/^WEBVTT/.test(l)).join('\n');
    save(v);
  };
  const build = async () => {
    cancel.current = { canceled: false };
    setBusy('Starting…');
    try {
      const m = await matchScript(text, { prefer, onProgress: (_p, label) => setBusy(label), signal: cancel.current });
      setResults(m);
      const found = m.filter((x) => x.media);
      if (found.length) {
        buildRoughCut(m, { replace });
        toast(`Rough cut: ${found.length} of ${m.length} lines placed on the timeline${found.length < m.length ? ` · ${m.length - found.length} not found` : ''}`);
      } else toast('None of the lines were found in the footage');
    } catch (e) {
      if ((e as Error).message !== 'canceled') toast((e as Error).message);
    } finally { setBusy(null); }
  };

  return (
    <>
      <PanelHead title="Script" />
      <div className="panel-body rv-panel">
        <section className="rv-card">
          <div className="rv-title"><FileText size={15} /> <b>Brief / script</b><span className="rv-count">{lines ? `${lines} line${lines > 1 ? 's' : ''}` : ''}</span></div>
          <textarea
            className="text-input rv-script" rows={10} value={text} data-testid="script-input"
            placeholder={'Paste the script, the interview answers you want, or a brief.\n\nOne line or sentence per beat. [Directions] and (notes) are skipped.'}
            onChange={(e) => save(e.target.value)} onKeyDown={(e) => e.stopPropagation()}
          />
          <div className="row">
            <button className="btn sm" onClick={() => file.current?.click()}><Upload size={12} /> Open a text file…</button>
            <span className="dim small">Saved with the project. AI assistants can read it.</span>
          </div>
          <input ref={file} type="file" hidden accept=".txt,.md,.markdown,.fountain,.srt,.vtt,text/plain" onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f); e.target.value = ''; }} />
        </section>

        <section className="rv-card">
          <div className="rv-title"><Clapperboard size={15} /> <b>Rough cut from the script</b></div>
          <p className="hint inline">Finds each line in your footage by what was said (transcribed on {thisComputer}) and lays the takes out in script order.</p>
          <div className="field"><span>Several takes</span>
            <span className="rv-seg">
              <button className={prefer === 'best' ? 'on' : ''} onClick={() => setPrefer('best')}>Closest to the script</button>
              <button className={prefer === 'last' ? 'on' : ''} onClick={() => setPrefer('last')}>Last take</button>
            </span>
          </div>
          <label className="rv-check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /><span>Replace the main track <span className="dim">(else add after it)</span></span></label>
          {busy
            ? <button className="btn full" onClick={() => { cancel.current.canceled = true; }}><span className="mc-spin" /> {busy} · Cancel</button>
            : <button className="btn primary full" onClick={build} disabled={!lines} data-testid="build-rough-cut"><Clapperboard size={14} /> Build rough cut</button>}
        </section>

        {results && (
          <section className="rv-card">
            <div className="rv-title"><ListChecks size={15} /> <b>Lines</b><span className="rv-count">{results.filter((r) => r.media).length} of {results.length} found</span></div>
            <ul className="rv-list">
              {results.map((r) => (
                <li key={r.line.i} className={'rv-line' + (r.media ? '' : ' missing')} data-testid="script-line">
                  <span className={'rv-score ' + (r.score >= 0.85 ? 'high' : r.score >= 0.6 ? 'medium' : 'low')}>{r.media ? `${Math.round(r.score * 100)}%` : '—'}</span>
                  <div className="rv-body">
                    <p>{r.line.text}</p>
                    {r.media
                      ? <p className="dim">{r.media} · {fmtTime(r.s0)}–{fmtTime(r.s1)}{r.takes > 1 ? ` · ${r.takes} takes` : ''}{r.score < 0.85 ? ` · said: “${r.said}”` : ''}</p>
                      : <p className="dim">Not found in the footage</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
