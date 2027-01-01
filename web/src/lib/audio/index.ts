// Audio workflow modules, plus a handle for automated checks (Electron snapshot runs).
import * as fx from './fx';
import * as mix from './mix';
import * as analysis from './analysis';
import * as actions from './actions';
import * as beats from './beats';
import * as copies from '../audiofx';
import * as voices from './voices';
import * as moves from './moves';

(window as unknown as { __qveAudio: unknown }).__qveAudio = { fx, mix, analysis, actions, beats, copies, voices, moves };

export { fx, mix, analysis, actions, beats, copies, voices, moves };
