// The Shader Lab: write a video effect, a transition or a generated scene and
// see it move while you type. Left the shaders, middle the code, right the
// picture and its controls. Everything that compiles is in the edit at once.

import { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Copy, FolderInput, FolderOutput, Pause, Play, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { editor, setProject, toast, useEditor } from '../../lib/editor';
import { useStore } from '../../lib/store';
import { cutsOf, targetCut } from '../../lib/library-actions';
import { clipEnd, fpsOf } from '../../lib/project';
import { allSamples } from '../../lib/samples';
import type { ShaderDef, ShaderInput } from '../../lib/shaders';
import { compileErrors } from '../../lib/fx/compile';
import { LabState, closeLab, copyIn, duplicateShader, editShader, lab, labDef, newShader, placeOnClip, placeShader, removeShader, targetClip, valuesAsDefaults } from '../../lib/fx/lab';
import { ShaderPreview, loopOf } from '../../lib/fx/lab-preview';
import { deleteMyShader, loadMyShaders, myShaders, saveMyShaders, savePackFile } from '../../lib/fx/library';
import { dropShader, usersOf } from '../../lib/fx/ops';
import { mergeShaders, readPack, sameShader, writePack } from '../../lib/fx/pack';
import { SHADER_TEMPLATES } from '../../lib/fx/templates';
import { renderFrame } from '../viewer/snapshot';
import { Dialog, CloseButton } from '../Dialog';
import { useMenu } from '../focus';
import { CodeEditor } from './CodeEditor';
import { Field, ParamControls } from './ParamControls';
import './fx.css';

const KIND = { effect: 'Effect', transition: 'Transition', generator: 'Scene' } as const;
const guard = async (f: () => unknown) => { try { await f(); } catch (e) { toast((e as Error).message); } };

export function ShaderLab() {
  const { id, from, drafts, errors: allErrors, values: allValues } = useStore(lab, (s) => s);
  const project = useEditor((s) => s.project);
  const mine = useStore(myShaders, (s) => s.map);
  useEffect(() => { loadMyShaders().catch((e) => toast((e as Error).message)); }, []);

  const inProject = Object.values(project.shaders ?? {});
  // A draft that never compiled has a project shader too (new ones start from a template), so this lists all.
  const def = useMemo(() => labDef(id, from, project), [id, from, project, drafts, mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const readOnly = from === 'mine';
  const errors = (!readOnly && id && allErrors[id]) || [];
  const [part, setPart] = useState('main');
  const [goto, setGoto] = useState<{ line: number } | null>(null);
  useEffect(() => { setPart('main'); setGoto(null); }, [id, from]);
  const pick = (next: string, where: LabState['from']) => lab.set({ id: next, from: where });
  const values = (id && allValues[id]) || {};
  const setValues = (v: Record<string, number>) => id && lab.set({ values: { ...allValues, [id]: { ...values, ...v } } });

  const file = useRef<HTMLInputElement>(null);
  const importFiles = (files: File[]) => guard(async () => {
    for (const f of files.slice(0, 20)) {
      if (f.size > 8_000_000) throw new Error(`${f.name} is too big for a shader pack`);
      const { pack, problems } = readPack(await f.text());
      const ok = pack.shaders.filter((d) => !compileErrors(d).length);
      const bad = pack.shaders.length - ok.length + problems.length;
      if (!ok.length) throw new Error(problems[0] ?? `No shader in ${f.name} works here`);
      const m = mergeShaders(editor.get().project.shaders ?? {}, ok);
      setProject((p) => ({ ...p, shaders: m.shaders }));
      pick(Object.values(m.ids)[0], 'project');
      toast(`Added ${ok.length} shader${ok.length === 1 ? '' : 's'} from ${pack.name}${bad ? `; ${bad} could not be read` : ''}`);
    }
  });
  const exportPack = (list: ShaderDef[], name: string) => guard(async () => {
    const f = await savePackFile(name, writePack({ name, shaders: list }));
    toast(`Saved ${f.file} to Exports`);
  });

  const row = (d: ShaderDef, where: LabState['from']) => (
    <button key={where + d.id} className={'lab-row' + (id === d.id && from === where ? ' on' : '')} aria-current={id === d.id && from === where} onClick={() => pick(d.id, where)}>
      <span className="lab-row-name">{(where === 'project' && drafts[d.id]?.name) || d.name}</span>
      {where === 'project' && drafts[d.id] ? <TriangleAlert size={12} className="lab-warn" aria-label="Has errors" /> : <span className="lab-kind">{KIND[d.kind]}</span>}
    </button>
  );

  return (
    <Dialog label="Shader Lab" className="lab" onClose={closeLab} testid="shader-lab">
      <header className="lab-head">
        <h2>Shader Lab</h2>
        <span className="dim small">Your own effects, transitions and scenes. What compiles is in the edit at once.</span>
        <CloseButton onClick={closeLab} />
      </header>
      <div className="lab-main" onDragOver={(e) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) e.preventDefault(); }} onDrop={(e) => { const fs = [...e.dataTransfer.files]; if (fs.length) { e.preventDefault(); importFiles(fs); } }}>
        <aside className="lab-list">
          <NewMenu />
          <div className="lab-rows">
            <h3>This project</h3>
            {inProject.map((d) => row(d, 'project'))}
            {!inProject.length && <p className="hint inline">None yet. Start from an example with New.</p>}
            <h3>My shaders</h3>
            {Object.values(mine).map((d) => row(d, 'mine'))}
            {!Object.keys(mine).length && <p className="hint inline">Shaders you keep here can be used in every project.</p>}
          </div>
          <div className="lab-list-foot">
            <button className="btn ghost sm" onClick={() => file.current?.click()} title="Add the shaders of a .qvfx file"><FolderInput size={13} /> Import</button>
            <button className="btn ghost sm" disabled={!inProject.length} onClick={() => exportPack(inProject, `${project.name || 'My'} shaders`)} title="Save every shader of this project as one .qvfx file"><FolderOutput size={13} /> Export all</button>
            <input ref={file} type="file" accept=".qvfx,.json" multiple hidden onChange={(e) => { importFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </div>
        </aside>
        {def ? (
          <>
            <Code def={def} readOnly={readOnly} errors={errors} part={part} setPart={setPart} goto={goto} setGoto={setGoto} />
            <aside className="lab-side">
              <Preview def={errors.length ? project.shaders?.[def.id] ?? def : def} values={values} broken={errors.length > 0} />
              <Use def={def} values={values} disabled={errors.length > 0} readOnly={readOnly} />
              <div className="lab-side-scroll">
                <div className="lab-sec">
                  <h3>Controls</h3>
                  {!readOnly && Object.keys(values).length > 0 && (
                    <button className="link" title="New clips start with these values" onClick={() => { editShader(valuesAsDefaults(def, values)); lab.set({ values: { ...allValues, [def.id]: {} } }); }}>Keep as defaults</button>
                  )}
                </div>
                <ParamControls key={from + def.id} def={def} values={values} onValues={setValues} onDef={editShader} readOnly={readOnly} />
                {!readOnly && <Pictures def={def} />}
                {!readOnly && <About def={def} />}
              </div>
              <Manage def={def} readOnly={readOnly} inMine={!!mine[def.id] && sameShader(mine[def.id], def)} hasMine={!!mine[def.id]} broken={errors.length > 0} onExport={() => exportPack([def], def.name)} />
            </aside>
          </>
        ) : (
          <div className="lab-empty">
            <h3>Make a look nobody else has</h3>
            <p className="dim">Start from a working example and change it while it plays.</p>
            <div className="lab-starts">
              {SHADER_TEMPLATES.map((t) => <button key={t.id} className="lab-start" onClick={() => newShader(t)}><b>{t.label}</b><span>{t.hint}</span></button>)}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function NewMenu() {
  const [open, setOpen] = useState(false);
  const ref = useMenu(open, () => setOpen(false));
  return (
    <div className="ratio-menu lab-new" ref={ref}>
      <button className="btn sm full" aria-expanded={open} onClick={() => setOpen(!open)}><Plus size={13} /> New</button>
      {open && (
        <div className="menu">
          {SHADER_TEMPLATES.map((t) => <button key={t.id} className="lab-start" onClick={() => { newShader(t); setOpen(false); }}><b>{t.label}</b><span>{t.hint}</span></button>)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- code

function Code({ def, readOnly, errors, part, setPart, goto, setGoto }: {
  def: ShaderDef; readOnly: boolean; errors: { part: string; line: number; message: string }[]; part: string; setPart: (p: string) => void;
  goto: { line: number } | null; setGoto: (g: { line: number }) => void;
}) {
  const buffers = def.buffers ?? [];
  const at = part === 'main' || part === 'common' || buffers.some((b) => b.name === part) ? part : 'main';
  const text = at === 'main' ? def.glsl : at === 'common' ? def.common ?? '' : buffers.find((b) => b.name === at)!.glsl;
  const set = (s: string) => editShader(at === 'main' ? { ...def, glsl: s } : at === 'common' ? { ...def, common: s || undefined } : { ...def, buffers: buffers.map((b) => (b.name === at ? { ...b, glsl: s } : b)) });
  const buffer = buffers.find((b) => b.name === at);
  const addBuffer = () => {
    let n = 1;
    while (buffers.some((b) => b.name === 'buf' + n) || def.inputs?.some((i) => i.key === 'buf' + n)) n++;
    editShader({ ...def, buffers: [...buffers, { name: 'buf' + n, glsl: `// Drawn before the main part, which reads it with tex(buf${n}, uv).\nvec4 buffer(vec2 uv) {\n  return ${def.kind === 'effect' ? 'src(uv)' : def.kind === 'transition' ? 'from(uv)' : 'vec4(uv, 0.0, 1.0)'};\n}` }] });
    setPart('buf' + n);
  };
  const tab = (id: string, label: string) => (
    <button key={id} role="tab" aria-selected={at === id} className={at === id ? 'on' : ''} onClick={() => setPart(id)}>{label}{errors.some((e) => e.part === id) && <i className="lab-dot" aria-label="has errors" />}</button>
  );
  return (
    <section className="lab-code">
      <div className="lab-tabs">
        <div role="tablist" aria-label="Parts of the shader">
          {tab('main', 'Main')}
          {buffers.map((b) => tab(b.name, b.name))}
          {(def.common !== undefined || at === 'common') && tab('common', 'Shared')}
        </div>
        {!readOnly && <button className="link" onClick={addBuffer} title="A helper picture drawn first: blurs, glows, several passes">+ Buffer</button>}
        {!readOnly && def.common === undefined && <button className="link" onClick={() => { editShader({ ...def, common: '// Functions every part can use.\n' }); setPart('common'); }} title="Functions every part can use">+ Shared code</button>}
        {buffer && !readOnly && (
          <span className="lab-buf">
            <select className="select" aria-label="Size of this buffer" title="Smaller is faster, and softer" value={buffer.scale ?? 1} onChange={(e) => editShader({ ...def, buffers: buffers.map((b) => (b === buffer ? { ...b, scale: Number(e.target.value) } : b)) })}>
              {[...new Set([1, 0.5, 0.25, 0.125, buffer.scale ?? 1])].map((s) => <option key={s} value={s}>{s === 1 ? 'Full size' : `1/${+(1 / s).toFixed(2)} size`}</option>)}
            </select>
            <button className="icon-btn sm" title="Remove this buffer" aria-label="Remove this buffer" onClick={() => { editShader({ ...def, buffers: buffers.filter((b) => b !== buffer) }); setPart('main'); }}><Trash2 size={13} /></button>
          </span>
        )}
      </div>
      <CodeEditor key={def.id + at} value={text} onChange={set} readOnly={readOnly} label="Shader code" goto={goto} errors={errors.filter((e) => e.part === at)} />
      <div className={'lab-status' + (errors.length ? ' bad' : '')} role="status">
        {readOnly ? 'From My shaders. Add it to the project to change it.' : !errors.length ? 'Compiles. The edit uses this version.' : (
          <>
            <b>{errors.length === 1 ? '1 problem' : `${errors.length} problems`}. The edit keeps the last version that worked.</b>
            {errors.slice(0, 6).map((e, i) => (
              <button key={i} onClick={() => { if (e.part !== 'setup') setPart(e.part); if (e.line) setGoto({ line: e.line }); }}>
                <span className="num">{e.part === 'setup' ? 'Setup' : `${e.part === 'main' ? 'Main' : e.part === 'common' ? 'Shared' : e.part}${e.line ? ':' + e.line : ''}`}</span> {e.message}
              </button>
            ))}
          </>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- picture

/** The two pictures to try it on: the edit around the playhead without this shader, or the sample photos. */
async function framesFor(def: ShaderDef): Promise<[ImageBitmap | HTMLImageElement, ImageBitmap | HTMLImageElement]> {
  const samples = new Map<string, HTMLImageElement>(await allSamples());
  const [a, b] = [samples.get('sunset')!, samples.get('lake')!];
  const s = editor.get(), p = { ...dropShader(s.project, def.id), clips: dropShader(s.project, def.id).clips.map((c) => ({ ...c, transition: null })) };
  const end = Math.max(0, ...p.clips.map(clipEnd));
  if (!p.clips.some((c) => c.kind !== 'audio') || end <= 0) return [a, b];
  const shot = async (t: number) => createImageBitmap(await renderFrame({ project: p, t: Math.max(0, Math.min(t, end - 1 / fpsOf(p))), maxSide: 960, type: 'image/jpeg', quality: 0.92 }));
  if (def.kind !== 'transition') return [await shot(s.time), b];
  const cut = targetCut(s.project, s.time, s.selectedTransition) ?? cutsOf(s.project)[0];
  return cut ? [await shot(cut.t - 0.4), await shot(cut.t + 0.4)] : [await shot(s.time), b];
}

function Preview({ def, values, broken }: { def: ShaderDef; values: Record<string, number>; broken: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useEditor((s) => s.project.canvas);
  const [playing, setPlaying] = useState(true);
  const [t, setT] = useState(0);
  const now = useRef({ def, values, playing, t: 0 });
  now.current = { ...now.current, def, values, playing };
  const view = useRef<ShaderPreview | null>(null);
  const loop = loopOf(def);

  useEffect(() => {
    const k = Math.min(1, 720 / Math.max(canvas.w, canvas.h)), w = Math.max(2, Math.round(canvas.w * k / 2) * 2), h = Math.max(2, Math.round(canvas.h * k / 2) * 2);
    let v: ShaderPreview;
    try { v = new ShaderPreview(w, h, canvas.beat); } catch (e) { toast((e as Error).message); return; }
    view.current = v;
    v.canvas.className = 'lab-canvas';
    v.canvas.dataset.testid = 'lab-canvas';
    box.current!.prepend(v.canvas);
    let raf = 0, last = performance.now(), shown = -1;
    const tick = (ms: number) => {
      const n = now.current;
      if (n.playing) n.t = (n.t + Math.min(0.1, (ms - last) / 1000)) % loopOf(n.def);
      last = ms;
      try { v.draw(n.def, n.t, n.values); } catch { /* the next version draws again */ }
      if (Math.abs(n.t - shown) > 0.05) { shown = n.t; setT(n.t); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); v.canvas.remove(); v.dispose(); view.current = null; };
  }, [canvas.w, canvas.h, canvas.beat]);

  useEffect(() => {
    let off = false;
    now.current.t = 0;
    framesFor(def).then(([a, b]) => { if (!off) view.current?.pictures(a, b); }).catch((e) => toast((e as Error).message));
    return () => { off = true; };
  }, [def.id, def.kind, canvas.w, canvas.h, canvas.beat]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="lab-preview">
      <div className="lab-stage" ref={box}>{broken && <span className="lab-old">Last version that worked</span>}</div>
      <div className="lab-play">
        <button className="icon-btn sm" onClick={() => setPlaying(!playing)} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={13} /> : <Play size={13} />}</button>
        <input type="range" aria-label="Preview time" min={0} max={loop} step={0.01} value={Math.min(t, loop)} style={{ ['--from' as string]: '0%', ['--to' as string]: `${(t / loop) * 100}%` }} onChange={(e) => { setPlaying(false); now.current.t = Math.min(loop - 0.001, Number(e.target.value)); setT(now.current.t); }} />
        <span className="num dim">{t.toFixed(1)} s</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- using and keeping it

function Use({ def, values, disabled, readOnly }: { def: ShaderDef; values: Record<string, number>; disabled: boolean; readOnly: boolean }) {
  const project = useEditor((s) => s.project), selection = useEditor((s) => s.selection), picked = useEditor((s) => s.selectedTransition);
  const clip = targetClip(project, selection), cut = def.kind === 'transition' ? targetCut(project, editor.get().time, picked) : null;
  const go = (f: () => unknown) => guard(async () => { await f(); closeLab(); });
  return (
    <div className="lab-use">
      {def.kind === 'effect' && <>
        <button className="btn primary sm" disabled={disabled} onClick={() => go(() => placeShader(def, values))} title="An effect layer at the playhead, over everything below it">Add as a layer</button>
        <button className="btn sm" disabled={disabled || !clip} onClick={() => go(() => placeOnClip(def, clip!.id, values))} title={clip ? 'Only this clip' : 'Select one clip on the timeline first'}>On the selected clip</button>
      </>}
      {def.kind === 'transition' && <button className="btn primary sm" disabled={disabled || !cut} onClick={() => go(() => placeShader(def, values))} title={cut ? '' : 'Put two clips side by side first'}>{cut ? `Put on the cut at ${cut.t.toFixed(1)} s` : 'No cut to put it on yet'}</button>}
      {def.kind === 'generator' && <button className="btn primary sm" disabled={disabled} onClick={() => go(() => placeShader(def, values))}>Add as a clip</button>}
      {readOnly && <button className="btn sm" onClick={() => copyIn(def)}>Add to the project</button>}
    </div>
  );
}

const FROM: { value: ShaderInput['from']; label: string }[] = [
  { value: 'clip', label: 'Clip or file' }, { value: 'matte', label: 'Matte of the clip' }, { value: 'below', label: 'What is below' }, { value: 'previous', label: 'Its last frame' },
];

/** Extra pictures the shader reads. */
function Pictures({ def }: { def: ShaderDef }) {
  const list = def.inputs ?? [];
  const put = (inputs: ShaderInput[]) => editShader({ ...def, inputs: inputs.length ? inputs : undefined });
  const add = () => { let n = 1; while (list.some((i) => i.key === 'pic' + n)) n++; put([...list, { key: 'pic' + n, label: 'Picture ' + n, from: 'clip' }]); };
  return (
    <>
      <div className="lab-sec"><h3>Pictures it reads</h3><button className="link" onClick={add}>+ Picture</button></div>
      {list.map((x, i) => (
        <div key={i} className="lab-pic">
          <Field label="tex( , uv)" value={x.key} onSet={(s) => { const key = s.trim().replace(/\W+/g, '_'); if (key && !list.some((o, j) => j !== i && o.key === key)) put(list.map((o, j) => (j === i ? { ...o, key, label: o.label === o.key ? key : o.label } : o))); }} />
          <select className="select" aria-label={`Where ${x.key} comes from`} value={x.from} onChange={(e) => put(list.map((o, j) => (j === i ? { ...o, from: e.target.value as ShaderInput['from'] } : o)))}>{FROM.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</select>
          <button className="icon-btn sm" onClick={() => put(list.filter((_, j) => j !== i))} title="Remove" aria-label={`Remove ${x.key}`}><X size={13} /></button>
        </div>
      ))}
    </>
  );
}

function About({ def }: { def: ShaderDef }) {
  return (
    <>
      <div className="lab-sec"><h3>About</h3></div>
      <div className="lab-settings plain">
        <Field label="Name" value={def.name} onSet={(name) => name.trim() && editShader({ ...def, name: name.trim() })} />
        <Field label="Group" value={def.category ?? ''} onSet={(s) => editShader({ ...def, category: s.trim() || undefined })} />
        <Field label="Motion blur samples" num value={String(def.samples ?? 1)} onSet={(s) => { const n = Math.round(Number(s)); if (n >= 1 && n <= 64) editShader({ ...def, samples: n > 1 ? n : undefined }); }} />
      </div>
    </>
  );
}

function Manage({ def, readOnly, inMine, hasMine, broken, onExport }: { def: ShaderDef; readOnly: boolean; inMine: boolean; hasMine: boolean; broken: boolean; onExport: () => void }) {
  const users = useEditor((s) => s.project), count = useMemo(() => (readOnly ? 0 : usersOf(users, def.id).length), [users, def.id, readOnly]);
  const [ask, setAsk] = useState(false);
  useEffect(() => setAsk(false), [def.id, readOnly]);
  const remove = () => guard(async () => { if (readOnly) { await deleteMyShader(def.id); lab.set({ id: null, from: 'project' }); } else removeShader(def.id); });
  if (ask) {
    return (
      <div className="lab-manage ask" role="alert">
        <span>{readOnly ? 'Delete it from My shaders?' : count ? `${count} clip${count === 1 ? ' uses' : 's use'} it and will lose it.` : 'Delete this shader?'}</span>
        <button className="btn sm" onClick={() => setAsk(false)}>Cancel</button>
        <button className="btn sm danger" onClick={() => { setAsk(false); remove(); }}>Delete</button>
      </div>
    );
  }
  return (
    <div className="lab-manage">
      {!readOnly && <button className="btn ghost sm" disabled={inMine || broken} onClick={() => guard(async () => { await saveMyShaders([def]); toast(`${def.name} is in My shaders`); })} title="Keep it for every project"><BookmarkPlus size={13} /> {inMine ? 'In My shaders' : hasMine ? 'Update in My shaders' : 'Add to My shaders'}</button>}
      <span className="grow" />
      {!readOnly && <button className="icon-btn sm" onClick={() => duplicateShader(def)} disabled={broken} title="Duplicate" aria-label="Duplicate"><Copy size={13} /></button>}
      <button className="icon-btn sm" onClick={onExport} disabled={broken} title="Export as a .qvfx file" aria-label="Export"><FolderOutput size={13} /></button>
      <button className="icon-btn sm" onClick={() => (count || readOnly ? setAsk(true) : remove())} title={count ? `Delete (used by ${count})` : 'Delete'} aria-label="Delete"><Trash2 size={13} /></button>
    </div>
  );
}
