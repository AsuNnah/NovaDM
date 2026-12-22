'use strict';
// tools/qc-fuzz.js runs a real parser in its worker, tries many inputs, and tells a clear error from a crash.
const test = require('node:test');
const assert = require('node:assert');
const { fuzz, TARGETS } = require('../tools/qc-fuzz');

test('fuzz: a sound parser gets through a second of broken input', async () => {
  const r = await fuzz('magnet', 7, 1);
  assert.strictEqual(r.broken, undefined);
  assert.ok(r.cases > 50, `${r.cases} inputs`);
  assert.strictEqual(r.why, null);
});

test('fuzz: an unsafe file name and an address of another kind are wrong results', () => {
  const [, , names] = TARGETS.names;
  const parts = (sanitizeFilename) => ({ sanitizeFilename, filenameFromDisposition: () => '', filenameFromUrl: () => '' });
  assert.throws(() => names(parts(() => '../x'))('a'), /unsafe file name/);
  assert.throws(() => names(parts(() => 'aux.txt'))('a'), /unsafe file name/);
  assert.doesNotThrow(() => names(parts(() => 'report.pdf'))('a'));
  assert.throws(() => TARGETS.address[2]({ normalizeUrl: (x) => x })('javascript:alert(1)'), /would open/);
});
