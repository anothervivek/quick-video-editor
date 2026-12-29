// Text styles: every one is complete, uses a font that comes with the app and
// an animation that exists, and restyling leaves nothing of the last look.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { load } from './timeline-load.mjs';

const { styles, fonts, pack, animations, project } = await load();

test('every style of the pack is complete', () => {
  const anims = new Set(animations.ANIMATIONS.map((a) => a.id)), names = new Set(fonts.BUNDLED.map((f) => f.name));
  const rows = pack.PACK.flatMap((g) => g.rows.trim().split('\n'));
  assert.ok(rows.length >= 300, `${rows.length} styles`);
  const wrong = [];
  for (const row of rows) {
    const [name, font, treatment, colors, sample, anim, extras = ''] = row.split('|');
    if (!names.has(font)) wrong.push(`${name}: font ${font}`);
    if (!pack.TREATMENTS[treatment]) wrong.push(`${name}: treatment ${treatment}`);
    if (!anims.has(anim)) wrong.push(`${name}: animation ${anim}`);
    if (!sample || !colors.split(',').every((c) => /^[0-9a-f]{6}$/.test(c))) wrong.push(`${name}: colors or sample`);
    for (const x of extras.split(' ').filter(Boolean)) if (!/^(caps|lower|b|i|(sp|sz|cv|r)=-?\d+|(hl|ht)=[0-9a-f]{6}|m=(box|pop|fill|dim))$/.test(x)) wrong.push(`${name}: extra ${x}`);
  }
  assert.deepEqual(wrong, []);
});

test('style ids are unique and every group is listed', () => {
  const ids = styles.TEXT_LOOKS.map((l) => l.id), groups = new Set(styles.LOOK_GROUPS.map((g) => g.id));
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  assert.deepEqual(styles.TEXT_LOOKS.filter((l) => !groups.has(l.group)).map((l) => l.id), []);
});

test('every font that comes with the app has its files and licence', () => {
  const dir = new URL('../../web/public/fonts/', import.meta.url);
  const missing = [];
  for (const f of fonts.BUNDLED) {
    for (const n of [`${f.id}.LICENSE.txt`, ...f.weights.flatMap((w) => [`${f.id}-latin-${w}.woff2`, ...(f.ext ? [`${f.id}-latin-ext-${w}.woff2`] : [])])]) if (!fs.existsSync(new URL(n, dir))) missing.push(n);
  }
  assert.deepEqual(missing, []);
});

test('a new look leaves nothing of the last one behind', () => {
  const by = (id) => styles.lookById(id);
  const fancy = styles.lookStyle(by('p-superstar'), 'My words');
  assert.ok(fancy.gradient && fancy.outline2);
  const plain = styles.applyLook({ ...fancy, size: 77 }, by('clean'));
  assert.equal(plain.content, 'My words');
  assert.equal(plain.size, 77);
  for (const k of ['gradient', 'outline2', 'depth', 'bgMode', 'bgLine']) assert.equal(plain[k], undefined, k);
  assert.equal(project.DEFAULT_TEXT.gradient, undefined);
});
