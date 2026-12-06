'use strict';
// 1.9.1 Safer downloads: fixes from the 2026-12-06 audit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

test('R01: the page\'s video Download button reacts only to real clicks and real pointer moves', () => {
  const js = src('main/detect-preload.js');
  const click = /btn\.addEventListener\('click', \(e\) => \{([\s\S]*?)send\('novadm:download-video'/.exec(js);
  assert.ok(click && /if \(!e\.isTrusted\) return;/.test(click[1]), 'a scripted click() never downloads');
  assert.match(js, /function onPointerMove\(e\) \{\n  if \(!e\.isTrusted\) return;/, 'a scripted pointermove never shows the button');
});
