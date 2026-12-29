'use strict';
// 1.11.1: the six settings that got a control refuse values that would break downloads, torrents or the Home button.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

test('retries, waits, part size, torrent port and home page: good values are kept, bad ones refused', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nd-limits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = require.resolve('electron'); const saved = require.cache[id];
  const m = new Module(id); m.exports = { app: { isPackaged: false, getPath: () => dir } }; m.loaded = true; require.cache[id] = m;
  let s;
  try { delete require.cache[require.resolve('../src/main/settings')]; s = new (require('../src/main/settings').Settings)(); } finally { if (saved) require.cache[id] = saved; else delete require.cache[id]; }
  const good = { retries: 0, retryDelaySec: 300, timeoutSec: 5, minSplitKB: 64, torrentPort: 1024, homepage: 'https://example.org/a' };
  s.set(good);
  for (const [k, v] of Object.entries(good)) assert.equal(s.get(k), v, k);
  for (const [k, list] of Object.entries({ retries: [-1, 101, '5', 1.5, null], retryDelaySec: [0, 301], timeoutSec: [4, 601, NaN], minSplitKB: [0, 63, 102401], torrentPort: [80, 1023, 65536, -1],
    homepage: ['javascript:alert(1)', 'file:///etc/passwd', 'https://', 'novadm://settings', 5] })) {
    for (const v of list) { s.set({ [k]: v }); assert.equal(s.get(k), good[k], `${k} = ${v}`); }
  }
  for (const [typed, kept] of [['example.org', 'https://example.org'], ['192.168.1.1', 'http://192.168.1.1'], ['localhost:3000/x', 'http://localhost:3000/x'], ['', 'novadm://newtab']]) { s.set({ homepage: typed }); assert.equal(s.get('homepage'), kept, typed); }
  // Saved by an older version, from an imported backup: not used.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ retries: -1, timeoutSec: 45, homepage: 'file:///etc/passwd' }));
  require.cache[id] = m;
  try { const old = new (require('../src/main/settings').Settings)(); assert.deepEqual([old.get('retries'), old.get('timeoutSec'), old.get('homepage')], [10, 45, 'novadm://newtab']); } finally { if (saved) require.cache[id] = saved; else delete require.cache[id]; }
  s.set({ torrentPort: 0, homepage: 'novadm://newtab' });
  assert.equal(s.get('torrentPort'), 0); assert.equal(s.get('homepage'), 'novadm://newtab');
});
