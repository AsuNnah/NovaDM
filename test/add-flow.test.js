'use strict';
// add-flow.js: what happens between "download this" and the download: the dialog, duplicates, several links, refreshed links.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const load = Module._load;
let probe = async () => ({ size: -1, disposition: '', mime: '' });
Module._load = function (id, ...rest) {
  if (id === 'electron') return { dialog: { showOpenDialog: async (_w, o) => ({ canceled: o.defaultPath === '/none', filePaths: ['/chosen'] }) }, net: {} };
  const m = load.call(this, id, ...rest);
  return id === './net' ? { ...m, probe: (...a) => probe(...a) } : m;
};
const { AddFlow, specFromUrl } = require('../src/main/add-flow');

function setup(t, data = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settings = { get: (k) => data[k], set: (p) => Object.assign(data, p) };
  const d = {
    settings, records: new Map(), added: [], resumed: [], dup: null,
    get: (id) => d.records.get(id), findDuplicate: () => d.dup, queues: () => [{ id: 'main', name: 'Main' }], placeFor: (s) => ({ folder: '/dl/' + (s.category || 'other') }),
    add(s) { const rec = { id: 'n' + d.added.length, ...s }; d.added.push(s); d.records.set(rec.id, rec); return rec; },
    resume: (id) => d.resumed.push(id), refreshLink: async (id, url) => { if (url.includes('bad')) throw new Error('other file'); d.refreshed = [id, url]; },
  };
  const ui = []; const notes = [];
  const flow = new AddFlow({ downloads: d, settings, browser: { createTab: (o) => { d.opened = o; return 5; } }, sendUI: (name, p) => ui.push([name, p]), setPanel() {}, getWindow: () => null, notify: (n) => notes.push(n.title) });
  const next = () => { t.mock.timers.tick(150); return ui.filter(([n]) => n !== 'close-panel').splice(-1)[0]; };
  return { flow, d, data, ui, notes, next };
}
const spec = (url, more) => ({ ...specFromUrl(url), size: 10, ...more });

test('the dialog asks, and what was answered is what gets downloaded', (t) => {
  const { flow, d, ui } = setup(t);
  assert.deepStrictEqual(flow.request(spec('https://a.example/a%20b.zip')), { ok: true, pending: true });
  const [name, ask] = ui[0];
  assert.deepStrictEqual([name, ask.name, ask.size, ask.folder, ask.duplicate], ['download-ask', 'a b.zip', 10, '/dl/other', null]);
  assert.equal(flow.respond({ reqId: ask.reqId + 1, action: 'start' }).ok, false, 'an answer to another question');
  assert.equal(d.added.length, 0);
  assert.ok(flow.respond({ reqId: ask.reqId, action: 'paused', name: '../x:y.zip', folder: '/f', speedLimitKBps: 5, checksum: 'abc', queue: 'q' }).id);
  const got = d.added[0];
  assert.ok(!/[/\\:]/.test(got.name), got.name);
  assert.deepStrictEqual([got.dir, got.speedLimitKBps, got.expectedHash, got.queue, got.start, got.allowRename], ['/f', 5, 'abc', 'q', false, false]);
});

test('a download that arrives right after an answer keeps its question', (t) => {
  const { flow, d, ui, next } = setup(t);
  flow.request(spec('https://a.example/1.zip'));
  flow.respond({ reqId: ui[0][1].reqId, action: 'cancel' });
  flow.request(spec('https://a.example/2.zip'));
  assert.ok(flow.respond({ reqId: next()[1].reqId, action: 'start' }).ok);
  assert.deepStrictEqual(d.added.map((s) => s.url), ['https://a.example/2.zip']);
});

test('cancel adds nothing; Esc goes on to the next question; "don\'t ask again" is kept', (t) => {
  const { flow, d, data, ui, next } = setup(t);
  for (const n of [1, 2, 3]) flow.request(spec(`https://a.example/${n}.zip`));
  assert.equal(ui.length, 1, 'one question at a time');
  flow.respond({ reqId: ui[0][1].reqId, action: 'cancel' });
  assert.equal(next()[1].name, '2.zip'); flow.dismiss();
  const third = next()[1]; assert.equal(third.name, '3.zip');
  flow.respond({ reqId: third.reqId, action: 'start', dontAsk: true });
  assert.deepStrictEqual([d.added.map((s) => s.url), data.skipEditor], [['https://a.example/3.zip'], true]);
  assert.equal(flow.request(spec('https://a.example/4.zip')).id, 'n1', 'no question any more');
  assert.ok(flow.request(spec('https://a.example/5.zip'), { origin: 'clipboard' }).pending, 'nobody clicked a copied link: always ask');
});

test('a link that is already in the list is pointed out, or resumed when it is unfinished', (t) => {
  const { flow, d, data, ui } = setup(t);
  d.dup = { id: 'old', name: 'a.zip', state: 'paused' };
  flow.request(spec('https://a.example/a.zip'));
  assert.deepStrictEqual(ui[0][1].duplicate, d.dup);
  flow.respond({ reqId: ui[0][1].reqId, action: 'resumeExisting' });
  data.skipEditor = true;
  assert.deepStrictEqual(flow.request(spec('https://a.example/a.zip')), { ok: true, id: 'old', resumed: true });
  assert.deepStrictEqual([d.resumed, d.added.length], [['old', 'old'], 0]);
  d.dup.state = 'done'; flow.request(spec('https://a.example/a.zip')); assert.equal(d.added.length, 1, 'finished: downloaded again');
});

test('several links: a pick list without repeats or other kinds of address; one link: the normal question', (t) => {
  const { flow, d, ui, next } = setup(t);
  assert.equal(flow.requestLinks(['javascript:alert(1)', 'file:///etc/passwd']).ok, false);
  assert.equal(flow.requestLinks(['https://a.example/1.zip', 'https://a.example/1.zip', 'https://a.example/2.m3u8', 'https://a.example/3.zip', 'ftp://x/y']).count, 3);
  const [name, ask] = ui[0]; assert.deepStrictEqual([name, ask.links.map((l) => l.name)], ['links-ask', ['1.zip', '2.m3u8', '3.zip']]);
  assert.equal(flow.respond({ reqId: ask.reqId, action: 'start', selected: [1, 2], folder: '/f' }).count, 2);
  assert.deepStrictEqual(d.added.map((s) => [s.kind, s.playlistUrl || s.url, s.dir]), [['hls', 'https://a.example/2.m3u8', '/f'], ['http', 'https://a.example/3.zip', '/f']]);
  flow.requestLinks(['https://a.example/9.zip']); assert.equal(next()[0], 'download-ask'); flow.dismiss();
  const magnet = 'magnet:?xt=urn:btih:' + 'a'.repeat(40) + '&dn=Album';
  flow.requestLinks([magnet, 'https://a.example/9.zip']); assert.deepStrictEqual(next()[1].links[0], { url: magnet, name: 'Album' }); flow.dismiss();
  flow.requestLinks([magnet]); assert.equal(next()[1].url, magnet);
});

test('while the dialog is open the server is asked for the size and the real name; a late answer is dropped', async (t) => {
  const { flow, ui } = setup(t);
  probe = async () => ({ size: 900, disposition: 'attachment; filename="Real name.zip"', mime: 'application/zip' });
  flow.request(spec('https://a.example/get?id=1', { size: 0 })); await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual([ui[1][0], ui[1][1].size, ui[1][1].name], ['download-ask-update', 900, 'Real name.zip']);
  flow.dismiss(); t.mock.timers.tick(150); ui.length = 0;
  let done; let answer; probe = () => new Promise((r, reject) => { done = reject; answer = r; });
  flow.request(spec('https://a.example/b', { size: 0 })); done(new Error('HTTP 503')); await new Promise((r) => setImmediate(r));
  assert.match(ui[1][1].warning, /did not answer: HTTP 503/);
  flow.dismiss(); t.mock.timers.tick(150); ui.length = 0;
  flow.request(spec('https://a.example/c', { size: 0 })); flow.dismiss(); done(new Error('late')); await new Promise((r) => setImmediate(r));
  assert.equal(ui.length, 1);
  t.mock.timers.tick(150); ui.length = 0;
  flow.request(spec('https://a.example/d', { size: 0 })); flow.dismiss(); answer({ size: 5, disposition: '', mime: '' }); await new Promise((r) => setImmediate(r));
  assert.equal(ui.length, 1);
});

test('Refresh link: the next matching download in that tab continues the old one, and only that', async (t) => {
  const { flow, d, notes } = setup(t);
  d.records.set('f', { id: 'f', kind: 'http', state: 'error', name: 'a.zip', pageUrl: 'https://a.example/p', incognito: true });
  d.records.set('nopage', { id: 'nopage', kind: 'http' });
  assert.equal(flow.refreshFromPage('nopage').ok, false);
  assert.equal(flow.refreshFromPage('f').tabId, 5);
  assert.deepStrictEqual(d.opened, { url: 'https://a.example/p', incognito: true }, 'a private download stays private');
  assert.ok(flow.request(spec('https://a.example/v.m3u8', { tabId: 5 })).pending, 'a stream is not that file'); flow.dismiss();
  assert.ok((await flow.request(spec('https://a.example/new.zip', { tabId: 5 }))).refreshed);
  assert.deepStrictEqual([d.refreshed, d.added.length, flow.armedFor(5)], [['f', 'https://a.example/new.zip'], 0, undefined]);
  flow.refreshFromPage('f');
  assert.equal((await flow.request(spec('https://a.example/bad.zip', { tabId: 5 }))).ok, false);
  assert.deepStrictEqual(notes, ['Link refreshed', 'Could not refresh the link']);
});

test('a magnet link\'s files: the numbers chosen are the ones downloaded; closing the question chooses none', async (t) => {
  const { flow, data, ui, next } = setup(t);
  const files = [{ index: 1, path: 'a', length: 1 }, { index: 2, path: 'b', length: 2 }, { index: 3, path: 'c', length: 3 }];
  assert.equal(await flow.askTorrentFiles({ name: 'T' }, files.slice(0, 1)), '1', 'one file: nothing to ask');
  const picked = flow.askTorrentFiles({ name: 'T' }, files);
  flow.respond({ reqId: ui[0][1].reqId, action: 'start', selected: [0, 2] }); assert.equal(await picked, '1,3');
  const closed = flow.askTorrentFiles({ name: 'T' }, files); next(); flow.dismiss(); assert.equal(await closed, null);
  data.torrentAskFiles = false; assert.equal(await flow.askTorrentFiles({ name: 'T' }, files), '1,2,3');
  assert.equal(flow.requestTorrentFile(Buffer.from('not a torrent')).ok, false);
});

test('choosing a folder: the choice, or nothing when cancelled', async (t) => {
  const { flow } = setup(t);
  assert.deepStrictEqual([await flow.chooseFolder('/a'), await flow.chooseFolder('/none')], ['/chosen', '']);
});
