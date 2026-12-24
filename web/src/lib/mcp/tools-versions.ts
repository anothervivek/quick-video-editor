// MCP tools for version history and missing media (lib/versions). Screen and
// camera recording is left to the person (it captures their screen), so there
// is no tool that starts it.

import {
  autoRelink, listVersions, missingMedia, projectKey, recheckMedia, relinkFromPath, restoreVersion, scanMissing, snapshotNow, versions,
} from '../versions';
import { editor, setProject } from '../editor';
import { defineTools, fail, obj, reply, str, text } from './registry';
import { r3 } from './describe';

const when = (at: number) => new Date(at).toISOString();

defineTools([
  {
    name: 'list_versions', title: 'Version history', readOnly: true,
    input: obj({}),
    description: 'Saved versions of the open project, newest first: automatic ones every few minutes, safety copies taken before big changes (including before an assistant\'s destructive edits), and ones saved by hand. Use an id with restore_version.',
    run: async () => {
      const list = await listVersions(projectKey());
      versions.set({ key: projectKey() });
      return reply(list.length ? `${list.length} version${list.length > 1 ? 's' : ''}` : 'No versions saved yet',
        list.map((v) => ({ id: v.id, at: when(v.at), reason: v.reason, label: v.label, clips: v.clips, duration: r3(v.duration) })));
    },
  },
  {
    name: 'save_version', title: 'Save a version', label: () => 'Saving a version',
    input: obj({ label: str('A short note, e.g. "before music changes"') }),
    description: 'Keep the edit as it is now in the version history, to come back to later with restore_version.',
    run: async (a) => {
      const v = await snapshotNow('manual', a.label);
      return v ? reply('Saved a version', { id: v.id, at: when(v.at) }) : text('Nothing to save: the timeline is empty');
    },
  },
  {
    name: 'restore_version', title: 'Restore a version', destructive: true, label: () => 'Restoring a version',
    input: obj({ version_id: str('Version id from list_versions') }, ['version_id']),
    description: 'Replace the open edit with a saved version. The current edit is saved as a version first, and the restore is one undo step.',
    run: async (a) => {
      const list = await listVersions(projectKey());
      if (!list.some((v) => v.id === a.version_id)) fail(`No version "${a.version_id}" for this project (list_versions)`);
      await restoreVersion(a.version_id, projectKey());
      return text(`Restored version ${a.version_id}`);
    },
  },
  {
    name: 'list_missing_media', title: 'Missing media files', readOnly: true,
    input: obj({}),
    description: 'Media files the open project uses that are no longer in the media folder. Their clips are offline (kept aside, not shown) until relinked with relink_media.',
    run: async () => {
      const m = missingMedia(await recheckMedia());
      return reply(m.length ? `${m.length} missing file${m.length > 1 ? 's' : ''}` : 'No missing media', m.map((x) => ({ name: x.name, clips: x.clips, kind: x.kind, needsSeconds: r3(x.minDur) })));
    },
  },
  {
    name: 'relink_media', title: 'Relink missing media', label: () => 'Relinking media',
    input: obj({
      folder: str('Absolute path of a folder to search (subfolders too). Leave out to search the media library.'),
      missing: str('With path: the missing file name (from list_missing_media)'),
      path: str('With missing: the file to use for it (inside folder)'),
    }),
    description: 'Bring offline clips back. With folder alone: searches it and relinks every confident match (same name, or a name + length match), reporting the rest with candidates. With missing + path + folder: uses that exact file for that missing name.',
    run: async (a) => {
      const now = await recheckMedia();
      const back = missingMedia().length && !missingMedia(now).length;
      if (now !== editor.get().project) setProject(() => now);
      if (!missingMedia(now).length) return text(back ? 'The missing files are back; their clips are on the timeline again' : 'No missing media');
      if (a.missing || a.path) {
        if (!a.missing || !a.path || !a.folder) fail('Give missing, path and the folder that contains path');
        await scanMissing(a.folder); // the server only links files a scan found
        const n = await relinkFromPath(a.missing, a.path);
        return text(`Relinked ${n} clip${n === 1 ? '' : 's'} to ${a.path}`);
      }
      const r = await autoRelink(a.folder);
      const left = missingMedia();
      return reply(`Relinked ${r.relinked} clip${r.relinked === 1 ? '' : 's'}${left.length ? `; still missing: ${left.map((x) => x.name).join(', ')}` : ''}`,
        r.results.filter((x) => left.some((m) => m.name === x.name)).map((x) => ({ name: x.name, candidates: x.candidates.slice(0, 3).map((c) => ({ file: c.path ?? c.media ?? c.file, why: c.why, score: c.score })) })));
    },
  },
]);

