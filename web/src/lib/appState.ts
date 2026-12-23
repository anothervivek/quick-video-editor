// Window-level UI state outside the edit: home screen, settings, guided tour.
// Not part of undo or the autosaved session.

import { createStore, useStore } from './store';

export type SettingsTab = 'general' | 'preview' | 'export' | 'shortcuts' | 'assistants' | 'about';

export interface AppState {
  homeOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  tourOpen: boolean;
}

export const app = createStore<AppState>({ homeOpen: false, settingsOpen: false, settingsTab: 'general', tourOpen: false });
export const useApp = <U>(sel: (s: AppState) => U) => useStore(app, sel);

export function openSettings(tab?: SettingsTab) {
  app.set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab }));
}
