'use strict';
// 1.9.8: the Downloads page and panel never open a file the virus scan flagged or whose checksum doesn't match
// (as the "Download finished" notification): it is shown in its folder.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');

function loadIpc(managers, shell) {
  const Module = require('module');
  const stub = (given = {}) => new Proxy(function () {}, { get: (_t, k) => (k in given ? given[k] : k === 'then' ? undefined : stub()), apply: () => undefined });
  const fake = stub({
    app: stub({ isPackaged: false, isReady: () => false, whenReady: () => new Promise(() => {}), getVersion: () => '0.0.0', getAppPath: () => '/app', getPath: () => os.tmpdir() }),
    ipcMain: stub({ handle() {} }), shell,
  });
  const id = require.resolve('electron');
  const saved = require.cache[id];
  const m = new Module(id); m.exports = fake; m.loaded = true; require.cache[id] = m;
  try {
    for (const k of Object.keys(require.cache)) if (k.includes(path.join('src', 'main')) && !/manager|backup/.test(k)) delete require.cache[k];
    return require('../src/main/ipc').registerIpc({ getManagers: () => managers, setPanel() {}, sendUI() {}, sendMediaState() {} });
  } finally { if (saved) require.cache[id] = saved; else delete require.cache[id]; }
}

test('openFile shows a flagged or mismatched file in its folder and opens the others', () => {
  const recs = {
    ok: { savePath: '/d/ok.pdf', scan: 'clean', verify: 'match' },
    threat: { savePath: '/d/bad.exe', scan: 'threat', verify: '' },
    mismatch: { savePath: '/d/iso.iso', scan: '', verify: 'mismatch' },
    scanning: { savePath: '/d/new.exe', scan: 'scanning', verify: '' },
    checking: { savePath: '/d/big.zip', scan: '', verify: 'checking' },
  };
  const calls = [];
  const shell = { openPath: (p) => calls.push(['open', p]), showItemInFolder: (p) => calls.push(['folder', p]) };
  const h = loadIpc({ downloads: { get: (id) => recs[id] } }, shell);
  for (const id of ['ok', 'threat', 'mismatch', 'scanning', 'checking', 'missing']) h['downloads.openFile']({ id });
  assert.deepStrictEqual(calls, [['open', '/d/ok.pdf'], ['folder', '/d/bad.exe'], ['folder', '/d/iso.iso'], ['folder', '/d/new.exe'], ['folder', '/d/big.zip']]);
});
