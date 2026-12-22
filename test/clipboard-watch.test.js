'use strict';
// clipboard-watch.js: links copied in other apps are offered as downloads; NovaDM's own copies and old text are not.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const Module = require('module');

let board = '';
const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? { clipboard: { readText: async () => { if (board instanceof Error) throw board; return board; }, writeText: (t) => { board = t; } } } : load.call(this, id, ...rest); };
const { ClipboardWatcher, copyText } = require('../src/main/clipboard-watch');

function setup(t, data = {}) {
  const settings = Object.assign(new EventEmitter(), { data: { clipboardWatch: true, clipboardExtensions: '.zip, MP4;iso', ...data }, get(k) { return this.data[k]; } });
  settings.set = (p) => { Object.assign(settings.data, p); settings.emit('change', p); };
  const w = new ClipboardWatcher(settings);
  t.after(() => w.stop());
  const offers = []; w.on('links', (l) => offers.push(l));
  const copy = async (text) => { board = text; await w.tick(); return offers.splice(0); };
  return { w, settings, copy };
}
const settle = () => new Promise((r) => setImmediate(r));

test('only links to the chosen file types, streams and magnets are offered, and each copy once', async (t) => {
  board = 'https://a.example/before.zip';
  const { copy } = setup(t); await settle();
  assert.deepStrictEqual(await copy('https://a.example/before.zip'), [], 'what was copied before NovaDM watched');
  assert.deepStrictEqual(await copy('see https://a.example/a.ZIP and https://a.example/page.html'), [['https://a.example/a.ZIP']]);
  assert.deepStrictEqual(await copy('see https://a.example/a.ZIP and https://a.example/page.html'), [], 'unchanged text');
  const magnet = 'magnet:?xt=urn:btih:' + 'a'.repeat(40);
  assert.deepStrictEqual(await copy(`https://a.example/live.m3u8?x=1\n${magnet}\nhttps://a.example/v.mp4#t`), [['https://a.example/live.m3u8?x=1', magnet, 'https://a.example/v.mp4#t']]);
  assert.deepStrictEqual(await copy('just words, and https://a.example/%zz.zip'), [], 'a broken address');
  assert.deepStrictEqual(await copy('https://a.example/x.zip ' + 'x'.repeat(200001)), [], 'a whole document');
  assert.deepStrictEqual(await copy(new Error('locked by another app')), []);
});

test('a link NovaDM copied itself is not offered; the same link copied elsewhere later is', async (t) => {
  board = '';
  const { w, copy } = setup(t); await settle();
  copyText('https://a.example/own.zip'); await w.tick();
  assert.deepStrictEqual(await copy(board), []);
  await copy('other');
  assert.deepStrictEqual(await copy('https://a.example/own.zip'), [['https://a.example/own.zip']]);
});

test('off means off: nothing is read, and text copied while it was off is not offered when it is on again', async (t) => {
  board = '';
  const { w, settings, copy } = setup(t); await settle();
  settings.set({ clipboardWatch: false });
  assert.deepStrictEqual(await copy('https://a.example/off.zip'), []);
  assert.equal(w.timer, null);
  settings.set({ clipboardWatch: true }); await settle();
  assert.deepStrictEqual(await copy('https://a.example/off.zip'), []);
  assert.deepStrictEqual(await copy('https://a.example/on.zip'), [['https://a.example/on.zip']]);
});
