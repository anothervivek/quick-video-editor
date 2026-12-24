import { app } from '../../lib/appState';
import { settings, updateSettings } from '../../lib/settings';

/** Show the tour once, on first run, as soon as the editor is on screen. */
export function maybeStartTour() {
  const go = () => {
    if (settings.get().tourDone || app.get().tourOpen) return true;
    if (app.get().homeOpen) return false;
    app.set({ tourOpen: true });
    return true;
  };
  if (go()) return;
  const unsub = app.subscribe(() => { if (go()) unsub(); });
}

export function finishTour() {
  app.set({ tourOpen: false });
  if (!settings.get().tourDone) updateSettings({ tourDone: true });
}
