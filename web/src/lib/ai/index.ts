// AI / smart tools entry: registers the background-removal matte for the
// preview and the export, and exposes the modules for automated checks.

import { installMatteProvider } from './segment';
import * as segment from './segment';
import * as captions from './captions';
import * as smart from './smart';
import { aiApi } from './api';

installMatteProvider();

(window as unknown as { __qveAi: unknown }).__qveAi = { segment, captions, smart, aiApi };
