'use strict';
// "Restart to update": the installer closes a NovaDM that is still running, so NovaDM's own closing steps (saving the
// sign-ins that last until the browser closes, writing cookies, pausing downloads) must be done before it starts.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const { EventEmitter } = require('events');

test('the installer starts only after NovaDM has closed its own way: after an update, sites were signed out (1.10.7)', async () => {
  const done = []; const updater = Object.assign(new EventEmitter(), { quitAndInstall: (silent, run) => done.push(`installer ${silent} ${run}`) });
  const fakes = { electron: { app: { isPackaged: true } }, 'electron-updater': { autoUpdater: updater } };
  const load = Module._load; Module._load = function (id, ...r) { return fakes[id] || load.call(this, id, ...r); };
  try {
    delete require.cache[require.resolve('../src/main/updater')];
    const { createUpdater } = require('../src/main/updater');
    let release; const closing = new Promise((r) => { release = r; });
    const u = createUpdater({ onState() {}, beforeInstall: () => { done.push('closing'); return closing; } });
    updater.emit('update-downloaded', { version: '9.9.9' });
    const clicked = u.install(); u.install(); // a second click while closing starts nothing more
    await new Promise((r) => setTimeout(r, 20));
    assert.deepStrictEqual(done, ['closing'], 'nothing is installed while NovaDM is still closing');
    release(); await clicked;
    assert.deepStrictEqual(done, ['closing', 'installer true true']);
  } finally { Module._load = load; delete require.cache[require.resolve('../src/main/updater')]; }
});

test('the update check sends no identifier: electron-updater adds a random id of its own (1.11.1 review)', () => {
  const { AppUpdater } = require('electron-updater/out/AppUpdater');
  const fake = { on() {}, requestHeaders: null, computeFinalHeaders: AppUpdater.prototype.computeFinalHeaders };
  const id = require.resolve('electron-updater'); const saved = require.cache[id];
  const m = new (require('module'))(id); m.exports = { autoUpdater: fake }; m.loaded = true; require.cache[id] = m;
  try { require('../src/main/updater').createUpdater({ onState() {} }); } finally { if (saved) require.cache[id] = saved; else delete require.cache[id]; }
  assert.deepStrictEqual(fake.computeFinalHeaders({ 'x-user-staging-id': 'abc', accept: '*/*' }), { accept: '*/*' });
});
