import { PanelHead } from './PanelHead';

/** Captions library. */
export function CaptionsPanel() {
  return (
    <>
      <PanelHead title="Captions" />
      <div className="panel-body">
        <p className="hint">Captions from speech.</p>
      </div>
    </>
  );
}
