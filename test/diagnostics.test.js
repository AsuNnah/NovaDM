'use strict';
// diagnostics.js ("Report a problem"), notify.js and extensions.js: small Electron parts around the browser.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const Module = require('module');

let supported = true; let answer = 0; const boxes = [];
class Notification extends EventEmitter { constructor(o) { super(); this.o = o; Notification.last = this; } static isSupported() { return supported; } show() { if (this.o.title === 'broken') throw new Error('no service'); this.shown = true; } }
const load = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'electron') return { Notification, app: { isPackaged: true, getPath: () => '/none' }, dialog: { showMessageBox: async (_w, o) => { boxes.push(o); return { response: answer }; } }, session: {} };
  if (id === 'electron-chrome-extensions') return { ElectronChromeExtensions: class {} };
  if (id === 'electron-chrome-web-store') return {};
  return load.call(this, id, ...rest);
};
const diagnostics = require('../src/main/diagnostics');
const { notify } = require('../src/main/notify');
const { Extensions } = require('../src/main/extensions');

const tool = (st) => ({ status: async () => { if (st instanceof Error) throw st; return st; } });
const app = { getVersion: () => '1.2.3', isPackaged: true, getAppMetrics: () => [1, 2], getGPUFeatureStatus: () => ({ canvas: 'enabled', webgl: 'disabled_off' }), getAppPath: () => '/opt/NovaDM' };
const report = (over = {}) => diagnostics.report({
  app, settings: { get: () => true, all: () => ({ theme: 'dark', proxyHost: 'secret.example', downloadDir: '', blocked: ['a', 'b'], sites: { x: 1 }, tabs: 3, searchEngines: ['mine'] }) },
  downloads: { list: () => [] }, ffmpeg: tool({ installed: true, version: '9.0' }), ytdlp: tool({ installed: false }), aria2: tool(new Error('blocked')), ...over,
});

test('the report says what is needed to find a bug: versions, add-ons, settings as values or as "set"', async () => {
  const text = await report({ browser: { tabs: new Map([[1, {}], [2, { discarded: true }], [3, { incognito: true }]]) }, extensions: { list: () => [{ name: 'Dark', version: '4' }] }, update: { version: '1.3.0', auto: true, phase: 'ready', error: 'slow' } });
  for (const line of ['NovaDM 1.2.3', 'GPU: webgl=disabled_off', 'Install: installed', 'Normal tabs: 2 (1 unloaded), private tabs: 1', 'Update 1.3.0: ready (slow)', 'FFmpeg: installed 9.0', 'yt-dlp: not installed', 'aria2: not installed (blocked)',
    'Chrome extensions: Dark 4', 'theme: dark', 'proxyHost: [set]', 'downloadDir: [empty]', 'blocked: 2 item(s)', 'sites: 1 item(s)', 'tabs: 3']) assert.ok(text.split('\n').includes(line), line);
  assert.ok(!/secret\.example|mine/.test(text));
});

test('downloads in the report: the site and how far it got, never the name; a private one shows nothing of the site', async () => {
  const list = [{ state: 'error', kind: 'hls', name: 'holiday.mp4', pageUrl: 'https://videos.example/watch?v=1', percent: 40, segments: 10, doneSegments: 4, errorCode: 'HTTP_403' }, { state: 'done', incognito: true, name: 'x', pageUrl: 'https://hidden.example/' }, { state: 'done' }];
  const text = await report({ downloads: { list: () => list } });
  assert.match(text, /error 1, done 2/); assert.match(text, /error: hls .*from videos\.example, 40% segments 4\/10 HTTP_403/); assert.match(text, /from a private tab/);
  assert.ok(!/holiday|hidden\.example|watch\?v/.test(text), text);
});

test('page crashes and errors of NovaDM\'s own pages are kept, private addresses and stopped adverts are not', (t) => {
  const before = { warn: console.warn, error: console.error }; const listeners = ['uncaughtExceptionMonitor', 'unhandledRejection'].map((n) => [n, process.listeners(n)]);
  t.after(() => { Object.assign(console, before); for (const [n, had] of listeners) for (const l of process.listeners(n)) if (!had.includes(l)) process.off(n, l); });
  console.error = () => {}; const events = new EventEmitter(); diagnostics.install(events);
  const page = (persistent) => ({ getURL: () => `https://${persistent ? 'open' : 'private'}.example/`, session: { isPersistent: () => persistent } });
  events.emit('render-process-gone', {}, page(true), { reason: 'crashed', exitCode: 5 }); events.emit('render-process-gone', {}, page(false), { reason: 'oom', exitCode: 1 });
  console.error('went wrong', new Error('boom'), { a: 1 }); console.error('electron: Failed to load URL: https://ad.example/ with error: ERR_BLOCKED_BY_CLIENT');
  const wc = new EventEmitter(); diagnostics.watchConsole(wc, 'toolbar');
  wc.emit('console-message', { level: 'error', message: 'x is not a function', sourceId: 'chrome.js', lineNumber: 9 }); wc.emit('console-message', { level: 'info', message: 'fine' });
  wc.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'app://ui/chrome.html', true); wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'app://ui/x.html', true);
  const kept = diagnostics.recent().join('\n');
  for (const s of ['crashed (exit 5) on https://open.example/', 'oom (exit 1) on a private tab', 'went wrong Error: boom', '{"a":1}', '[toolbar] x is not a function (chrome.js:9)', 'ERR_FILE_NOT_FOUND']) assert.ok(kept.includes(s), s);
  assert.ok(!/private\.example|ad\.example|fine|ERR_ABORTED/.test(kept));
  for (let i = 0; i < 600; i++) diagnostics.add('warn', ['line ' + i]);
  assert.deepStrictEqual([diagnostics.recent().length, /line 599$/.test(diagnostics.recent().at(-1))], [500, true]);
});

test('a notification: a click runs its action; without a notification service nothing breaks', () => {
  let clicked = 0; const n = notify({ title: 'Done', body: 'x'.repeat(400), onClick: () => clicked++ });
  assert.ok(n.shown && n.o.body.length === 250); n.emit('click'); assert.equal(clicked, 1);
  notify({ title: 'Done' }).emit('click');
  assert.equal(notify({ title: 'broken' }), null); supported = false; assert.equal(notify({ title: 'Done' }), null);
});

test('adding a Chrome extension: lists what it may access, warns when its blocking can\'t work, and Cancel is the default', async () => {
  const x = new Extensions(); const m = { name: 'Blocker', permissions: ['tabs', 'declarativeNetRequest', { odd: 1 }], host_permissions: Array.from({ length: 14 }, (_v, i) => `https://s${i}.example/*`) };
  answer = 0; assert.deepStrictEqual(await x.confirmInstall({ manifest: m }), { action: 'allow' });
  assert.match(boxes[0].detail, /tabs, declarativeNetRequest, https:\/\/s0.*s9\.example\/\*, …/); assert.match(boxes[0].detail, /its blocking will not work/);
  assert.deepStrictEqual([boxes[0].defaultId, boxes[0].cancelId], [1, 1]);
  answer = 1; assert.deepStrictEqual(await x.confirmInstall({ id: 'abc' }), { action: 'deny' }); assert.match(boxes[1].detail, /no special permissions/);
  assert.equal(await x.confirmUpdate({ name: 'Blocker' }, { version: '2' }, ['history']), false); assert.match(boxes[2].detail, /Version 2 will also be able to use: history$/);
  answer = 0; assert.equal(await x.confirmUpdate({ name: 'Blocker' }, { version: '2' }, ['history']), true);
});

test('Chrome extensions: the list, the options page, and which tab the library thinks is active', () => {
  const x = new Extensions(); assert.deepStrictEqual([x.list(), x.optionsUrl('a'), x.contextMenuItems()], [[], '', []]);
  x.ses = { getAllExtensions: () => [{ id: 'a', name: 'A', version: '1', manifest: { options_page: '/o.html' } }, { id: 'b', name: 'B', version: '2', manifest: { permissions: ['declarativeNetRequest'] } }] };
  assert.deepStrictEqual(x.list().map((e) => [e.id, e.hasOptions, e.limited]), [['a', true, false], ['b', false, true]]);
  assert.deepStrictEqual([x.optionsUrl('a'), x.optionsUrl('b'), x.optionsUrl('gone')], ['chrome-extension://a/o.html', '', '']);
  const front = {}; const back = {}; const told = [];
  x.browser = { tabs: new Map([[1, { wc: front }], [2, { wc: back }]]), kindOf: () => 'normal', groups: { normal: { activeId: 1 } } };
  x.ext = { addTab: () => told.push(['added', x._registering]), selectTab: (wc) => told.push(wc === front ? 'front' : 'back'), getContextMenuItems: () => { throw new Error('gone'); } };
  x.addTab(back); x.addTab(null); assert.deepStrictEqual(told, [['added', true], 'front']); assert.equal(x._registering, false); assert.deepStrictEqual(x.contextMenuItems(), []);
});
