'use strict';
// The font NovaDM ships is a changed copy of Selawik: its license (OFL 1.1) reserves that name and must ship beside it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ui = path.join(__dirname, '..', 'src', 'ui');

test('every font in theme.css exists, has its license beside it, and does not use the reserved name', () => {
  const css = fs.readFileSync(path.join(ui, 'theme.css'), 'utf8');
  const files = [...css.matchAll(/url\((fonts\/[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(files.length >= 2);
  for (const f of files) assert.ok(fs.statSync(path.join(ui, f)).size > 1000, f);
  assert.ok(!/selawik/i.test(css + fs.readFileSync(path.join(ui, 'reader.js'), 'utf8')));
  assert.match(fs.readFileSync(path.join(ui, 'fonts', 'LICENSE-selawik.txt'), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
});
