import { addText, TEXT_PRESETS } from '../../lib/actions';
import { DEFAULT_TEXT } from '../../lib/project';
import { dnd } from '../Timeline';
import { PanelHead } from './PanelHead';

export function TextPanel() {
  return (
    <>
      <PanelHead title="Text" />
      <div className="panel-body">
      <p className="hint">Click a style to add it at the playhead, or drag it onto the timeline. Double-click text in the player to change the words.</p>
      <div className="text-presets">
        {TEXT_PRESETS.map((t) => {
          const st = { ...DEFAULT_TEXT, ...t.style };
          return (
            <button
              key={t.id}
              className="text-preset"
              draggable
              onDragStart={(e) => { dnd.item = { type: 'text', preset: t.id }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', t.label); }}
              onDragEnd={() => { dnd.item = null; }}
              onClick={() => addText(t.id)}
            >
              <span
                className="text-preset-sample"
                style={{
                  fontFamily: st.font,
                  fontWeight: st.bold ? 700 : 400,
                  fontStyle: st.italic ? 'italic' : 'normal',
                  fontSize: Math.min(26, Math.max(12, st.size / 4)),
                  color: st.color,
                  WebkitTextStroke: st.stroke ? `${Math.min(1.5, st.stroke / 4)}px ${st.strokeColor}` : undefined,
                  background: st.background ? st.bgColor : undefined,
                  padding: st.background ? '2px 6px' : undefined,
                  borderRadius: 3,
                  textAlign: st.align,
                }}
              >{st.content.split('\n')[0]}</span>
              <span className="text-preset-label">{t.label}</span>
            </button>
          );
        })}
      </div>
      </div>
    </>
  );
}

