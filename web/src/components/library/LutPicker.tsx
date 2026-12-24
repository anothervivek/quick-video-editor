import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useEditor, wantLutThumb } from '../../lib/editor';
import type { LutEntry } from '../../lib/api';
import { lutLabel } from '../../lib/project';
import { dnd } from '../Timeline';

/** Cards added at a time: a library of thousands of LUTs opens as fast as a small one. */
const PAGE = 45;

/** The picture of one LUT, made the first time it is on screen. */
export function LutThumb({ id }: { id: string }) {
  const info = useEditor((s) => s.lutInfo[id]);
  const el = useRef<HTMLSpanElement>(null);
  const stale = !info?.error && !info?.thumb;
  useEffect(() => {
    if (!stale || !el.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); wantLutThumb(id); } }, { rootMargin: '120px' });
    io.observe(el.current);
    return () => io.disconnect();
  }, [id, stale]);
  return <span ref={el} className="lut-thumb">{info?.thumb ? <img src={info.thumb} alt="" draggable={false} /> : <span className="dim small">{info?.error ? 'Unreadable' : '…'}</span>}</span>;
}

function LutCard({ lut, on, onPick, drag }: { lut: LutEntry; on: boolean; onPick: (e: React.MouseEvent) => void; drag?: boolean }) {
  const error = useEditor((s) => s.lutInfo[lut.id]?.error);
  return (
    <button className={'lut-card' + (on ? ' on' : '') + (error ? ' bad' : '')} disabled={!!error} onClick={onPick} title={error ?? lutLabel(lut.name)}
      draggable={drag} onDragStart={drag ? (e) => { dnd.item = { type: 'filter', filter: { lut: lut.id } }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', lut.name); } : undefined} onDragEnd={() => { dnd.item = null; }}>
      <LutThumb id={lut.id} />
      <span>{lutLabel(lut.name)}</span>
    </button>
  );
}

/** Your LUTs: search, category chips (the sub-folders) and cards. `drag`: cards can be dragged onto the timeline as filter layers. */
export function LutPicker({ value, onPick, drag }: { value: string | null; onPick: (id: string | null, e: React.MouseEvent) => void; drag?: boolean }) {
  const luts = useEditor((s) => s.luts);
  const none = useEditor((s) => s.lutInfo['']?.thumb);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const end = useRef<HTMLDivElement>(null);

  const categories = useMemo(() => [...new Set(luts.map((l) => l.category).filter(Boolean))], [luts]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return luts.filter((l) => (category === null || l.category === category) && (!q || l.name.toLowerCase().includes(q) || l.category.toLowerCase().includes(q)));
  }, [luts, query, category]);
  useEffect(() => setLimit(PAGE), [query, category]);
  // More cards as the end of the list comes near.
  useEffect(() => {
    if (!end.current || limit >= shown.length) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLimit((n) => n + PAGE); }, { rootMargin: '300px' });
    io.observe(end.current);
    return () => io.disconnect();
  }, [limit, shown.length]);

  return (
    <>
      <div className="search">
        <Search size={14} />
        <input placeholder={`Search ${luts.length} LUTs`} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      </div>
      {categories.length > 0 && (
        <div className="chips scroll">
          <button className={category === null ? 'on' : ''} onClick={() => setCategory(null)}>All</button>
          {categories.map((c) => <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? null : c)}>{c}</button>)}
        </div>
      )}
      <div className="lut-grid">
        <button className={'lut-card' + (value === null ? ' on' : '')} onClick={(e) => onPick(null, e)}>
          <span className="lut-thumb">{none && <img src={none} alt="" />}</span>
          <span>None</span>
        </button>
        {shown.slice(0, limit).map((l) => <LutCard key={l.id} lut={l} on={value === l.id} onPick={(e) => onPick(l.id, e)} drag={drag} />)}
      </div>
      <div ref={end} />
      {!shown.length && <p className="hint inline">No LUTs match “{query}”.</p>}
    </>
  );
}
