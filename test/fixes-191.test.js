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

test('R02: a stream segment or key that never ends stops at its size limit instead of filling memory', async () => {
  const { PassThrough } = require('stream');
  const { readAll } = require('../src/main/download/merge-dl');
  const res = new PassThrough();
  let aborted = false;
  const p = readAll({ res, abort: () => { aborted = true; } }, { maxBytes: 64 * 1024 });
  const t = setInterval(() => res.write(Buffer.alloc(16 * 1024)), 1); // an endless body
  await assert.rejects(p, /Response too large/);
  clearInterval(t);
  assert.ok(aborted, 'the connection is closed');
  const ok = new PassThrough();
  const q = readAll({ res: ok, abort() {} }, { maxBytes: 64 * 1024 });
  ok.end(Buffer.alloc(1000));
  assert.strictEqual((await q).length, 1000, 'a normal answer is read whole');
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '../src/main/download/hls-dl.js'), 'utf8'), /getBytes\(seg\.key\.url, null, 64 \* 1024\)/, 'keys get a small limit');
  assert.match(src('main/download/merge-dl.js'), /getBytes\(seg\.key\.url, null, false, null, 64 \* 1024\)/, 'keys of joined tracks too');
});

test('R06: scripts and other runnable files count as programs, so the default virus scan covers them', () => {
  const { categoryOf } = require('../src/main/util');
  const { wantsScan } = require('../src/main/download/postprocess');
  for (const f of ['invoice.scr', 'setup.ps1', 'a.vbs', 'run.js', 'x.hta', 'app.jar', 'doc.lnk', 'install.sh', 'game.run', 'app.desktop'])
    assert.ok(wantsScan('programs', categoryOf(f)), f);
  assert.ok(!wantsScan('programs', categoryOf('photo.jpg')));
});
