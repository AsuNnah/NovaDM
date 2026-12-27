'use strict';
// 1.11.0 (Windows random-click test): a tab icon that finished loading after its window closed updated the tab, and
// browser.js read the gone window's state: "Cannot read properties of undefined (reading 'activeId')" in the main process.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'electron' ? new Proxy({}, { get: (_t, k) => (k === 'app' ? { getPath: () => require('os').tmpdir(), on() {}, isPackaged: false } : function () {}) }) : load.call(this, id, ...rest);
};
const { Browser } = require('../src/main/browser');
Module._load = load;

test('a late update to a tab whose window has closed is ignored, not a crash in the main process', () => {
  const tab = { id: 7, win: 'w2', url: 'https://a.example/', title: 'A' }; // its window, w2, is gone
  const sent = [];
  const fake = Object.assign(Object.create(Browser.prototype), {
    tabs: new Map([[7, tab]]), cur: 'normal', groups: { normal: { order: [], activeId: null, parentView: {} } },
    emit: (...a) => sent.push(a), send: (...a) => sent.push(a),
  });
  for (const m of ['refreshTabState', 'serializeTab']) assert.doesNotThrow(() => fake[m](tab), m);
  assert.equal(fake.cur, 'normal', 'the current window is unchanged');
});
