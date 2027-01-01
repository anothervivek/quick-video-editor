// window.__qveDebug: the editor's modules, for automated checks (Electron
// snapshot runs, tests/e2e) and the console.

import { editor, setProject } from './lib/editor';
import * as actions from './lib/actions';
import * as engine from './lib/engine';
import * as project from './lib/project';
import * as rendererMod from './lib/renderer';
import * as effects from './lib/effects';
import * as transitions from './lib/transitions';
import * as exporter from './lib/exporter';
import * as timeline from './lib/timeline-actions';
import * as compose from './lib/compose';
import * as model3d from './lib/model3d';
import * as shaderDefs from './lib/shader-defs';
import * as shaderCompile from './lib/shader-compile';
import * as shaderSource from './lib/shader-source';
import * as sources from './lib/sources';
import * as inputs from './lib/inputs';
import * as snapshot from './components/viewer/snapshot';
import * as anim from './lib/anim';
import * as compound from './lib/compound';
import * as textStyles from './lib/text-styles';
import * as stickers from './lib/stickers';
import * as animations from './lib/animations';
import * as appState from './lib/appState';
import * as settings from './lib/settings';
import * as keymap from './lib/keymap';
import * as exportQueue from './lib/exportQueue';
import * as proxy from './lib/proxy';
import * as library from './lib/library-actions';
import * as layouts from './lib/layouts';
import * as templates from './lib/templates';
import * as audioFx from './lib/audio/fx';
import * as audioActions from './lib/audio/actions';
import * as mcp from './lib/mcp';
import * as editing from './lib/editing';
import * as transcript from './lib/transcript/transcript';
import * as multicam from './lib/multicam/multicam';
import * as color from './lib/color';
import * as looks from './lib/color/looks';
import * as filters from './lib/filters';
import * as busy from './lib/busy';
import * as capture from './lib/capture';
import * as versions from './lib/versions';
import * as comments from './lib/review/comments';
import * as check from './lib/review/check';
import * as script from './lib/review/script';
import * as safezones from './lib/review/safezones';
import * as duplicates from './lib/review/duplicates';
import * as nle from './lib/nle';
import * as remap from './lib/time-remap';
import * as copies from './lib/copies';
import * as smooth from './lib/ai/smooth';
import { renderFrame } from './components/viewer/snapshot';
import * as playstats from './lib/playstats';
import * as prerender from './lib/prerender';
import * as viewState from './components/viewer/viewState';

(window as unknown as { __qveDebug: unknown }).__qveDebug = {
  editor, setProject, actions, engine, project, renderer: rendererMod, effects, transitions, exporter, timeline,
  appState, settings, keymap, exportQueue, proxy, compose, model3d, textStyles, stickers, animations,
  library, layouts, templates, audioFx, audioActions, color, looks, filters, busy, mcp, editing, transcript, multicam, capture, versions,
  review: { comments, check, script, safezones, duplicates, nle }, viewState,
  remap, smooth, copies, renderFrame, shaderDefs, shaderCompile, shaderSource, sources, inputs, snapshot, anim, compound, playstats, prerender,
};
