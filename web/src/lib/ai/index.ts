// AI / smart tools entry: registers the background-removal and object-cutout
// mattes for the preview and the export, and exposes the modules for
// automated checks.

import { bakePerson, installMatteProvider, segmentFrame } from './segment';
import { baked, bakedMask, bakedMatte, setMakers } from './bake';
import { bakeBest } from './best';
import * as bake from './bake';
import * as brush from './brush';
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
import { cutoutOn, setExportSegmenter, setMatteReady } from '../matte';

installMatteProvider();

// What was cut out before is read from the cache. Until it is there: object cutout takes over the matte of clips
// that have one; others keep the person matte.
const person = getMatteProvider();
setMakers({ person: { kind: (c) => (c.matte?.best ? 'person-best' : 'person'), make: (c, job) => (c.matte?.best ? bakeBest : bakePerson)(c, job) }, object: { kind: cutout.objectKind, make: cutout.bakeObject } });
setMatteReady(baked);
setMatteProvider((c, key, r) => {
  const done = bakedMatte(c, r);
  if (done !== undefined) return done;
  return cutoutOn(c) ? cutout.previewObjectMatte(c, key, r) : person ? person(c, key, r) : null;
});
setExportSegmenter(async (rgba, w, h, c, local) => {
  const done = c && await bakedMask(c, local ?? 0);
  if (done) return done;
  if (!rgba) throw new Error(`The cutout of “${c?.media}” is gone from the cache. Export again.`);
  return c && cutoutOn(c) ? cutout.exportObjectMatte(c, rgba, w, h, local ?? 0) : segmentFrame(rgba, w, h);
});

(window as unknown as { __qveAi: unknown }).__qveAi = { bake, brush, segment, captions, smart, aiApi, vision, cutout, smooth, tracking, reframe };
