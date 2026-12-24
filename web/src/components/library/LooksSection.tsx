import { useEffect, useMemo, useState } from 'react';
import { getThumbSource, toast, useEditor } from '../../lib/editor';
import { Slider } from '../Controls';
import {
  LOOKS, LOOK_GROUPS, LookGroup, applyLook, gradeAsLook, lookCode, lookOf, lookTargets, lookThumb, parseLookCode, setLookAmount,
} from '../../lib/color/looks';
import { DEFAULT_ADJUST } from '../../lib/project';

// Thumbnails are drawn once per thumbnail frame (thumbRev) and shared by every mount.
let cache: { rev: number; thumbs: Record<string, string> } = { rev: -1, thumbs: {} };
const canvas = document.createElement('canvas');

function useLookThumbs(rev: number): Record<string, string> {
  const [thumbs, setThumbs] = useState(cache.rev === rev ? cache.thumbs : {});
  useEffect(() => {
    if (cache.rev === rev) { setThumbs(cache.thumbs); return; }
    let live = true;
    (async () => {
      const src = getThumbSource();
      canvas.width = src.width; canvas.height = src.height;
      const ctx = canvas.getContext('2d')!;
      const out: Record<string, string> = {};
      ctx.putImageData(src, 0, 0);
      out[''] = canvas.toDataURL('image/jpeg', 0.8);
      for (let i = 0; i < LOOKS.length; i++) {
        ctx.putImageData(lookThumb(src, LOOKS[i].p), 0, 0);
        out[LOOKS[i].id] = canvas.toDataURL('image/jpeg', 0.8);
        if (i % 8 === 7) { await new Promise((r) => setTimeout(r)); if (!live) return; setThumbs({ ...out }); }
      }
      cache = { rev, thumbs: out };
      if (live) setThumbs(out);
    })();
    return () => { live = false; };
  }, [rev]);
  return thumbs;
}

/** Built-in looks: one tap on the selected clips (or the whole edit), Amount, and look codes to share. */
export function LooksSection() {
  const rev = useEditor((s) => s.thumbRev);
  const selection = useEditor((s) => s.selection);
  const clips = useEditor((s) => s.project.clips);
  const [group, setGroup] = useState<LookGroup | null>(null);
  const [pasting, setPasting] = useState<string | null>(null);
  const thumbs = useLookThumbs(rev);

  const { clips: targets, all } = useMemo(() => lookTargets(selection), [selection, clips]);
  const looks = targets.map(lookOf);
  const current = looks[0] && looks.every((l) => l?.id === looks[0]!.id) ? looks[0] : undefined;
  const mixed = !current && looks.some(Boolean);
  const shown = group ? LOOKS.filter((l) => l.group === group) : LOOKS;

  const run = (f: () => number | void) => { try { f(); } catch (e) { toast((e as Error).message); } };

  const copyCode = () => {
    const c = targets[0];
    if (!c) return;
    const code = current ? lookCode(current.name, current.p) : lookCode('My look', gradeAsLook({ ...DEFAULT_ADJUST, ...c.adjust }));
    navigator.clipboard.writeText(code).then(() => toast(current ? `Copied the code for ${current.name}` : 'Copied this clip\'s color as a look code'), () => toast('Couldn\'t copy'));
  };
  const usePasted = () => run(() => {
    const look = parseLookCode(pasting ?? '');
    const n = applyLook({ id: 'code', ...look }, 100);
    setPasting(null);
    toast(`${look.name} on ${n} clip${n === 1 ? '' : 's'}`);
  });

  return (
    <section className="looks">
      <div className="looks-head">
        <h4>Looks</h4>
        <span className="dim small">{!targets.length ? 'Add a clip to try them' : all ? 'On every clip · select clips for just those' : `On ${targets.length} selected clip${targets.length === 1 ? '' : 's'}`}</span>
      </div>
      <div className="chips scroll">
        <button className={group === null ? 'on' : ''} onClick={() => setGroup(null)}>All</button>
        {LOOK_GROUPS.map((g) => <button key={g} className={group === g ? 'on' : ''} onClick={() => setGroup(group === g ? null : g)}>{g}</button>)}
      </div>
      <div className="lut-grid">
        <button className={'lut-card' + (!current && !mixed ? ' on' : '')} disabled={!targets.length} onClick={() => run(() => applyLook(null))}>
          <div className="lut-thumb">{thumbs[''] && <img src={thumbs['']} alt="" />}</div>
          <span>Original</span>
        </button>
        {shown.map((l) => (
          <button key={l.id} className={'lut-card' + (current?.id === l.id ? ' on' : '')} disabled={!targets.length} onClick={() => run(() => applyLook(l.id, current?.id === l.id ? current.amount : 100))} title={`${l.group}: ${l.name}`}>
            <div className="lut-thumb">{thumbs[l.id] ? <img src={thumbs[l.id]} alt="" /> : null}</div>
            <span>{l.name}</span>
          </button>
        ))}
      </div>
      {current && (
        <div className="looks-amount">
          <Slider label={`${current.name} amount`} value={current.amount} min={0} max={100} defaultValue={100} format={(v) => `${Math.round(v)}%`} onChange={(v) => setLookAmount(Math.max(1, v))} />
        </div>
      )}
      {mixed && <p className="hint inline">The clips have different looks. Pick one to give them all the same look.</p>}
      <div className="looks-share">
        <button className="btn sm ghost" disabled={!targets.length} onClick={copyCode} title="A short text code anyone can paste into Quick Video Editor">Copy look code</button>
        <button className="btn sm ghost" disabled={!targets.length} onClick={() => setPasting(pasting === null ? '' : null)}>Paste a code</button>
      </div>
      {pasting !== null && (
        <div className="looks-paste">
          <input autoFocus placeholder="QVE-LOOK1:…" value={pasting} onChange={(e) => setPasting(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') usePasted(); if (e.key === 'Escape') setPasting(null); }} />
          <button className="btn sm" disabled={!pasting.trim()} onClick={usePasted}>Apply</button>
        </div>
      )}
    </section>
  );
}
