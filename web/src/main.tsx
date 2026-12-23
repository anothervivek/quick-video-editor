import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { editor, setProject } from './lib/editor';
import * as actions from './lib/actions';
import * as engine from './lib/engine';
import * as project from './lib/project';
import * as rendererMod from './lib/renderer';
import * as effects from './lib/effects';
import * as transitions from './lib/transitions';
import './lib/ai';
import * as exporter from './lib/exporter';
import * as timeline from './lib/timeline-actions';
import * as compose from './lib/compose';
import * as textStyles from './lib/text-styles';
import * as stickers from './lib/stickers';
import * as animations from './lib/animations';
import * as appState from './lib/appState';
import * as settings from './lib/settings';
import * as keymap from './lib/keymap';
import * as exportQueue from './lib/exportQueue';
import * as proxy from './lib/proxy';

// Handle for automated checks (Electron snapshot runs) and the console.
(window as unknown as { __qveDebug: unknown }).__qveDebug = {
  editor, setProject, actions, engine, project, renderer: rendererMod, effects, transitions, exporter, timeline,
  appState, settings, keymap, exportQueue, proxy, compose, textStyles, stickers, animations,
};

createRoot(document.getElementById('root')!).render(<App />);
