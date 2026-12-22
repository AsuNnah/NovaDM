'use strict';
// background.js: the tray icon, staying awake, and what happens when all downloads are finished.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

const calls = [];
class Tray extends EventEmitter { setToolTip(t) { this.tip = t; } setContextMenu(m) { this.menu = m; } destroy() { this.gone = true; } }
const app = Object.assign(new EventEmitter(), { quit: () => calls.push('quit') });
const electron = {
  app, Tray, Menu: { buildFromTemplate: (m) => m }, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  powerSaveBlocker: { start: () => { calls.push('awake'); return 0; }, stop: () => calls.push('may sleep') },
};
const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? electron : load.call(this, id, ...rest); };
const { Background } = require('../src/main/background');
process.env.NOVADM_USERDATA = 'test'; // no login item
const POWER = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-bg-')), 'power');
process.env.NOVADM_DRYRUN_POWER = POWER;
const powered = () => { try { return fs.readFileSync(POWER, 'utf8'); } catch { return ''; } finally { fs.rmSync(POWER, { force: true }); } };

function setup(data = {}) {
  calls.length = 0;
  const s = { active: 0, speed: 0 };
  const settings = Object.assign(new EventEmitter(), { get: (k) => data[k], set: (p) => Object.assign(data, p) });
  const downloads = Object.assign(new EventEmitter(), { queue: [], activeSummary: () => s, busy: () => s.active > 0, pauseAll: () => calls.push('pause'), resumeAll: () => calls.push('resume') });
  const win = { shown: true, isVisible() { return this.shown; }, hide() { this.shown = false; }, isFocused: () => true };
  const notes = [];
  const b = new Background({ settings, downloads, getWindow: () => win, showWindow: () => { win.shown = true; }, notify: (n) => notes.push(n.title), sendUI: (n) => calls.push(n), setPanel() {} });
  return { b, s, data, downloads, win, notes };
}

test('closing the window: quits, unless something is downloading or waiting, or the setting says otherwise', () => {
  const { b, s, data, downloads } = setup();
  assert.equal(b.keepRunningOnClose(), false);
  s.active = 1; assert.equal(b.keepRunningOnClose(), true);
  s.active = 0; downloads.queue.push({}); assert.equal(b.keepRunningOnClose(), true, 'a waiting download counts');
  data.closeToTray = 'never'; assert.equal(b.keepRunningOnClose(), false);
  data.closeToTray = 'always'; downloads.queue.length = 0; assert.equal(b.keepRunningOnClose(), true);
  b.quitting = true; assert.equal(b.keepRunningOnClose(), false, 'Quit always quits');
});

test('hiding shows the icon and says why, once; "still downloading" only when that is so', () => {
  const { b, s, win, notes } = setup({ closeToTray: 'always' });
  b.hideToTray(); b.hideToTray();
  assert.deepStrictEqual([win.shown, !!b.tray, notes], [false, true, ['NovaDM is still open']]);
  const c = setup(); c.s.active = 2; c.s.speed = 3.4 * 1024 * 1024; c.b.hideToTray();
  assert.deepStrictEqual(c.notes, ['NovaDM is still downloading']);
  assert.equal(c.b.tray.tip, 'NovaDM: 2 downloading, 3.4 MB/s');
  assert.equal(s.active, 0);
});

test('the icon goes when downloads end with the window open, and stays while the window is hidden', () => {
  const { b, s, win } = setup();
  s.active = 1; b.updateTray(); const { tray } = b; assert.ok(tray);
  win.shown = false; s.active = 0; b.updateTray(); assert.ok(b.tray, 'the only way back to a hidden window');
  tray.emit('click'); assert.ok(win.shown);
  b.updateTray(); assert.ok(tray.gone && b.tray === null);
});

test('the icon\'s menu pauses, resumes and really quits', () => {
  const { b } = setup({ closeToTray: 'always' }); b.updateTray();
  for (const m of b.tray.menu) if (m.click && !/^Open/.test(m.label)) m.click();
  assert.deepStrictEqual(calls, ['pause', 'resume', 'quit']);
  assert.ok(b.quitting);
});

test('the PC stays awake while downloading, unless switched off', () => {
  const { b, s, data } = setup();
  s.active = 1; b.updateAwake(); b.updateAwake(); s.active = 0; b.updateAwake(); b.updateAwake();
  assert.deepStrictEqual(calls, ['awake', 'may sleep']);
  data.preventSleep = false; s.active = 1; b.updateAwake(); assert.equal(calls.length, 2);
});

test('all done: asks first, can be cancelled, runs once, and waits when a new download began', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { b, s, data } = setup();
  b.onAllDone(); t.mock.timers.tick(61000); assert.equal(powered(), '', 'nothing chosen');
  data.afterAllDone = 'shutdown';
  b.onAllDone(); assert.ok(calls.includes('afterdone-ask')); b.cancelCountdown(); t.mock.timers.tick(61000);
  assert.equal(powered(), ''); assert.equal(data.afterAllDone, 'shutdown');
  b.onAllDone(); s.active = 1; t.mock.timers.tick(61000); assert.equal(powered(), '', 'a download began meanwhile');
  s.active = 0; b.onAllDone(); b.onAllDone(); t.mock.timers.tick(59000); assert.equal(powered(), '', 'not before the minute is over');
  t.mock.timers.tick(1000); assert.equal(powered(), 'shutdown\n');
  assert.equal(data.afterAllDone, 'nothing'); b.onAllDone(); t.mock.timers.tick(61000); assert.equal(powered(), '', 'once');
});
