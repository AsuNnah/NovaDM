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

test('qc-fuzz --strict: a finding ends with exit code 1, without --strict with 0', () => {
  const { spawnSync } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
  // A stand-in for the DASH reader that always crashes, put in its place in the check's own threads.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-fz-')); const hook = path.join(dir, 'hook.js');
  fs.writeFileSync(hook, "const M = require('module'); const load = M._load; M._load = function (id, ...r) { const m = load.call(this, id, ...r); return /media[\\\\/]dash/.test(id) ? new Proxy(m, { get: (t, k) => (typeof t[k] === 'function' ? () => { throw new TypeError('planted'); } : t[k]) }) : m; };");
  const run = (...a) => spawnSync(process.execPath, ['-r', hook, path.join(__dirname, '..', 'tools', 'qc-fuzz.js'), '--only', 'dash', '--seconds', '1', ...a], { encoding: 'utf8' });
  const r = run('--strict');
  assert.match(r.stdout, /planted/); assert.equal(r.status, 1); assert.equal(run().status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
