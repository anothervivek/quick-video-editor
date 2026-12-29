// The Lab's code field: a plain textarea with line numbers, colors and compiler
// messages drawn behind it. Tab indents, brackets close themselves.

import { useLayoutEffect, useMemo, useRef } from 'react';
import type { ShaderError } from '../../lib/fx/compile';

const WORDS = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(^[ \t]*#[^\n]*)|\b(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)\b|\b(void|float|int|uint|bool|vec[234]|ivec[234]|mat[234]|sampler2D|const|in|out|inout|if|else|for|while|do|return|break|continue|struct|true|false|discard)\b|\b(u[A-Z]\w*|(?:u|has)_\w+)\b|\b(src|from|to|tex|canvasUV)(?=\s*\()/gm;
const KIND = ['', 'c', 'p', 'n', 'k', 'u', 'f'];

function colored(text: string) {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(WORDS)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(<i key={m.index} className={KIND[m.findIndex((x, i) => i > 0 && x !== undefined)]}>{m[0]}</i>);
    at = m.index + m[0].length;
  }
  out.push(text.slice(at) + '\n');
  return out;
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
/** Type into the field so ⌘Z takes it back. */
const type = (s: string) => document.execCommand(s ? 'insertText' : 'delete', false, s);

function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key === 'Escape') return; // closes the Lab
  e.stopPropagation();
  const el = e.currentTarget, { value, selectionStart: a, selectionEnd: b } = el;
  if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
  const lineAt = value.lastIndexOf('\n', a - 1) + 1;
  if (e.key === 'Tab') {
    e.preventDefault();
    const block = value.slice(a, b).includes('\n');
    if (!block && !e.shiftKey) { type('  '); return; }
    const end = block && value[b - 1] === '\n' ? b - 1 : b;
    const next = value.slice(lineAt, end).split('\n').map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : l && '  ' + l)).join('\n');
    if (next === value.slice(lineAt, end)) return;
    el.setSelectionRange(lineAt, end);
    type(next);
    if (block) el.setSelectionRange(lineAt, lineAt + next.length);
    else el.setSelectionRange(Math.max(lineAt, a - (end - lineAt - next.length)), Math.max(lineAt, b - (end - lineAt - next.length)));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const indent = /^[ \t]*/.exec(value.slice(lineAt, a))![0], open = /[({[]\s*$/.test(value.slice(lineAt, a)), closes = open && /^[)}\]]/.test(value.slice(b));
    type('\n' + indent + (open ? '  ' : '') + (closes ? '\n' + indent : ''));
    if (closes) { const p = a + 1 + indent.length + 2; el.setSelectionRange(p, p); }
  } else if (PAIRS[e.key] && (a !== b || /^[\s)}\],;]|^$/.test(value.slice(b, b + 1)))) {
    e.preventDefault();
    type(e.key + value.slice(a, b) + PAIRS[e.key]);
    el.setSelectionRange(a + 1, b + 1);
  } else if (a === b && /[)}\]]/.test(e.key) && value[a] === e.key) {
    e.preventDefault();
    el.setSelectionRange(a + 1, a + 1);
  } else if (e.key === '}' && a === b && /^[ \t]+$/.test(value.slice(lineAt, a))) {
    e.preventDefault();
    el.setSelectionRange(Math.max(lineAt, a - 2), a);
    type('}');
  } else if (e.key === 'Backspace' && a === b && a > 0 && PAIRS[value[a - 1]] === value[a]) {
    e.preventDefault();
    el.setSelectionRange(a - 1, a + 1);
    type('');
  }
}

export const LINE = 18;

export function CodeEditor({ value, onChange, errors, readOnly, label, goto }: {
  value: string; onChange: (v: string) => void; errors: ShaderError[]; readOnly?: boolean; label: string;
  /** A line to show (a new object each time). */
  goto?: { line: number } | null;
}) {
  const area = useRef<HTMLTextAreaElement>(null), back = useRef<HTMLDivElement>(null), nums = useRef<HTMLDivElement>(null);
  const lines = value.split('\n');
  const bad = useMemo(() => {
    const m = new Map<number, string>();
    for (const e of errors) if (e.line > 0) m.set(e.line, m.has(e.line) ? `${m.get(e.line)}; ${e.message}` : e.message);
    return m;
  }, [errors]);
  const sync = () => {
    const a = area.current!;
    back.current!.style.transform = `translate(${-a.scrollLeft}px, ${-a.scrollTop}px)`;
    nums.current!.style.transform = `translateY(${-a.scrollTop}px)`;
  };
  useLayoutEffect(sync, [value]);
  useLayoutEffect(() => {
    const a = area.current;
    if (!goto || !a) return;
    const at = value.split('\n').slice(0, goto.line - 1).join('\n').length + (goto.line > 1 ? 1 : 0);
    a.focus();
    a.setSelectionRange(at, at);
    a.scrollTop = Math.max(0, (goto.line - 5) * LINE);
    sync();
  }, [goto]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={'code' + (readOnly ? ' read' : '')}>
      <div className="code-nums" aria-hidden><div ref={nums}>{lines.map((_, i) => <span key={i} className={bad.has(i + 1) ? 'bad' : ''}>{i + 1}</span>)}</div></div>
      <div className="code-view">
        <div className="code-back" ref={back} aria-hidden>
          {[...bad].map(([n, msg]) => (
            <div key={n} className="code-bad" style={{ top: 8 + (n - 1) * LINE }}><span style={{ marginLeft: `${(lines[n - 1]?.length ?? 0) + 3}ch` }}>{msg}</span></div>
          ))}
          <pre>{colored(value)}</pre>
        </div>
        <textarea
          ref={area} value={value} readOnly={readOnly} aria-label={label} aria-invalid={bad.size > 0} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
          onChange={(e) => onChange(e.target.value)} onScroll={sync} onKeyDown={onKey}
        />
      </div>
    </div>
  );
}
