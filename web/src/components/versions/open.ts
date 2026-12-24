import { toast } from '../../lib/editor';
import { listVersions, versions } from '../../lib/versions';

export const openVersions = () => { versions.set({ open: true }); listVersions().catch((e) => toast(e.message)); };
