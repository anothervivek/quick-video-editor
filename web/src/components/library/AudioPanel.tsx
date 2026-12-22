import { PanelHead } from './PanelHead';

/** Audio library. */
export function AudioPanel() {
  return (
    <>
      <PanelHead title="Audio" />
      <div className="panel-body">
        <p className="hint">Music, sound effects and voiceover.</p>
      </div>
    </>
  );
}
