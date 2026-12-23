'use strict';
// node -r ./tools/test-temp.js <test>: a temp folder of its own for the test, gone when it ends. For mutation testing
// (stryker.config.json), which runs the download tests thousands of times: their files filled a 90 GB disk in an hour.
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = os.tmpdir();
// Those of tests that were killed (a break that never ends): nothing runs that long.
for (const f of fs.readdirSync(base).filter((x) => x.startsWith('novadm-tt-'))) {
  try { if (Date.now() - fs.statSync(path.join(base, f)).mtimeMs > 10 * 60000) fs.rmSync(path.join(base, f), { recursive: true, force: true }); } catch {} // another test may be removing it
}
const dir = fs.mkdtempSync(path.join(base, 'novadm-tt-'));
for (const k of ['TMPDIR', 'TEMP', 'TMP']) process.env[k] = dir;
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }); // Windows may still hold a file
