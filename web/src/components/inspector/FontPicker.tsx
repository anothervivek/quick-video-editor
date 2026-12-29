// The font field of the text inspector: a button in the font's own letters, and
// a searchable list of the fonts that come with the app and those installed on
// this computer. Only the rows in view are drawn, so hundreds of fonts are fine.

import { KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { BUNDLED, FONT_CATEGORIES, FontCategory, firstFamily, fontStore, fontValue, installedFonts, needFont } from '../../lib/fonts';
import { FONTS } from '../../lib/layout';
import { isMac, thisComputer } from '../../lib/platform';
import { useStore } from '../../lib/store';
import { Popover } from '../timeline/Popover';
import './FontPicker.css';

interface Item { name: string; value: string; cat?: FontCategory; mine?: boolean }
type Group = 'all' | 'recent' | 'mine' | FontCategory;

const ROW = 34, HEIGHT = 306;
const RECENT = 'qve.fonts.recent';
const recents = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { return []; } };

const OURS: Item[] = BUNDLED.map((f) => ({ name: f.name, value: fontValue(f.name), cat: f.cat }));
/** Apple's own that the system keeps out of its list of fonts. */
const APPLE: Item[] = isMac ? FONTS.filter((f) => /^(SF|New York)/.test(f.label)).map((f) => ({ name: f.label, value: f.value, mine: true })) : [];
const az = (a: Item, b: Item) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The name shown for a stored font. */
export const fontName = (value: string) => FONTS.find((f) => f.value === value)?.label ?? firstFamily(value);

function Row({ item, on, active, onPick, onHover }: { item: Item; on: boolean; active: boolean; onPick: () => void; onHover: () => void }) {
  useEffect(() => { needFont({ font: item.value, bold: false, content: item.name }); }, [item]);
  return (
    <button className={'font-row' + (on ? ' on' : '') + (active ? ' active' : '')} role="option" aria-selected={on} tabIndex={-1} onClick={onPick} onPointerMove={onHover} title={item.name}>
      <span className="font-row-sample" style={{ fontFamily: item.value }}>{item.name}</span>
      {item.mine && <span className="font-row-tag">{isMac ? 'Mac' : 'PC'}</span>}
    </button>
  );
}

function FontList({ value, onPick }: { value: string; onPick: (value: string) => void }) {
  const [mine, setMine] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<Group>('all');
  const [top, setTop] = useState(0);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const [recent] = useState(recents);

  useEffect(() => {
    const ours = new Set(OURS.map((f) => f.name.toLowerCase()));
    installedFonts()
      .then((names) => setMine([...APPLE, ...names.filter((n) => !ours.has(n.toLowerCase())).map((name) => ({ name, value: fontValue(name), mine: true }))]))
      .catch((e) => { setMine(APPLE); setError((e as Error).message); });
  }, []);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const every = [...OURS, ...(mine ?? [])];
    if (q) return every.filter((f) => f.name.toLowerCase().includes(q)).sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || az(a, b));
    if (group === 'recent') return recent.flatMap((n) => every.find((f) => f.name === n) ?? []);
    if (group === 'mine') return [...(mine ?? [])].sort(az);
    return (group === 'all' ? every : every.filter((f) => f.cat === group)).sort(az);
  }, [query, group, mine, recent]);

  const now = fontName(value);
  const scrollTo = (i: number) => {
    const el = list.current;
    if (!el || i < 0) return;
    if (i * ROW < el.scrollTop) el.scrollTop = i * ROW;
    else if ((i + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (i + 1) * ROW - el.clientHeight;
  };
  // A new list starts at the font in use, or at the top.
  const count = items.length;
  useEffect(() => {
    const i = query ? 0 : items.findIndex((f) => f.name === now);
    setActive(i);
    if (list.current) list.current.scrollTop = Math.max(0, i * ROW - HEIGHT / 2 + ROW);
  }, [query, group, count]); // eslint-disable-line react-hooks/exhaustive-deps

  const key = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step) {
      e.preventDefault();
      const i = Math.max(0, Math.min(items.length - 1, active + step));
      setActive(i); scrollTo(i);
    } else if (e.key === 'Enter' && items[active]) { e.preventDefault(); onPick(items[active].value); }
  };

  const first = Math.max(0, Math.floor(top / ROW) - 3), last = Math.min(items.length, Math.ceil((top + HEIGHT) / ROW) + 3);
  const groups: { id: Group; name: string }[] = [
    { id: 'all', name: 'All' }, ...(recent.length ? [{ id: 'recent' as const, name: 'Recent' }] : []), { id: 'mine', name: thisComputer.replace(/^this/, 'This') }, ...FONT_CATEGORIES,
  ];
  return (
    <div className="font-list" onKeyDown={key}>
      <label className="font-search"><Search size={13} /><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${OURS.length + (mine?.length ?? 0)} fonts`} aria-label="Search fonts" /></label>
      <div className="chips">
        {groups.map((g) => <button key={g.id} className={!query && group === g.id ? 'on' : ''} onClick={() => { setQuery(''); setGroup(g.id); }}>{g.name}</button>)}
      </div>
      <div className="font-rows" role="listbox" aria-label="Fonts" ref={list} style={{ height: HEIGHT }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        <div style={{ height: items.length * ROW, position: 'relative' }}>
          <div style={{ position: 'absolute', top: first * ROW, left: 0, right: 0 }}>
            {items.slice(first, last).map((f, i) => (
              <Row key={(f.mine ? 'm:' : '') + f.name} item={f} on={f.name === now} active={first + i === active} onPick={() => onPick(f.value)} onHover={() => setActive(first + i)} />
            ))}
          </div>
        </div>
        {!items.length && <p className="hint">{group === 'mine' && !mine && !query ? 'Reading your fonts…' : 'No font with that name.'}</p>}
      </div>
      {error && <p className="hint">Couldn't read the fonts on {thisComputer}: {error}</p>}
    </div>
  );
}

export function FontPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useStore(fontStore, (s) => s.epoch);
  useEffect(() => { needFont({ font: value, bold: false, content: fontName(value) }); }, [value]);
  const pick = (font: string) => {
    localStorage.setItem(RECENT, JSON.stringify([fontName(font), ...recents().filter((n) => n !== fontName(font))].slice(0, 12)));
    onChange(font);
    setAt(null);
    button.current?.focus();
  };
  return (
    <>
      <button
        ref={button} className="font-button" title="Font" aria-haspopup="listbox" aria-expanded={!!at}
        onClick={() => { const r = button.current!.getBoundingClientRect(); setAt(at ? null : { x: r.left, y: r.top, w: r.width, h: r.height }); }}
      >
        <span style={{ fontFamily: value }}>{fontName(value)}</span><ChevronDown size={14} />
      </button>
      {at && <Popover anchor={at} onClose={() => setAt(null)} className="font-pop"><FontList value={value} onPick={pick} /></Popover>}
    </>
  );
}
