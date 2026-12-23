// Desktop shell: runs the editor's local server inside the app and shows it
// in a native window. Media, LUTs, presets and exports live in
// ~/Documents/Quick Video Editor so they're easy to find in Finder.

import { app, BrowserWindow, Menu, dialog, shell, session, systemPreferences } from 'electron';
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

function buildMenu() {
  const send = (code) => () => win?.webContents.executeJavaScript(`window.__qve?.${code}`, true);
  const file = (code) => () => win?.webContents.executeJavaScript(`window.__qveFile?.${code}`, true);
  // Undo, redo, select all and the project file keys belong to the editor, so
  // their shortcuts are shown but not captured by the menu.
  const editorKey = { registerAccelerator: false };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        { label: 'New Project', click: file('newProject()') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', ...editorKey, click: file('open()') },
        { type: 'separator' },
        { label: 'Save Project', accelerator: 'CmdOrCtrl+S', ...editorKey, click: file('save()') },
        { label: 'Save Project As…', accelerator: 'Shift+CmdOrCtrl+S', ...editorKey, click: file('saveAs()') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: send('importMedia()') },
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

  // Links to other sites open in the browser; the window never leaves the editor.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(serverUrl)) e.preventDefault();
  });
  win.loadURL(`${serverUrl}/?desktop=1`);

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
    try {
      ({ url: serverUrl } = await startServer({ port: Number(process.env.PORT) || 5318, dev }));
    } catch (err) {
      if (err?.code !== 'EADDRINUSE') throw err;
      ({ url: serverUrl } = await startServer({ port: 0, dev }));
    }
  } catch (err) {
    dialog.showErrorBox('Quick Video Editor could not start', String(err?.stack || err));
    app.quit();
    return;
  }
  allowMicrophone();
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
