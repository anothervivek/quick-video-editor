import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { captureThumbSource, getThumbSource, toast, useEditor } from '../../lib/editor';
import { activeVideo } from '../../lib/engine';
import { useStore } from '../../lib/store';
import { Slider } from '../Controls';
import {
  LOOKS, LOOK_GROUPS, LookParams, applyLook, deleteMyLook, gradeAsLook, installPack, loadMyLooks, lookCode, lookOf, lookTargets, lookThumb,
  myLooks, packText, parseLookCode, saveMyLook, setLookAmount,
} from '../../lib/color/looks';
import { DEFAULT_ADJUST } from '../../lib/project';

type Card = { id: string; name: string; p: LookParams; mine?: boolean };

// Thumbnails per thumbnail frame (thumbRev), shared by every mount; my looks are keyed by their settings.
const cache = new Map<string, string>();
let cacheRev = -1;
const canvas = document.createElement('canvas');
const keyOf = (c: Card) => (c.mine ? 'm:' + JSON.stringify(c.p) : c.id);

function useThumbs(rev: number, cards: Card[]): Record<string, string> {
  const [, bump] = useState(0);
  const want = cards.map(keyOf).join('|');
  useEffect(() => {
    if (cacheRev !== rev) { cache.clear(); cacheRev = rev; }
    let live = true;
    (async () => {
      const src = getThumbSource();
      canvas.width = src.width; canvas.height = src.height;
      const ctx = canvas.getContext('2d')!;
      if (!cache.has('')) { ctx.putImageData(src, 0, 0); cache.set('', canvas.toDataURL('image/jpeg', 0.8)); }
      let n = 0;
      for (const c of cards) {
        const k = keyOf(c);
        if (cache.has(k)) continue;
        ctx.putImageData(lookThumb(src, c.p), 0, 0);
        cache.set(k, canvas.toDataURL('image/jpeg', 0.8));
        if (++n % 8 === 0) { await new Promise((r) => setTimeout(r)); if (!live) return; bump((x) => x + 1); }
      }
      if (live) bump((x) => x + 1);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, want]);
  return Object.fromEntries([['', cache.get('') ?? ''], ...cards.map((c) => [c.id, cache.get(keyOf(c)) ?? ''])]);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Built-in and saved looks: one tap on the selected clips (or the whole edit), Amount, codes and packs to share. */
export function LooksSection() {
  const rev = useEditor((s) => s.thumbRev);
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
  const thumbs = useThumbs(rev, cards);

  const { clips: targets, all } = useMemo(() => lookTargets(selection), [selection, clips]);
  const looks = targets.map(lookOf);
  const current = looks[0] && looks.every((l) => l?.id === looks[0]!.id) ? looks[0] : undefined;
  const mixed = !current && looks.some(Boolean);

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
    if (!Object.keys(p).length) throw new Error('This clip has no color changes to save yet');
    const l = await saveMyLook(text || 'My look', p);
    setPanel(null);
    toast(`Saved "${l.name}" to My looks`);
  });
  const paste = () => run(async () => {
    if (/QVE-LOOK1:/.test(text) && (text.match(/QVE-LOOK1:/g) ?? []).length === 1) {
      const look = parseLookCode(text);
      const n = applyLook({ id: 'code', ...look }, 100);
      toast(`${look.name} on ${n} clip${n === 1 ? '' : 's'}`);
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
    <div key={l.id} className={'lut-card' + (current?.id === l.id ? ' on' : '')} role="button" tabIndex={0} aria-disabled={!targets.length}
      onClick={() => targets.length && run(() => applyLook({ id: l.id, name: l.name, p: l.p }, current?.id === l.id ? current.amount : 100))}
      onKeyDown={(e) => { if (e.key === 'Enter' && targets.length) run(() => applyLook({ id: l.id, name: l.name, p: l.p }, 100)); }} title={l.name}>
      <div className="lut-thumb">{thumbs[l.id] ? <img src={thumbs[l.id]} alt="" /> : null}</div>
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
        <button className="icon-btn look-frame" title="Show the looks on the frame under the playhead" onClick={() => { const v = activeVideo(); if (v) captureThumbSource(v); else toast('Move the playhead over a video clip first'); }}><RefreshCw size={12} /></button>
        <span className="dim small">{!targets.length ? 'Add a clip to try them' : all ? 'On every clip · select clips for just those' : `On ${targets.length} selected clip${targets.length === 1 ? '' : 's'}`}</span>
      </div>
      <div className="chips scroll">
        <button className={group === null ? 'on' : ''} onClick={() => setGroup(null)}>All</button>
        {mine.length > 0 && <button className={group === 'Mine' ? 'on' : ''} onClick={() => setGroup(group === 'Mine' ? null : 'Mine')}>Mine</button>}
        {LOOK_GROUPS.map((g) => <button key={g} className={group === g ? 'on' : ''} onClick={() => setGroup(group === g ? null : g)}>{g}</button>)}
      </div>
      <div className="lut-grid">
        {group !== 'Mine' && (
          <div className={'lut-card' + (!current && !mixed ? ' on' : '')} role="button" tabIndex={0} aria-disabled={!targets.length} onClick={() => targets.length && run(() => applyLook(null))}>
            <div className="lut-thumb">{thumbs[''] && <img src={thumbs['']} alt="" />}</div>
            <span>Original</span>
          </div>
        )}
        {cards.map(card)}
      </div>
      {current && (
        <div className="looks-amount">
          <Slider label={`${current.name} amount`} value={current.amount} min={0} max={100} defaultValue={100} format={(v) => `${Math.round(v)}%`} onChange={(v) => setLookAmount(Math.max(1, v))} />
        </div>
      )}
      {mixed && <p className="hint inline">The clips have different looks. Pick one to give them all the same look.</p>}
      <div className="looks-share">
        <button className={'btn sm ghost' + (panel === 'save' ? ' on' : '')} disabled={!targets.length} onClick={() => open('save')} title="Keep this clip's color as one of your looks">Save look</button>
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
