import { useMemo, useRef, useState } from 'react';
import { ImagePlus, Search, X } from 'lucide-react';
import { useProjectMedia, useEditor } from '../../lib/editor';
import { MediaItem } from '../../lib/api';
import { removeMedia } from '../../lib/actions';
import { STICKERS, STICKER_CATEGORIES, StickerDef } from '../../lib/stickers';
import { addSticker } from '../../lib/timeline-actions';
import { addImageSticker, importStickers, STICKER_IMAGE_RE } from '../../lib/library-actions';
import { dnd } from '../Timeline';
import { PanelHead } from './PanelHead';
import './Library.css';
import { trashLabel } from '../../lib/platform';

const RECENT_KEY = 'qve.stickers.recent';
const readRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
const svgUrl = (svg: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

type Cat = 'all' | 'recent' | 'yours' | string;

/** Stickers: our emoji and art, plus the user's own PNGs. Click adds at the playhead, drag to place. */
export function StickersPanel() {
  const media = useProjectMedia();
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<Cat>('all');
  const [recent, setRecent] = useState<string[]>(readRecent);
  const input = useRef<HTMLInputElement>(null);

  const yours = useMemo(() => media.filter((m) => m.kind === 'image' && !m.error && STICKER_IMAGE_RE.test(m.name)), [media]);
  const q = query.trim().toLowerCase();
  const match = (s: StickerDef) => !q || s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q) || s.id.includes(q);

  const use = (id: string) => {
    addSticker(id);
    const next = [id, ...recent.filter((r) => r !== id)].slice(0, 16);
    setRecent(next);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  };

  const groups: { title: string; items: StickerDef[] }[] = useMemo(() => {
    if (cat === 'recent') return [{ title: '', items: recent.map((id) => STICKERS.find((s) => s.id === id)).filter((s): s is StickerDef => !!s && match(s)) }];
    if (cat === 'yours') return [];
    if (cat !== 'all') return [{ title: '', items: STICKERS.filter((s) => s.category === cat && match(s)) }];
    if (q) return [{ title: '', items: STICKERS.filter(match) }];
    return STICKER_CATEGORIES.map((c) => ({ title: c, items: STICKERS.filter((s) => s.category === c) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat, q, recent]);

  const showYours = (cat === 'all' || cat === 'yours') && (!q || yours.some((m) => m.name.toLowerCase().includes(q)));
  const yoursShown = yours.filter((m) => !q || m.name.toLowerCase().includes(q));
  const empty = groups.every((g) => !g.items.length) && !(showYours && (yoursShown.length || cat === 'yours'));

  return (
    <>
      <PanelHead title="Stickers">
        <button className="btn sm" onClick={() => input.current?.click()} title="Use your own .png stickers (transparent backgrounds work best)">
          <ImagePlus size={13} /> Import
        </button>
        <input ref={input} type="file" multiple accept=".png,.webp,image/png,image/webp" hidden onChange={(e) => { importStickers([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </PanelHead>
      <div className="panel-body">
        <div className="search">
          <Search size={14} />
          <input placeholder="Search stickers" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && <button className="icon-btn sm" onClick={() => setQuery('')} title="Clear"><X size={12} /></button>}
        </div>
        <div className="chips scroll">
          <button className={cat === 'all' ? 'on' : ''} onClick={() => setCat('all')}>All</button>
          {recent.length > 0 && <button className={cat === 'recent' ? 'on' : ''} onClick={() => setCat('recent')}>Recent</button>}
          <button className={cat === 'yours' ? 'on' : ''} onClick={() => setCat('yours')}>Yours</button>
          {STICKER_CATEGORIES.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
        </div>

        {showYours && (cat === 'yours' || yoursShown.length > 0) && (
          <section className="lib-group">
            {cat === 'all' && <h3>Yours</h3>}
            <div className="stk-grid">
              {yoursShown.map((m) => <ImageSticker key={m.name} item={m} />)}
              <button className="stk-import" onClick={() => input.current?.click()} title="Import .png stickers"><ImagePlus size={18} /></button>
            </div>
            {cat === 'yours' && !yoursShown.length && <p className="hint inline">Import a .png with a transparent background. It's saved with your media so you can reuse it.</p>}
          </section>
        )}

        {groups.map((g) => g.items.length > 0 && (
          <section key={g.title || 'flat'} className="lib-group">
            {g.title && <h3>{g.title}</h3>}
            <div className="stk-grid">
              {g.items.map((s) => (
                <button
                  key={s.id}
                  className="stk"
                  title={s.name}
                  draggable
                  onDragStart={(e) => { dnd.item = { type: 'sticker', id: s.id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', s.name); }}
                  onDragEnd={() => { dnd.item = null; }}
                  onClick={() => use(s.id)}
                >
                  {s.emoji ? <span className="emoji">{s.emoji}</span> : <img src={svgUrl(s.svg!)} alt={s.name} draggable={false} loading="lazy" />}
                </button>
              ))}
            </div>
          </section>
        ))}
        {empty && <p className="hint inline">{q ? `No stickers match “${query}”.` : 'Nothing here yet.'}</p>}
        <p className="hint inline">Click to add at the playhead, or drag onto the timeline. Resize and move it in the player.</p>
      </div>
    </>
  );
}

function ImageSticker({ item }: { item: MediaItem }) {
  return (
    <button
      className="stk photo"
      title={item.name}
      draggable
      onDragStart={(e) => { dnd.item = { type: 'media', media: item }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', item.name); }}
      onDragEnd={() => { dnd.item = null; }}
      onClick={() => addImageSticker(item)}
    >
      <img src={`/media/${encodeURIComponent(item.name)}`} alt="" draggable={false} loading="lazy" />
      <span
        role="button"
        className="stk-del"
        title={`Move to ${trashLabel}`}
        onClick={(e) => { e.stopPropagation(); if (confirm(`Move "${item.name}" to the ${trashLabel}?`)) removeMedia(item); }}
      ><X size={11} /></span>
    </button>
  );
}

