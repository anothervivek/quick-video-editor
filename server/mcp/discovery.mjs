// Where the running editor tells MCP clients how to reach it. Shared by the
// app's server (writes the file) and the stdio bridge (reads it). Plain Node,
// no dependencies: the bridge runs outside the app's asar archive.
//
// The file is JSON: { version, pid, port, url, token, app, dataDir, startedAt }
// and readable only by the user (mode 0600). Location:
//   macOS:  ~/Library/Application Support/Quick Video Editor/mcp.json
//   Windows: %APPDATA%\\Quick Video Editor\\mcp.json (only the user's account can read it)
//   other:  $XDG_CONFIG_HOME/quick-video-editor/mcp.json (~/.config/...)
//   QVE_MCP_DISCOVERY=/abs/path.json overrides both (tests, several installs).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where programs keep a user's settings: ~/Library/Application Support, %APPDATA% or ~/.config. */
export function appDataDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

export function discoveryFile() {
  if (process.env.QVE_MCP_DISCOVERY) return path.resolve(process.env.QVE_MCP_DISCOVERY);
  const named = process.platform === 'darwin' || process.platform === 'win32';
  return path.join(appDataDir(), named ? 'Quick Video Editor' : 'quick-video-editor', 'mcp.json');
}

export function readDiscovery() {
  try {
    const info = JSON.parse(fs.readFileSync(discoveryFile(), 'utf8'));
    return info && typeof info.url === 'string' && typeof info.token === 'string' ? info : null;
  } catch {
    return null;
  }
}

function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function writeDiscovery(info) { writePrivate(discoveryFile(), JSON.stringify(info, null, 2)); }

// What the editor says about itself: { app, answers: { initialize, 'tools/list', … } }, in
// mcp-about.json beside the file above. It stays when the editor quits, so an assistant that
// only asks which tools there are gets its answer without the editor opening.
export const aboutFile = () => discoveryFile().replace(/(\.json)?$/, '-about.json');

export function readAbout() {
  try {
    const about = JSON.parse(fs.readFileSync(aboutFile(), 'utf8'));
    return about?.answers?.initialize && about.answers['tools/list'] ? about : null;
  } catch {
    return null;
  }
}

export function writeAbout(about) {
  const text = JSON.stringify(about);
  try { if (fs.readFileSync(aboutFile(), 'utf8') === text) return; } catch { /* not there yet */ }
  writePrivate(aboutFile(), text);
}

/** Remove the file if it still describes this process. */
export function clearDiscovery(pid = process.pid) {
  try {
    const info = readDiscovery();
    if (info && info.pid === pid) fs.unlinkSync(discoveryFile());
  } catch { /* already gone */ }
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
