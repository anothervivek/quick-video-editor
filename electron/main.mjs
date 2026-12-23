// Desktop shell: runs the editor's local server inside the app and shows it
// in a native window. Media, LUTs, presets and exports live in
// ~/Documents/Quick Video Editor so they're easy to find in Finder.

import { app, BrowserWindow, Menu, dialog, nativeImage, shell, session, systemPreferences } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Snapshot runs (development aid) get their own profile so they can run beside the real app.
if (process.env.QVE_SNAPSHOT) app.setPath('userData', path.join(app.getPath('temp'), 'qve-snapshot-profile'));
else if (!app.requestSingleInstanceLock()) app.quit();

process.env.QVE_DATA ||= path.join(app.getPath('documents'), 'Quick Video Editor');
process.env.QVE_SEED_LUTS ||= app.isPackaged ? path.join(process.resourcesPath, 'luts-examples') : path.join(ROOT, 'luts', 'Examples');

let win = null;
let serverUrl = null;

const SITE_URL = 'https://anothervivek.com';
const FEEDBACK_EMAIL = 'hello@anothervivek.com';
const RELEASES_URL = 'https://github.com/anothervivek/quick-video-editor/releases';

/** Only web pages and mail links leave the app (no file:, custom schemes or scripts). */
function openExternalSafe(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') shell.openExternal(u.toString());
  } catch { /* not a URL */ }
}

const feedbackUrl = () => `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`Quick Video Editor ${app.getVersion()} feedback`)}`;

function setAboutPanel() {
  // Used only where our own About window isn't (e.g. the Dock's app menu on some systems).
  app.setAboutPanelOptions({
    applicationName: 'Quick Video Editor',
    applicationVersion: app.getVersion(),
    version: '',
    credits: `Made with ❤️ by @anothervivek · ${FEEDBACK_EMAIL}`,
    copyright: '© 2026 anothervivek',
    website: SITE_URL,
  });
}

let aboutWin = null;

function appIconDataUrl() {
  try {
    // build/icon.png ships in Resources (package.json extraResources).
    const file = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(ROOT, 'build', 'icon.png');
    const img = nativeImage.createFromPath(file);
    return img.isEmpty() ? '' : img.resize({ width: 192, height: 192 }).toDataURL();
  } catch {
    return '';
  }
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Our own About window: centered, in the app's style, with working links. */
async function showAbout() {
  if (aboutWin) { aboutWin.show(); aboutWin.focus(); return; }
  const icon = appIconDataUrl();
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>About Quick Video Editor</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html, body { margin: 0; height: 100%; background: #17171a; color: #ececf1; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; -webkit-user-select: none; cursor: default; }
  body { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 34px 28px 20px; box-sizing: border-box; -webkit-app-region: drag; }
  img { width: 88px; height: 88px; margin-bottom: 14px; }
  h1 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
  .ver { margin-top: 3px; color: #9b9ba4; font-size: 12px; font-variant-numeric: tabular-nums; }
  hr { width: 100%; border: 0; border-top: 1px solid rgba(255,255,255,0.08); margin: 20px 0 16px; }
  .made { font-size: 13px; }
  .label { margin-top: 14px; color: #9b9ba4; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; }
  .links { margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
  a { color: #20d0da; text-decoration: none; -webkit-app-region: no-drag; cursor: pointer; }
  a:hover { text-decoration: underline; }
  .foot { margin-top: auto; color: #6f6f78; font-size: 11px; }
</style></head><body>
  ${icon ? `<img src="${icon}" alt="">` : ''}
  <h1>Quick Video Editor</h1>
  <div class="ver">Version ${esc(app.getVersion())}</div>
  <hr>
  <div class="made">Made with ❤️ by <a href="${SITE_URL}">@anothervivek</a></div>
  <div class="label">Feedback and anything else</div>
  <div class="links">
    <a href="${esc(feedbackUrl())}">${FEEDBACK_EMAIL}</a>
    <a href="${SITE_URL}">anothervivek.com</a>
  </div>
  <div class="foot">© 2026 anothervivek</div>
  <script>addEventListener('keydown', (e) => { if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'w')) window.close(); });</script>
</body></html>`;
  aboutWin = new BrowserWindow({
    width: 340, height: 376, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    title: 'About Quick Video Editor', titleBarStyle: 'hiddenInset', backgroundColor: '#17171a', show: false,
    parent: undefined, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  aboutWin.setMenuBarVisibility(false);
  aboutWin.webContents.setWindowOpenHandler(({ url }) => { openExternalSafe(url); return { action: 'deny' }; });
  aboutWin.webContents.on('will-navigate', (e, url) => { e.preventDefault(); openExternalSafe(url); });
  aboutWin.on('closed', () => { aboutWin = null; });
  aboutWin.once('ready-to-show', () => aboutWin?.show());
  await aboutWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

/**
 * Help → Check for Updates…: with a version file URL in Settings, compare it with
 * this version (through the local server, no tokens); without one, open the releases page.
 */
async function checkForUpdates() {
  let info = null;
  try { info = await (await fetch(`${serverUrl}/api/update-check`)).json(); } catch { /* server not reachable */ }
  if (!info || !info.configured) { openExternalSafe(RELEASES_URL); return; }
  const opts = { type: 'info', title: 'Check for Updates', buttons: ['OK'] };
  if (info.error) {
    const r = await dialog.showMessageBox(win, { ...opts, type: 'warning', message: 'Couldn’t check for updates', detail: `${info.error}\n\nYou can look at the releases page instead.`, buttons: ['Open Releases Page', 'OK'], defaultId: 1 });
    if (r.response === 0) openExternalSafe(RELEASES_URL);
  } else if (info.newer) {
    const r = await dialog.showMessageBox(win, { ...opts, message: `Quick Video Editor ${info.latest} is available`, detail: `You have ${info.current}.${info.notes ? `\n\n${info.notes}` : ''}`, buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1 });
    if (r.response === 0) openExternalSafe(info.url || RELEASES_URL);
  } else {
    await dialog.showMessageBox(win, { ...opts, message: 'You’re up to date', detail: `Quick Video Editor ${info.current} is the latest version.` });
  }
}

function buildMenu() {
  const send = (code) => () => win?.webContents.executeJavaScript(`window.__qve?.${code}`, true);
  const file = (code) => () => win?.webContents.executeJavaScript(`window.__qveFile?.${code}`, true);
  const isMac = process.platform === 'darwin';
  // Undo, redo, select all and the project file keys belong to the editor, so
  // their shortcuts are shown but not captured by the menu.
  const editorKey = { registerAccelerator: false };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { label: 'About Quick Video Editor', click: () => showAbout() },
        { label: 'Check for Updates…', click: () => checkForUpdates() },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', ...editorKey, click: send('settings()') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Home', click: send('home()') },
        { type: 'separator' },
        { label: 'New Project', click: file('newProject()') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', ...editorKey, click: file('open()') },
        { type: 'separator' },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', ...editorKey, click: file('save()') },
        { label: 'Save Project As…', accelerator: 'Shift+CmdOrCtrl+S', ...editorKey, click: file('saveAs()') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', ...editorKey, click: send('importMedia()') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', ...editorKey, click: send('openExport()') },
        { type: 'separator' },
        { label: 'Show Files in Finder', click: () => shell.openPath(process.env.QVE_DATA) },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', ...editorKey, click: send('undo()') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', ...editorKey, click: send('redo()') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', ...editorKey, click: send('selectAll()') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', accelerator: '?', ...editorKey, click: send('help()') },
        { label: 'Guided Tour', click: send('tour()') },
        { type: 'separator' },
        { label: 'Send Feedback…', click: () => openExternalSafe(feedbackUrl()) },
        { label: 'Visit anothervivek.com', click: () => openExternalSafe(SITE_URL) },
        { type: 'separator' },
        { label: 'Check for Updates…', click: () => checkForUpdates() },
        ...(isMac ? [] : [{ label: 'About Quick Video Editor', click: () => showAbout() }]),
      ],
    },
  ]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 680,
    title: 'Quick Video Editor',
    backgroundColor: '#141416',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 14 },
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });

  // Links to other sites open in the browser (mail links in the mail app); the
  // window never leaves the editor. Only http(s) and mailto are handed to macOS.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(serverUrl)) openExternalSafe(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(serverUrl)) return;
    e.preventDefault();
    openExternalSafe(url);
  });
  win.loadURL(`${serverUrl}/?desktop=1${process.env.QVE_SNAPSHOT ? '&snapshot=1' : ''}`);

  // Development aid: QVE_SNAPSHOT=/path/shot.png saves a screenshot of the window and quits.
  if (process.env.QVE_SNAPSHOT) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      const { writeFile } = await import('node:fs/promises');
      if (process.env.QVE_SNAPSHOT_JS) {
        const r = await win.webContents.executeJavaScript(process.env.QVE_SNAPSHOT_JS, true).catch((e) => console.error(e));
        if (r !== undefined) console.log('SNAPSHOT_JS', JSON.stringify(r));
      }
      await new Promise((r) => setTimeout(r, Number(process.env.QVE_SNAPSHOT_WAIT) || 1500));
      await writeFile(process.env.QVE_SNAPSHOT, (await win.webContents.capturePage()).toPNG());
      // QVE_SNAPSHOT_ABOUT=/path/about.png also saves the About window.
      if (process.env.QVE_SNAPSHOT_ABOUT) {
        await showAbout();
        await new Promise((r) => setTimeout(r, 800));
        if (aboutWin) await writeFile(process.env.QVE_SNAPSHOT_ABOUT, (await aboutWin.webContents.capturePage()).toPNG());
      }
      app.quit();
    }, 2500));
  }
}

/**
 * Voiceover recording: ask macOS for the microphone the first time the editor
 * wants it. Other permissions keep Electron's default (granted).
 */
function allowMicrophone() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== 'media') return callback(true);
    const ours = serverUrl && String(details?.requestingUrl || '').startsWith(serverUrl);
    const types = details?.mediaTypes || [];
    if (!ours || types.includes('video')) return callback(false);
    if (process.platform !== 'darwin') return callback(true);
    systemPreferences.askForMediaAccess('microphone').then((ok) => callback(ok), () => callback(false));
  });
}

app.whenReady().then(async () => {
  try {
    const { startServer } = await import('../server/index.js');
    const dev = !app.isPackaged && !!process.env.QVE_DEV;
    // A fixed port keeps the page's origin (and its saved panel sizes) the same
    // between launches; fall back to any free port if it's taken.
    // An AI assistant (MCP) calling while the window is closed or minimized brings it back.
    const onNeedWindow = () => {
      if (!serverUrl) return;
      if (!win) createWindow();
      else if (win.isMinimized()) win.restore();
    };
    try {
      ({ url: serverUrl } = await startServer({ port: Number(process.env.PORT) || 5318, dev, onNeedWindow }));
    } catch (err) {
      if (err?.code !== 'EADDRINUSE') throw err;
      ({ url: serverUrl } = await startServer({ port: 0, dev, onNeedWindow }));
    }
  } catch (err) {
    dialog.showErrorBox('Quick Video Editor could not start', String(err?.stack || err));
    app.quit();
    return;
  }
  allowMicrophone();
  setAboutPanel();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on('window-all-closed', () => app.quit());
