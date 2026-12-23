// AI / smart tools entry: registers the background-removal and object-cutout
// mattes for the preview and the export, and exposes the modules for
// automated checks.

import { installMatteProvider, segmentFrame } from './segment';
import * as segment from './segment';
import * as captions from './captions';
import * as smart from './smart';
import * as vision from './vision';
import * as cutout from './cutout';
import * as smooth from './smooth';
import * as tracking from './tracking';
import * as reframe from './reframe';
import { aiApi } from './api';
import { getMatteProvider, setMatteProvider } from '../engine';
import { cutoutOn, setExportSegmenter } from '../matte';

installMatteProvider();

// Object cutout takes over the matte of clips that have one; others keep the person matte.
const person = getMatteProvider();
setMatteProvider((c, key, r) => (cutoutOn(c) ? cutout.previewObjectMatte(c, key, r) : person ? person(c, key, r) : null));
setExportSegmenter((rgba, w, h, c, local) => (c && cutoutOn(c) ? cutout.exportObjectMatte(c, rgba, w, h, local ?? 0) : segmentFrame(rgba, w, h)));

(window as unknown as { __qveAi: unknown }).__qveAi = { segment, captions, smart, aiApi, vision, cutout, smooth, tracking, reframe };
