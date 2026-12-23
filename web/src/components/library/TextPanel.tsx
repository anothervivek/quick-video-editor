import { ReactNode, useEffect, useState } from 'react';
import { Plus, Type } from 'lucide-react';
import { addText } from '../../lib/actions';
import { TextStyle } from '../../lib/project';
import { renderTextCanvas, textLayout, TextDrawOpts } from '../../lib/layout';
import { ANIMATIONS } from '../../lib/animations';
import { LOOK_GROUPS, TEXT_LOOKS, TITLES, TextLook, TitleTemplate, lookStyle, titleClips } from '../../lib/text-styles';
import { TEMPLATES, TEMPLATE_GROUPS, TEMPLATE_PREFIX, Template, TemplateGroup, insertTemplate, templateThumb } from '../../lib/templates';
import { useEditor } from '../../lib/editor';
import { dnd } from '../Timeline';
import { Segmented } from '../Controls';
import { PanelHead } from './PanelHead';
import './TextPanel.css';

// ---------------------------------------------------------------- thumbnails

const thumbCache = new Map<string, string>();
const SQUARE = { w: 1080, h: 1080 };

/** A text style drawn by the real text renderer, fitted into w×h CSS px. */
export function TextThumb({ id, style, w, h, opts }: { id: string; style: TextStyle; w: number; h: number; opts?: TextDrawOpts }) {
  const key = `${id}:${w}x${h}:${JSON.stringify(style)}`;
  const [url, setUrl] = useState(() => thumbCache.get(key) ?? '');
  useEffect(() => {
    const hit = thumbCache.get(key);
    if (hit) { setUrl(hit); return; }
    let live = true;
    // Let the first paint happen before drawing a whole grid.
    const job = requestAnimationFrame(() => {
      if (!live) return;
      const L = textLayout(style, SQUARE);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const k = Math.min((w - 10) / L.w, (h - 10) / L.h, 1) * dpr;
      const data = renderTextCanvas(style, SQUARE, k, opts).toDataURL();
      thumbCache.set(key, data);
      if (thumbCache.size > 400) thumbCache.delete(thumbCache.keys().next().value!);
      setUrl(data);
    });
    return () => { live = false; cancelAnimationFrame(job); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return url ? <img className="text-thumb-img" src={url} alt="" draggable={false} /> : <span className="text-thumb-img" />;
}

const animName = (id?: string) => ANIMATIONS.find((a) => a.id === id)?.name;

export function lookHint(l: TextLook) {
  const a = animName(l.anim?.in?.id);
  return a ? `${l.name} · ${a.toLowerCase()} in` : l.name;
}

/** Karaoke looks show their second word lit. */
export const lookOpts = (l: TextLook): TextDrawOpts | undefined => (l.style.highlight ? { activeWord: 1 } : undefined);

function titlePreview(t: TitleTemplate): TextStyle {
  const clips = titleClips(t, 3);
  if (clips.length === 1) return clips[0].text;
  // Several clips in sequence: show them side by side in the first clip's style.
  return { ...clips[0].text, content: clips.map((c) => c.text.content).join('  '), size: Math.min(...clips.map((c) => c.text.size)) };
}

// ---------------------------------------------------------------- panel

function Card({ id, label, hint, children, wide }: { id: string; label: string; hint: string; children: ReactNode; wide?: boolean }) {
  return (
    <button
      className={'text-card' + (wide ? ' wide' : '')}
      draggable
      title={`${hint}\nClick to add at the playhead, or drag onto the timeline`}
      onDragStart={(e) => { dnd.item = { type: 'text', preset: id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', label); }}
      onDragEnd={() => { dnd.item = null; }}
      onClick={() => addText(id)}
    >
      <span className="text-card-art">{children}</span>
      <span className="text-card-label">{label}</span>
    </button>
  );
}

type Tab = 'templates' | 'styles' | 'titles';

/** A template's finished look, drawn in the canvas' shape. */
function TemplateThumb({ t, tall }: { t: Template; tall: boolean }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true;
    const job = requestAnimationFrame(() => { templateThumb(t, tall ? 135 : 240, tall ? 240 : 135).then((u) => { if (live) setUrl(u); }); });
    return () => { live = false; cancelAnimationFrame(job); };
  }, [t, tall]);
  return url ? <img className="tpl-thumb-img" src={url} alt="" draggable={false} /> : <span className="tpl-thumb-img" />;
}

function TemplatesTab() {
  const [group, setGroup] = useState<TemplateGroup | 'all'>(() => (localStorage.getItem('qve.tplGroup') as TemplateGroup) || 'all');
  useEffect(() => { localStorage.setItem('qve.tplGroup', group); }, [group]);
  const tall = useEditor((s) => s.project.canvas.h > s.project.canvas.w * 1.2);
  const list = group === 'all' ? TEMPLATES : TEMPLATES.filter((t) => t.group === group);
  return (
    <>
      <div className="chips text-groups">
        <button className={group === 'all' ? 'on' : ''} onClick={() => setGroup('all')}>All</button>
        {TEMPLATE_GROUPS.map((g) => <button key={g.id} className={group === g.id ? 'on' : ''} onClick={() => setGroup(g.id)}>{g.name}</button>)}
      </div>
      <div className={'tpl-grid' + (tall ? ' tall' : '')}>
        {list.map((t) => (
          <button
            key={t.id}
            className="tpl-card"
            draggable
            title={`${t.name} · ${t.els.length} layers, animated\nClick to add at the playhead, or drag onto the timeline`}
            onDragStart={(e) => { dnd.item = { type: 'text', preset: TEMPLATE_PREFIX + t.id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', t.name); }}
            onDragEnd={() => { dnd.item = null; }}
            onClick={() => insertTemplate(t.id)}
          >
            <span className="tpl-art"><TemplateThumb t={t} tall={tall} /></span>
            <span className="text-card-label">{t.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

export function TextPanel() {
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('qve.textTab') as Tab) || 'templates');
  const [group, setGroup] = useState<string>('all');
  useEffect(() => { localStorage.setItem('qve.textTab', tab); }, [tab]);
  const looks = group === 'all' ? TEXT_LOOKS : TEXT_LOOKS.filter((l) => l.group === group);
  return (
    <>
      <PanelHead title="Text" />
      <div className="panel-body text-panel">
        <button
          className="text-add"
          draggable
          onDragStart={(e) => { dnd.item = { type: 'text', preset: 'clean' }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', 'Text'); }}
          onDragEnd={() => { dnd.item = null; }}
          onClick={() => addText('clean')}
          title="Add plain text at the playhead"
        >
          <span className="text-add-icon"><Type size={18} /></span>
          <span className="text-add-copy"><b>Add text</b><span className="dim small">Plain white title at the playhead</span></span>
          <Plus size={16} className="dim" />
        </button>

        <Segmented<Tab> value={tab} onChange={setTab} options={[{ value: 'templates', label: 'Templates' }, { value: 'styles', label: 'Styles' }, { value: 'titles', label: 'Titles' }]} />

        {tab === 'templates' ? <TemplatesTab /> : tab === 'styles' ? (
          <>
            <div className="chips text-groups">
              <button className={group === 'all' ? 'on' : ''} onClick={() => setGroup('all')}>All</button>
              {LOOK_GROUPS.map((g) => (
                <button key={g.id} className={group === g.id ? 'on' : ''} onClick={() => setGroup(g.id)}>{g.name}</button>
              ))}
            </div>
            <div className="text-grid">
              {looks.map((l) => (
                <Card key={l.id} id={l.id} label={l.name} hint={lookHint(l)}>
                  <TextThumb id={l.id} style={lookStyle(l)} w={120} h={68} opts={lookOpts(l)} />
                </Card>
              ))}
            </div>
          </>
        ) : (
          <div className="text-grid titles">
            {TITLES.map((t) => (
              <Card key={t.id} id={t.id} label={t.name} hint={t.clips.length > 1 ? `${t.name} · ${t.clips.length} clips in a row` : t.name} wide>
                <TextThumb id={'title:' + t.id} style={titlePreview(t)} w={120} h={72} />
              </Card>
            ))}
          </div>
        )}
        <p className="hint">{tab === 'templates'
          ? 'Templates add a few text and shape clips that animate together. They stay selected as a group: edit the words in the inspector, or click one part to change it.'
          : 'Click to add at the playhead, or drag onto the timeline. Restyle any text later from the inspector.'}</p>
      </div>
    </>
  );
}
