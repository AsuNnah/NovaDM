'use strict';
// 1.8.4 Faster and leaner: fixes from the 2026-11-24 audit (AU-15, AU-19, AU-20, AU-22, AU-26, AU-27, AU-29).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

test('AU-15: a double-click on a finished download\'s name opens it once', () => {
  const js = src('ui/downloads.js');
  const name = /querySelector\('\.nm b'\)\.onclick = \((e)?\) => \{([^\n]*)/.exec(js);
  assert.ok(name && /e\.detail > 1/.test(name[2]), 'the second and third click of a double-click do nothing on the name');
  const dbl = /el\.ondblclick = \(e\) => \{([^\n]*)/.exec(js);
  assert.ok(dbl && /\.nm b/.test(dbl[1]), 'the row\'s double-click leaves the name to its own click');
});

test('AU-26: a tab keeps detecting media past 200 items; the oldest one that is not playing makes room', () => {
  const { MediaRegistry } = require('../src/main/media/registry');
  const reg = new MediaRegistry({ fetchText: async () => { throw new Error('none'); }, getSetting: (k) => ({ minMediaKB: 0 }[k]) });
  const tab = 1;
  reg.setPageInfo(tab, { url: 'https://feed.example/', title: 'Feed' });
  const mp4 = (i, extra = {}) => ({ id: i, url: `https://feed.example/v/${i}.mp4`, method: 'GET', statusCode: 200, resourceType: 'media',
    headers: { 'content-type': 'video/mp4', 'content-length': String(5 * 1024 * 1024) }, ...extra });
  for (let i = 0; i < 205; i++) reg.onResponse(tab, mp4(i));
  const urls = reg.list(tab).items.map((x) => x.url);
  assert.strictEqual(urls.length, 200);
  assert.ok(urls.includes('https://feed.example/v/204.mp4'), 'the newest video is listed');
  assert.ok(!urls.includes('https://feed.example/v/0.mp4'), 'the oldest made room');
});

test('AU-27: the toolbar Downloads panel waits while you type or click in it, and shows at most 30 rows', () => {
  const js = src('ui/panel.js');
  const on = /api\.on\('downloads', \(d\) => \{([^\n]*)\}\);/.exec(js);
  assert.ok(on && /busy\(\)/.test(on[1]), 'an update while busy is held');
  assert.match(js, /const focused = [^\n]*document\.activeElement/);
  assert.match(js, /function busy\(\)[^\n]*focused\(\)[^\n]*pressed/, 'busy: typing in the panel or a mouse button held down');
  assert.match(js, /sort\(\(a, b\) => rank\[dlState\(a\)\] - rank\[dlState\(b\)\]\)\.slice\(0, 30\)/, 'at most 30 rows, running ones first');
  assert.match(js, /pointercancel/, 'a press that never ends doesn\'t hold the list');
});

test('AU-19: big bookmark sets: lookups by address stay right after changes; deleting or moving many sends one update', () => {
  const os = require('os');
  const { Bookmarks } = require('../src/main/bookmarks');
  const b = new Bookmarks(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-bm184-')));
  const ids = [];
  for (let i = 0; i < 5000; i++) ids.push(b.add({ url: `https://s${i}.example/`, title: 'S' + i, parent: 'bar' }).id);
  const f = b.addFolder('Old', 'other');
  let updates = 0;
  b.on('changed', () => updates++);
  assert.strictEqual(b.moveMany(ids.slice(0, 1000), f.id), 1000);
  assert.strictEqual(updates, 1, 'moving 1,000 bookmarks: one update');
  b.removeMany(ids.slice(1000, 3000));
  assert.strictEqual(updates, 2, 'deleting 2,000 bookmarks: one update');
  assert.strictEqual(b.has('https://s1500.example/'), false, 'a deleted address is no longer starred');
  assert.strictEqual(b.find('https://s10.example/').parent, f.id);
  b.update(ids[4000], { url: 'https://renamed.example/' });
  assert.strictEqual(b.has('https://renamed.example/'), true, 'an edited address is found');
  assert.strictEqual(b.has('https://s4000.example/'), false);
  const t0 = Date.now();
  for (let i = 0; i < 100000; i++) b.has(`https://s${i % 5000}.example/`);
  assert.ok(Date.now() - t0 < 500, `100,000 lookups took ${Date.now() - t0} ms`);
});

test('AU-22: a stream resumed after Refresh link starts over when the quality changed, even with the same part count', async () => {
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-au22-'));
  // HLS: the saved progress names the quality it was downloading.
  const { HlsDownload } = require('../src/main/download/hls-dl');
  const part = path.join(dir, 'v.mp4.part');
  fs.writeFileSync(part, Buffer.alloc(100));
  const meta = (variant) => fs.writeFileSync(part + '.meta', JSON.stringify({ v: 1, nextWrite: 2, writtenBytes: 100, container: 'fmp4', totalSegments: 10, keys: {}, variant }));
  const eng = (variant) => Object.assign(Object.create(HlsDownload.prototype), { metaPath: part + '.meta', partPath: part, live: false, totalSegments: 10, segments: [], _keyCache: new Map(), _variant: variant });
  meta('1855000|720');
  assert.strictEqual(HlsDownload.prototype.tryResume.call(eng('800000|360')), false, 'another quality: start over');
  meta('1855000|720');
  const same = eng('1855000|720');
  assert.strictEqual(HlsDownload.prototype.tryResume.call(same), true, 'the same quality: continue');
  fs.closeSync(same._out);
  // The master link expired and the saved playlist copy is used: the quality isn't known now, so the bytes are kept.
  fs.writeFileSync(part, Buffer.alloc(100)); meta('1855000|720');
  const fallback = eng(undefined);
  assert.strictEqual(HlsDownload.prototype.tryResume.call(fallback), true, 'an unknown quality never wipes the part file');
  fs.closeSync(fallback._out);
  // Joined tracks (DASH, or HLS with separate sound): the refreshed tracks must be the same quality too.
  const { MergeDownload } = require('../src/main/download/merge-dl');
  const tracks = (h) => [{ kind: 'video', variant: `${h}`, segments: [1, 2, 3] }, { kind: 'audio', variant: 'en', segments: [1, 2, 3] }];
  const m = Object.assign(Object.create(MergeDownload.prototype), { tracksPath: path.join(dir, 't.json'), metaPath: path.join(dir, 'm.meta') });
  fs.writeFileSync(m.tracksPath, JSON.stringify(tracks(720))); fs.writeFileSync(m.metaPath, '{}');
  m.resolveTracks = async () => { m.tracks = tracks(360); };
  await m.refreshTracks();
  assert.strictEqual(fs.existsSync(m.metaPath), false, 'the saved progress is dropped');
});

test('AU-29: a country profile that is on but missing fails closed for yt-dlp and torrents too, as for browsing', async () => {
  const { profileProxyEnv, proxyConfig } = require('../src/main/proxy');
  const { Aria2 } = require('../src/main/torrent/aria2');
  const fake = (d) => ({ get: (k) => d[k] });
  const gone = fake({ proxyProfile: 'deleted-id', proxyProfiles: [] });
  assert.strictEqual(proxyConfig(gone).proxyRules, 'http://127.0.0.1:9', 'browsing: a dead local port');
  assert.strictEqual(profileProxyEnv(gone).https_proxy, 'http://127.0.0.1:9', 'yt-dlp: the same dead port, never your own connection');
  await assert.rejects(new Aria2({ settings: gone, userDataDir: 'x' }).start(), (e) => e.code === 'NOVADM_PROFILE');
  assert.strictEqual(profileProxyEnv(fake({ proxyProfile: '' })), null, 'no profile: nothing set');
});

test('TD-010: one set of add-on handlers for yt-dlp, FFmpeg and aria2, from one module', async () => {
  const { addonHandlers } = require('../src/main/addons-ipc');
  const calls = []; const store = { ytdlpPath: 'a', ffmpegPath: 'b', aria2Path: 'c' };
  const mgr = (name) => ({ status: () => ({ name }), uninstall: () => calls.push('uninstall ' + name), install: async (push, opts) => { push({ phase: 'done' }); calls.push(`install ${name} ${JSON.stringify(opts)}`); return { name }; } });
  const sent = [];
  const m = { ytdlp: mgr('ytdlp'), ffmpeg: mgr('ffmpeg'), aria2: mgr('aria2'), settings: { set: (p) => Object.assign(store, p) },
    browser: { internalTabs: () => [{ wc: { send: (...a) => sent.push(a.slice(1, 2).join()) } }] }, win: null };
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: ['C:\\tools\\x.exe'] }) };
  const h = addonHandlers(() => m, dialog);
  for (const p of ['ytdlp', 'ffmpeg', 'torrents']) for (const k of ['status', 'install', 'uninstall', 'choose']) assert.strictEqual(typeof h[`${p}.${k}`], 'function', `${p}.${k}`);
  assert.deepStrictEqual(await h['ffmpeg.install']({ newest: true }), { ok: true, status: { name: 'ffmpeg', previous: null } });
  assert.ok(calls.includes('install ffmpeg {"newest":true}'));
  assert.deepStrictEqual(sent, ['ffmpeg'], 'progress goes to the Settings page under the add-on\'s name');
  await h['torrents.uninstall']();
  assert.strictEqual(store.aria2Path, '');
  await h['ytdlp.choose']();
  assert.strictEqual(store.ytdlpPath, 'C:\\tools\\x.exe');
  m.ytdlp.install = async () => { throw new Error('offline'); };
  assert.deepStrictEqual(await h['ytdlp.install'](), { ok: false, error: 'offline' });
  assert.doesNotMatch(src('main/ipc.js'), /'ffmpeg\.install'|'torrents\.choose'/, 'ipc.js no longer has its own copies');
});
