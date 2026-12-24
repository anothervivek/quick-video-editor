import { useEffect, useMemo, useRef, useState } from 'react';
import { toast, useEditor } from '../../lib/editor';
import { clearFilter, tapFilter, useActiveFilter } from '../../lib/filters';
import { sampleFor, sampleThumb } from '../../lib/samples';
import { useStore } from '../../lib/store';
import { dnd } from '../Timeline';
import {
  LOOKS, LOOK_GROUPS, LookParams, deleteMyLook, gradeAsLook, installPack, loadMyLooks, lookCode, lookOf, lookTargets, lookThumb,
  myLooks, packText, parseLookCode, saveMyLook,
} from '../../lib/color/looks';
import { DEFAULT_ADJUST } from '../../lib/project';

type Card = { id: string; name: string; p: LookParams; group?: string; mine?: boolean };

// Thumbnails, shared by every mount; my looks are keyed by their settings.
const cache = new Map<string, string>();
const canvas = document.createElement('canvas');
const keyOf = (c: Card) => (c.mine ? 'm:' + JSON.stringify(c.p) : c.id);

function useThumbs(cards: Card[]): Record<string, string> {
  const [, bump] = useState(0);
  const want = cards.map(keyOf).join('|');
  useEffect(() => {
    let live = true;
    (async () => {
      const plain = await sampleThumb('lake');
      if (!live) return;
      canvas.width = plain.width; canvas.height = plain.height;
      const ctx = canvas.getContext('2d')!;
      if (!cache.has('')) { ctx.putImageData(plain, 0, 0); cache.set('', canvas.toDataURL('image/jpeg', 0.8)); }
      let n = 0;
      for (const c of cards) {
        const k = keyOf(c);
        if (cache.has(k)) continue;
        const thumb = lookThumb(await sampleThumb(sampleFor(c.id, c.group)), c.p);
        ctx.putImageData(thumb, 0, 0);
        cache.set(k, canvas.toDataURL('image/jpeg', 0.8));
        if (++n % 8 === 0) { await new Promise((r) => setTimeout(r)); if (!live) return; bump((x) => x + 1); }
      }
      if (live) bump((x) => x + 1);
    })().catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
  return Object.fromEntries([['', cache.get('') ?? ''], ...cards.map((c) => [c.id, cache.get(keyOf(c)) ?? ''])]);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Built-in and saved looks: tap or drag one onto the timeline as a filter layer; codes and packs to share. */
export function LooksSection() {
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const mine = useStore(myLooks, (s) => s.list);
  const loaded = useStore(myLooks, (s) => s.loaded);
  const [group, setGroup] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | 'save' | 'paste'>(null);
  const [text, setText] = useState('');
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!loaded) loadMyLooks(); }, [loaded]);

  const mineCards: Card[] = useMemo(() => mine.map((l) => ({ ...l, mine: true })), [mine]);
  const cards: Card[] = group === 'Mine' ? mineCards : group ? LOOKS.filter((l) => l.group === group) : [...mineCards, ...LOOKS];
  const thumbs = useThumbs(cards);

  const layer = useActiveFilter();
  // Older edits (and the assistant) keep looks on the clips themselves.
  const targets = useMemo(() => (layer ? [layer] : lookTargets(selection).clips), [layer, selection, clips]);
  const current = lookOf(targets[0]);

  const run = async (f: () => unknown) => { try { await f(); } catch (e) { toast((e as Error).message); } };
  const open = (p: typeof panel) => { setPanel(panel === p ? null : p); setText(p === 'save' ? (current?.name && current.id.startsWith('my-') ? current.name : '') : ''); };

  /** What "Save" and "Copy code" capture: the clip's whole grade as it looks now. */
  const visibleGrade = () => gradeAsLook({ ...DEFAULT_ADJUST, ...targets[0]?.adjust });

  const copyCode = () => {
    if (!targets[0]) return;
    const code = current && current.amount === 100 ? lookCode(current.name, current.p) : lookCode(current?.name ?? 'My look', visibleGrade());
    navigator.clipboard.writeText(code).then(() => toast('Look code copied. Anyone can paste it into Quick Video Editor'), () => toast('Couldn\'t copy'));
  };
  const save = () => run(async () => {
    const p = visibleGrade();
    if (!Object.keys(p).length) throw new Error('There is no look here to save yet');
    const l = await saveMyLook(text || 'My look', p);
    setPanel(null);
    toast(`Saved “${l.name}” to My looks`);
  });
  const paste = () => run(async () => {
    if (/QVE-LOOK1:/.test(text) && (text.match(/QVE-LOOK1:/g) ?? []).length === 1) {
      const look = parseLookCode(text);
      tapFilter({ look: { id: 'code', ...look } });
      toast(`Added “${look.name}” to the timeline`);
    } else {
      const n = await installPack(text);
      setGroup('Mine');
      toast(`Added ${n} look${n === 1 ? '' : 's'} to My looks`);
    }
    setPanel(null);
  });
  const installFiles = (files: File[]) => run(async () => {
    let n = 0;
    for (const f of files.slice(0, 20)) { if (f.size > 1_000_000) throw new Error(`${f.name} is too big for a look pack`); n += await installPack(await f.text()); }
    setGroup('Mine');
    toast(`Added ${n} look${n === 1 ? '' : 's'} to My looks`);
  });

  const card = (l: Card) => (
    <div key={l.id} className={'lut-card' + (current?.id === l.id ? ' on' : '')} role="button" tabIndex={0} title={l.name} draggable
      onDragStart={(e) => { dnd.item = { type: 'filter', filter: { look: { id: l.id, name: l.name, p: l.p } } }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', l.name); }}
      onDragEnd={() => { dnd.item = null; }}
      onClick={(e) => tapFilter({ look: { id: l.id, name: l.name, p: l.p } }, e.shiftKey)}
      onKeyDown={(e) => { if (e.key === 'Enter') tapFilter({ look: { id: l.id, name: l.name, p: l.p } }, e.shiftKey); }}>
      <div className="lut-thumb">{thumbs[l.id] ? <img src={thumbs[l.id]} alt="" draggable={false} /> : null}</div>
      <span>{l.name}</span>
      {l.mine && <button className="look-del" title={`Delete "${l.name}"`} onClick={(e) => { e.stopPropagation(); run(() => deleteMyLook(l.id)); }}>×</button>}
    </div>
  );

  return (
    <section
      className={'looks' + (over ? ' drop-over' : '')}
      onDragOver={(e) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { const fs = [...e.dataTransfer.files].filter((f) => /\.(qvelooks|json|txt)$/i.test(f.name)); if (!fs.length) return; e.preventDefault(); e.stopPropagation(); setOver(false); installFiles(fs); }}
    >
      <div className="looks-head">
        <h4>Looks</h4>
      </div>
      <div className="chips scroll">
        <button className={group === null ? 'on' : ''} onClick={() => setGroup(null)}>All</button>
        {mine.length > 0 && <button className={group === 'Mine' ? 'on' : ''} onClick={() => setGroup(group === 'Mine' ? null : 'Mine')}>Mine</button>}
        {LOOK_GROUPS.map((g) => <button key={g} className={group === g ? 'on' : ''} onClick={() => setGroup(group === g ? null : g)}>{g}</button>)}
      </div>
      <div className="lut-grid">
        {group !== 'Mine' && (
          <div className={'lut-card' + (!current && !targets[0]?.adjust?.lut.id ? ' on' : '')} role="button" tabIndex={0} title="Take the filter off" onClick={clearFilter}>
            <div className="lut-thumb">{thumbs[''] && <img src={thumbs['']} alt="" />}</div>
            <span>None</span>
          </div>
        )}
        {cards.map(card)}
      </div>
      <div className="looks-share">
        <button className={'btn sm ghost' + (panel === 'save' ? ' on' : '')} disabled={!targets.length} onClick={() => open('save')} title="Keep this color as one of your looks">Save look</button>
        <button className="btn sm ghost" disabled={!targets.length} onClick={copyCode} title="A short text code anyone can paste into Quick Video Editor">Copy code</button>
        <button className={'btn sm ghost' + (panel === 'paste' ? ' on' : '')} onClick={() => open('paste')} title="Paste a look code, or install a look pack">Add looks</button>
      </div>
      {panel === 'save' && (
        <div className="looks-paste">
          <input autoFocus placeholder="Name, e.g. Beach day" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(); if (e.key === 'Escape') setPanel(null); }} />
          <button className="btn sm" onClick={save}>Save</button>
        </div>
      )}
      {panel === 'paste' && (
        <>
          <div className="looks-paste">
            <input autoFocus placeholder="Paste a look code (QVE-LOOK1:…)" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && text.trim()) paste(); if (e.key === 'Escape') setPanel(null); }} />
            <button className="btn sm" disabled={!text.trim()} onClick={paste}>Add</button>
          </div>
          <p className="hint inline">
            Or <button className="link" onClick={() => file.current?.click()}>open a look pack</button> (.qvelooks), or drop one here.
            {mine.length > 0 && <> <button className="link" onClick={() => download('My looks.qvelooks', packText())}>Export my {mine.length} look{mine.length === 1 ? '' : 's'}</button> as a pack.</>}
          </p>
          <input ref={file} type="file" accept=".qvelooks,.json,.txt" multiple hidden onChange={(e) => { installFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </>
      )}
    </section>
  );
}
