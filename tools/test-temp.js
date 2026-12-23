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

// A break can fill memory outside the JavaScript heap (Buffers), which --max-old-space-size doesn't limit: 8 of them
// reached 32 GB on 2026-12-23. A thread of its own sees it even while the test is stuck in a loop, and stops the process.
const { Worker } = require('worker_threads');
const limit = (Number(process.env.NOVADM_TEST_MEMORY_MB) || 1536) * 1024 * 1024; // a normal test needs under 130 MB
new Worker(`setInterval(() => { if (process.memoryUsage.rss() > ${limit}) process.kill(process.pid, 'SIGKILL'); }, 250);`, { eval: true, execArgv: [] }).unref(); // without this the thread loads this file too, and starts a watch of its own
