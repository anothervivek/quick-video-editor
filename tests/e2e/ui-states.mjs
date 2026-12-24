// Every screen and state of the interface, for the ui tests and for taking
// screenshots. Each state opens itself through the app's own stores or by
// clicking, and `reset` puts everything away again.

/** QVE_UI_PLATFORM=win: reopen the page as it looks on Windows (labels, shortcuts, title bar rules). */
export async function asPlatform(page, platform = process.env.QVE_UI_PLATFORM) {
  if (!platform) return;
  const url = new URL(page.url());
  url.searchParams.set('platform', platform);
  const media = await page.evaluate(() => window.__qveDebug.editor.get().media.length);
  await page.goto(url.href);
  await page.waitForFunction((n) => window.__qveDebug?.editor.get().media.length >= n && document.querySelector('.app'), media);
}

/** Fill the timeline with one clip of every kind. Returns their ids by name. */
export async function fillProject(page) {
  return page.evaluate(async () => {
    const q = window.__qveDebug;
    const E = q.editor;
    q.appState.app.set({ homeOpen: false, tourOpen: false });
    const item = (n) => E.get().media.find((m) => m.name === n);
    const added = (fn) => { const before = new Set(E.get().project.clips.map((c) => c.id)); fn(); return E.get().project.clips.find((c) => !before.has(c.id))?.id; };
    const ids = {};
    ids.video = added(() => q.actions.addMedia(item('landscape.mp4')));
    ids.video2 = added(() => q.actions.addMedia(item('vertical.mp4')));
    ids.silent = added(() => q.actions.addMedia(item('silent.mp4')));
    ids.image = added(() => q.actions.addMedia(item('photo.jpg')));
    q.actions.seek(1);
    ids.audio = added(() => q.library.addAudioAt(item('beeps.wav'), 0));
    ids.text = added(() => q.actions.addText('title'));
    ids.sticker = added(() => q.timeline.addSticker(q.stickers.STICKERS[0].id));
    ids.shape = added(() => q.timeline.addSticker('qs:' + JSON.stringify({ k: 'rect', w: 600, h: 200, fill: '#20d0da' })));
    q.actions.seek(5);
    ids.effect = added(() => q.timeline.addEffectClip(q.effects.EFFECTS[0].id));
    q.actions.seek(9);
    ids.filter = added(() => q.filters.addFilterClip({ look: q.looks.LOOKS[0] }));
    q.timeline.setTransition(ids.video2, q.transitions.TRANSITIONS[0].id);
    q.timeline.addMarker(2);
    q.setProject((p) => ({ ...p, name: 'Beach day' }));
    q.actions.seek(1);
    E.set({ selection: [], selectedTransition: null });
    return ids;
  });
}

/** Answer the recorder's requests with made-up screens, so no permission prompt can appear. */
export async function fakeCapture(page) {
  await page.evaluate(() => localStorage.setItem('qve.recorder', JSON.stringify({ screen: true, camera: false, mic: false })));
  const json = (body) => (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/capture/permissions', json({ desktop: true, screen: 'granted', camera: 'not-determined', microphone: 'not-determined' }));
  await page.route('**/api/capture/sources*', json([
    { id: 'screen:1', name: 'Entire screen', kind: 'screen', thumb: '', icon: '' },
    { id: 'window:1', name: 'A window with quite a long title that has to be cut short', kind: 'window', thumb: '', icon: '' },
  ]));
}

/** Close everything that can be open. */
export async function reset(page) {
  for (let i = 0; i < 3 && await page.locator('.modal-backdrop').count(); i++) await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const q = window.__qveDebug;
    q.appState.app.set({ homeOpen: false, settingsOpen: false, tourOpen: false });
    q.versions.versions.set({ open: false });
    q.versions.relinkUi.set({ open: false });
    q.versions.recovery.set({ info: null });
    q.capture.closeRecorder();
    q.exportQueue.queue.set({ items: [] });
    q.busy.busy.set({ tasks: {} });
    q.editor.set({ exportOpen: false, helpOpen: false, toast: null, selection: [], selectedTransition: null, rightTab: 'clip', cropping: null, split: null });
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await page.waitForTimeout(60);
}

const ed = (patch) => (page) => page.evaluate((p) => window.__qveDebug.editor.set(p), patch);
const click = (sel) => async (page) => { await page.locator(sel).first().click(); };
const clickText = (scope, text) => async (page) => { await page.locator(scope).getByText(text, { exact: true }).first().click(); };

export const LEFT_TABS = ['media', 'audio', 'text', 'stickers', 'effects', 'transitions', 'filters', 'captions', 'transcript', 'multicam', 'script', 'review'];
export const SETTINGS_TABS = ['general', 'preview', 'export', 'shortcuts', 'assistants', 'about'];

/** All states that need the filled project. `ids` comes from fillProject. */
export function states(ids) {
  const out = [];
  const add = (name, ...go) => out.push({ name, go: async (page) => { for (const g of go) { await g(page); await page.waitForTimeout(40); } } });
  const pick = (id, sub) => (page) => page.evaluate(({ id, sub }) => {
    const q = window.__qveDebug;
    q.actions.select([id]);
    q.editor.set({ rightTab: 'clip' });
    if (sub) window.dispatchEvent(new CustomEvent('qve:inspector-sub', { detail: sub }));
  }, { id, sub });

  for (const t of LEFT_TABS) add('left-' + t, ed({ leftTab: t }));
  for (const t of ['Text', 'Templates']) add('left-text-' + t.toLowerCase(), ed({ leftTab: 'text' }), async (page) => { const b = page.locator('.panel.left .segmented button, .panel.left .tabs button', { hasText: t }); if (await b.count()) await b.first().click(); });

  const media = { video: ['basic', 'speed', 'animation', 'adjust', 'mask', 'cutout', 'effects', 'audio'], image: ['basic', 'animation', 'adjust', 'mask', 'cutout', 'effects'], text: ['text', 'basic', 'animation', 'effects'], audio: ['audio', 'speed'], sticker: ['basic', 'animation', 'effects'], shape: ['basic'] };
  for (const [kind, subs] of Object.entries(media)) for (const s of subs) add(`clip-${kind}-${s}`, pick(ids[kind], s));
  add('clip-effect', pick(ids.effect));
  add('clip-filter', pick(ids.filter));
  add('clip-keyframes', pick(ids.video, 'basic'), (page) => page.evaluate((id) => {
    const q = window.__qveDebug;
    q.setProject((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, kf: { scale: [{ t: 0, v: 100, ease: 'inout' }, { t: 2, v: 140, ease: 'linear' }] } } : c)) }));
  }, ids.video));
  add('curve-editor', pick(ids.video, 'basic'), click('.kf-curve-btn'));
  add('clip-multi', (page) => page.evaluate((l) => window.__qveDebug.actions.select(l), [ids.video, ids.video2, ids.text]));
  add('clip-transition', ed({ selection: [], selectedTransition: ids.video2 }));
  add('clip-none', ed({ selection: [] }));
  for (const c of ['basic', 'curves', 'wheels', 'hsl', 'effects']) add('color-' + c, ed({ rightTab: 'color', colorSection: c, selection: [ids.video] }));

  add('export-video', ed({ exportOpen: true }));
  for (const k of ['Audio only', 'Editing app', 'LUT']) add('export-' + k.toLowerCase().replace(' ', '-'), ed({ exportOpen: true }), clickText('.modal header', k));
  add('export-custom', ed({ exportOpen: true }), click('[data-preset="custom"]'), clickText('.modal', 'Custom range'));
  add('export-mismatch', ed({ exportOpen: true }), click('.xp-preset'));
  for (const t of SETTINGS_TABS) add('settings-' + t, (page) => page.evaluate((t) => window.__qveDebug.appState.openSettings(t), t));
  add('help', ed({ helpOpen: true }));
  add('home', (page) => page.evaluate(() => window.__qve.home()));
  add('home-projects', (page) => page.evaluate(() => window.__qveFile.saveAs()), async (page) => { await page.keyboard.press('Enter'); await page.waitForSelector('.modal', { state: 'detached' }); await page.evaluate(() => window.__qve.home()); await page.waitForSelector('.home-card'); }, click('.home-more'));
  add('versions', (page) => page.evaluate(async () => { await window.__qveDebug.versions.snapshotNow('manual'); window.__qveFile.versions(); }));
  add('relink', (page) => page.evaluate(() => window.__qveFile.relink()));
  add('recovery', (page) => page.evaluate(() => window.__qveDebug.versions.recovery.set({ info: { unclean: true, startedAt: Date.now(), session: { savedAt: Date.now(), clips: 12, duration: 93, name: 'Beach day' } } })));
  add('record', (page) => page.evaluate(() => window.__qveFile.record()));
  add('save-as', (page) => page.evaluate(() => window.__qveFile.saveAs()));
  add('open-project', (page) => page.evaluate(() => window.__qveFile.open()));
  add('new-project', (page) => page.evaluate(() => window.__qveFile.newProject()));
  for (let i = 0; i < 6; i++) add('tour-' + (i + 1), (page) => page.evaluate(() => window.__qve.tour()), async (page) => { for (let k = 0; k < i; k++) await page.locator('.tour-card .btn.primary').click(); await page.waitForTimeout(280); });

  add('toast', ed({ toast: 'Added “Beach day” to the export queue' }));
  add('busy', (page) => page.evaluate(() => { const b = window.__qveDebug.busy; b.startTask('Making captions', 0.4); b.startTask('Finding the beat of a song with a very long name'); }), click('[data-testid="work-chip"]'));
  add('export-queue', (page) => page.evaluate(() => {
    const base = { opts: {}, snap: {}, queuedAt: 0, label: 'Rendering' };
    window.__qveDebug.exportQueue.queue.set({ items: [
      { ...base, id: 'a', name: 'Beach day', detail: 'YouTube 1080p · 1920×1080', status: 'done', progress: 1, fileName: 'Beach day with a really long name for a file.mp4' },
      { ...base, id: 'b', name: 'Beach day 2', detail: 'Vertical 9:16 · 1080×1920', status: 'error', progress: 0, error: 'The disk is full. Free some space and export again.' },
      { ...base, id: 'c', name: 'Beach day 3', detail: 'YouTube 4K · 3840×2160 letterboxed', status: 'running', progress: 0.42 },
      { ...base, id: 'd', name: 'Beach day 4', detail: 'Audio · MP3', status: 'queued', progress: 0, label: 'Waiting' },
    ] });
  }), click('.xq-btn'));
  add('menu-file', click('.file-menu .icon-btn'));
  add('menu-ratio', click('.transport .ratio-menu > button'));
  add('menu-view', click('.view-menu > button'));
  add('menu-more', async (page) => { const b = page.locator('.transport .more-menu > button'); if (await b.count()) await b.click(); });
  const tools = async (page) => { const b = page.locator('.tlx-bar .more-menu > button'); if (await b.count()) await b.click(); };
  add('menu-tools', ed({ selection: [] }), tools);
  add('menu-tools-clip', pick(ids.video), tools);
  add('speed', pick(ids.video), click('.tlx-bar [aria-label="Speed"]'));
  add('palette', (page) => page.evaluate(() => window.__qveDebug.keymap.runAction('palette')));
  add('menu-exposure', async (page) => { const b = page.locator('.transport .exposure-menu > button'); if (await b.count()) await b.click(); });
  add('scopes', (page) => page.evaluate(() => window.__qveDebug.keymap.runAction('scopes')));
  add('split-view', ed({ split: 0.5 }));
  add('crop', pick(ids.video, 'basic'), (page) => page.evaluate((id) => window.__qveDebug.timeline.openCrop(id), ids.video));
  return out;
}

/**
 * What a careful look would catch, found by measuring: things outside the window,
 * text cut off without an ellipsis, controls without a name, broken pictures,
 * grey text that is too faint. Runs in the page.
 */
export function audit(page) {
  return page.evaluate(() => {
    const W = innerWidth, H = innerHeight;
    const bad = [];
    const name = (el) => {
      const cls = typeof el.className === 'string' ? el.className : '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).join('.') : ''} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40)}"`;
    };
    const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getClientRects().length > 0;
    // The part of an element left after its scrolling and clipping ancestors.
    const clipped = (el) => {
      let r = el.getBoundingClientRect(); let box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const q = p.getBoundingClientRect();
        if (o.overflowX !== 'visible') { box.l = Math.max(box.l, q.left); box.r = Math.min(box.r, q.right); }
        if (o.overflowY !== 'visible') { box.t = Math.max(box.t, q.top); box.b = Math.min(box.b, q.bottom); }
      }
      return box;
    };
    const inTimeline = (el) => !!el.closest('.timeline') && !el.closest('.tlx-bar');
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    canvas.canvas.width = canvas.canvas.height = 1;
    const rgba = (c) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = '#000'; canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); const d = canvas.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
    const lum = (c) => { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const behind = (el) => {
      const stack = [];
      for (let p = el; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.backgroundImage !== 'none') return null; // a picture: can't tell
        const c = rgba(s.backgroundColor);
        if (c[3] > 0) stack.push(c);
        if (c[3] >= 0.99) break;
      }
      return stack.reverse().reduce((a, c) => over(c, a), [13, 13, 15, 1]);
    };

    if (document.documentElement.scrollWidth > W || document.documentElement.scrollHeight > H || scrollX || scrollY) bad.push('the page scrolls');
    for (const el of document.querySelectorAll('.topbar, .transport, .panel-head, .scopes-head, .home-head, .modal header')) if (el.scrollWidth > el.clientWidth + 1) bad.push(`does not fit its bar (${el.scrollWidth} of ${el.clientWidth}px): ${el.className || el.tagName}`);
    // The controls of a bar stand beside each other, inside it.
    for (const bar of document.querySelectorAll('.tlx-bar, .transport, .topbar')) {
      const b = bar.getBoundingClientRect();
      const all = [...bar.querySelectorAll('button, input, .timecode, canvas')].filter((el) => visible(el) && !el.closest('.menu')).map((el) => [el, el.getBoundingClientRect()]);
      for (const [el, r] of all) if (r.left < b.left || r.right > b.right) bad.push(`runs out of its bar: ${name(el)} [${Math.round(r.left)} ${Math.round(r.right)}]`);
      for (let i = 1; i < all.length; i++) for (let k = 0; k < i; k++) {
        const [p, q] = [all[k][1], all[i][1]];
        if (!all[k][0].contains(all[i][0]) && Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5) bad.push(`on top of each other: ${name(all[k][0])} and ${name(all[i][0])}`);
      }
    }
    for (const el of document.querySelectorAll('body *')) {
      if (inTimeline(el) || !visible(el) || el.closest('.media-host, .hidden-video, .tour-spot')) continue;
      const s = getComputedStyle(el);
      const box = clipped(el);
      const w = box.r - box.l, h = box.b - box.t;
      if (w <= 1 || h <= 1) continue; // scrolled away
      if (box.l < -1 || box.t < -1 || box.r > W + 1 || box.b > H + 1) if (!el.closest('.frame')) bad.push(`outside the window: ${name(el)} [${Math.round(box.l)},${Math.round(box.t)} ${Math.round(box.r)},${Math.round(box.b)}]`);
      if (el.matches('button, [role="button"], a[href], input:not([type="hidden"]), select, textarea, [role="switch"], [role="slider"]')) {
        const label = el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent)
          || el.textContent.trim() || el.title || el.placeholder || [...(el.labels ?? [])].map((l) => l.textContent.trim() || l.title).join('');
        if (!label) bad.push(`no name: ${name(el)}`);
        if (el.matches('.icon-btn') && !el.title && !el.getAttribute('aria-label')) bad.push(`no tooltip: ${name(el)}`);
      }
      if (el.tagName === 'IMG' && el.complete && !el.naturalWidth && el.src) bad.push(`broken picture: ${el.src}`);
      if (el.matches('.chev')) continue; // turned sideways, so its box lies
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (ownText && !el.closest('option')) {
        // A flex or grid child squeezed under its text, or a box that hides the end of it.
        if (el.scrollWidth > el.clientWidth + 1 && s.overflowX !== 'visible' && s.textOverflow !== 'ellipsis' && s.overflowX !== 'auto' && s.overflowX !== 'scroll' && el.clientWidth) bad.push(`text cut off: ${name(el)}`);
        const par = el.parentElement;
        if (par && s.position !== 'absolute' && s.overflowX === 'visible' && el.matches('button, button *, .segmented *, .btn')) {
          const btn = el.closest('button, a'); const br = btn?.getBoundingClientRect();
          const wide = (n) => { const range = document.createRange(); range.selectNodeContents(n); const tr = range.getBoundingClientRect(); return tr.right > br.right + 1 || tr.left < br.left - 1; };
          if (br && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() && wide(n))) bad.push(`text wider than its button: ${name(btn)}`);
        }
        const faded = (() => { for (let p = el; p; p = p.parentElement) if (Number(getComputedStyle(p).opacity) < 1) return true; return false; })();
        if (!faded && !el.closest(':disabled, .frame, .stage, .text-preset-sample, .badge, .media-thumb, canvas')) {
          const bg = behind(el);
          if (bg) {
            const fg = over(rgba(s.color), bg);
            const a = lum(fg), b = lum(bg);
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            if (ratio < 4.5) bad.push(`faint text ${ratio.toFixed(1)}:1: ${name(el)}`);
          }
        }
      }
    }
    return [...new Set(bad)];
  });
}
