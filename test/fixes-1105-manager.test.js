'use strict';
// 1.10.5, the download list, torrents and what happens after a download: each case failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');
const { EventEmitter } = require('events');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1105m-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? { app: { getPath: () => fs.mkdtempSync(path.join(root, 'data-')), on() {} }, nativeImage: {}, Menu: {}, Tray: class {} } : load.call(this, id, ...rest); };
const { DownloadManager } = require('../src/main/download/manager');
const { Background } = require('../src/main/background');
const { TorrentDownload } = require('../src/main/download/torrent-dl');
const { Aria2 } = require('../src/main/torrent/aria2');
const post = require('../src/main/download/postprocess');
const { parseLaunchArgs } = require('../src/main/api');
Module._load = load;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 5000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error('waited too long'); await sleep(20); } };
function manager(over = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'dl-'));
  const values = { downloadDir: dir, maxActive: 3, connections: 2, retries: 0, retryDelaySec: 1, timeoutSec: 5, scanDownloads: 'programs', markOfTheWeb: true, ...over };
  const settings = Object.assign(new EventEmitter(), { values, get: (k) => values[k], set(c) { Object.assign(values, c); this.emit('change', c); } });
  const scanned = [];
  const m = new DownloadManager(settings, null, { scanFile: async (f) => { scanned.push(f); return { result: 'clean' }; }, ...opts });
  return { m, dir, settings, scanned };
}
const net = require('../src/main/net');
async function serve(t, answer) {
  const s = http.createServer(answer); await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}`;
}
// The engines ask through Electron's network; here through plain Node.
net.open = (url, { headers = {}, range } = {}) => new Promise((resolve, reject) => {
  const req = http.get(url, { agent: false, headers: { ...headers, ...(range ? { range } : {}) } }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
  req.on('error', reject);
});

test('cancelling an unfinished download leaves a finished file with that name alone', async () => {
  const { m, dir } = manager();
  const rec = m.add({ kind: 'http', url: 'https://example.com/a.pdf', name: 'a.pdf', start: false });
  fs.writeFileSync(path.join(dir, 'a.pdf'), 'from another program'); fs.writeFileSync(path.join(dir, 'a.pdf.part'), 'half');
  await m.cancel(rec.id);
  assert.deepStrictEqual(fs.readdirSync(dir), ['a.pdf']);
  const done = m.add({ kind: 'http', url: 'https://example.com/b.pdf', name: 'b.pdf', start: false });
  fs.writeFileSync(done.savePath, 'done'); done.state = 'done';
  await m.cancel(done.id);
  assert.deepStrictEqual(fs.readdirSync(dir), ['a.pdf'], 'a finished one is deleted when asked');
});

test('a program that gets its name from the server is a program, and is scanned', async (t) => {
  const url = await serve(t, (req, res) => { res.writeHead(200, { 'content-disposition': 'attachment; filename="setup.exe"', 'content-length': 5 }); res.end('MZabc'); });
  const { m, scanned } = manager();
  const rec = m.add({ kind: 'http', url: `${url}/get?id=5` });
  await new Promise((r) => m.once('completed', r));
  assert.deepStrictEqual([rec.name, rec.category, scanned], ['setup.exe', 'programs', [rec.savePath]]);
});

test('"all finished" waits until the last file is unpacked', async () => {
  const { m } = manager({ extractArchives: true });
  let unpacked = false; const seen = [];
  m.extractFn = async () => { await sleep(2500); unpacked = true; return { ok: true, folder: root }; };
  m.on('all-done', () => seen.push(unpacked));
  const big = m.add({ kind: 'http', url: 'https://example.com/a.zip', name: 'a.zip', start: false }); const small = m.add({ kind: 'http', url: 'https://example.com/b.txt', name: 'b.txt', start: false });
  m.makeEngine = () => Object.assign(new EventEmitter(), { start() { setTimeout(() => this.emit('done'), 20); } });
  m.resume(big.id); await sleep(100); m.resume(small.id);
  await until(() => seen.length, 8000);
  assert.deepStrictEqual(seen, [true]);
});

test('the PC is not shut down while a new download runs', async () => {
  const log = path.join(root, 'power'); process.env.NOVADM_DRYRUN_POWER = log; process.env.NOVADM_AFTERDONE_SECONDS = '0.05';
  try {
    const { m, settings } = manager({ afterAllDone: 'shutdown' });
    const b = new Background({ settings, downloads: m, getWindow: () => null, showWindow() {}, notify() {}, sendUI() {}, setPanel() {} });
    const rec = m.add({ kind: 'http', url: 'https://example.com/a', name: 'a', start: false });
    b.onAllDone(); rec.state = 'downloading'; await sleep(200);
    assert.strictEqual(fs.existsSync(log), false); assert.strictEqual(settings.get('afterAllDone'), 'shutdown', 'it still happens when that one is finished');
    rec.state = 'done'; b.onAllDone(); await sleep(200);
    assert.strictEqual(fs.readFileSync(log, 'utf8'), 'shutdown\n');
  } finally { delete process.env.NOVADM_DRYRUN_POWER; delete process.env.NOVADM_AFTERDONE_SECONDS; }
});

test('two imported downloads with one name get their own files', () => {
  const { m, dir } = manager();
  const [a, b] = ['one', 'two'].map((d) => m.importRecord({ kind: 'http', name: 'v.mp4', savePath: `/elsewhere/${d}/v.mp4`, sources: [`https://example.com/${d}`], state: 'paused', category: 'other' }));
  assert.notStrictEqual(a.savePath, b.savePath); assert.strictEqual(b.name, path.basename(b.savePath)); assert.strictEqual(path.dirname(b.savePath), dir);
});

test('a torrent removed from the list stops uploading', () => {
  const { m } = manager(); const stopped = [];
  for (const [id, how] of [['x', () => m.remove('x')], ['y', () => m.clearCompleted()]]) {
    m.records.set(id, { id, kind: 'torrent', state: 'done', savePath: '/x', name: id }); m.seeders.set(id, { stopSeeding: async () => { stopped.push(id); } });
    how();
  }
  assert.deepStrictEqual([stopped, m.seeders.size, m.records.size], [['x', 'y'], 0, 0]);
});

test('an archive with a wrong checksum is not unpacked, and a failed unpacking leaves nothing', async () => {
  const { m, dir } = manager({ extractArchives: true }); let n = 0; m.extractFn = async () => { n++; return { ok: true, folder: dir }; };
  const rec = { id: 'z', kind: 'http', state: 'done', savePath: path.join(dir, 'a.zip'), name: 'a.zip', category: 'archives', verify: 'mismatch', sources: [] };
  m.records.set('z', rec);
  await m.postProcess(rec); assert.strictEqual(n, 0);
  await m.postProcess({ ...rec, verify: 'ok' }); assert.strictEqual(n, 1);
  fs.writeFileSync(path.join(dir, 'b.zip'), 'x');
  const tar = path.join(root, 'tar.sh'); fs.writeFileSync(tar, '#!/bin/sh\nprintf MZ > "$4/setup.exe"\nexit 1\n', { mode: 0o755 });
  if (process.platform === 'win32') return; // the stand-in is a shell script
  const r = await post.extractArchive(path.join(dir, 'b.zip'), { tarPath: tar });
  assert.strictEqual(r.ok, false); assert.deepStrictEqual(fs.readdirSync(dir), ['b.zip']);
});

test('files the browser saves itself are scanned too, and so is a torrent whose name has a slash', async () => {
  const { m, dir, scanned } = manager();
  const item = Object.assign(new EventEmitter(), { getSavePath: () => path.join(dir, 'setup.exe'), getURL: () => 'blob:https://example.com/1', getMimeType: () => '', getTotalBytes: () => 3, getReceivedBytes: () => 3, isPaused: () => false });
  m.addNative(item, {}); fs.writeFileSync(path.join(dir, 'setup.exe'), 'MZ0');
  const done = new Promise((r) => m.once('completed', r)); item.emit('done', {}, 'completed');
  assert.strictEqual((await done).scan, 'clean');
  fs.mkdirSync(path.join(dir, 'setup')); const real = path.join(dir, 'setup', '1.exe'); fs.writeFileSync(real, 'MZ1');
  await m.postProcess({ id: 't', kind: 'torrent', state: 'done', name: 'setup_1.exe', savePath: path.join(dir, 'setup_1.exe'), btPaths: [real], category: 'other', sources: [] });
  assert.deepStrictEqual(scanned, [path.join(dir, 'setup.exe'), real]);
  if (process.platform === 'win32') for (const f of scanned) assert.match(post.readMarkOfTheWeb(f), /ZoneId=3/, 'Windows asks before it runs them');
});

test('"Download again" on a converted file does not wait forever', () => {
  const { m } = manager(); m.records.set('c', { id: 'c', kind: 'convert', state: 'done', savePath: '/x/a.mp3', name: 'a.mp3', sources: [] });
  assert.strictEqual(m.redownload('c'), null); assert.strictEqual(m.records.size, 1);
});

// aria2, as far as the torrent engine asks it.
function aria(state) {
  const calls = [];
  return { calls, start: async () => {}, call: async (method, ...a) => { calls.push([method, ...a]); if (method === 'tellStatus') return state(a[0], calls); if (method === 'getFiles') return [{ index: '1', path: '/dl/v.mkv', length: '9', completedLength: '0', selected: 'true' }]; return 'g1'; } };
}

test('a magnet paused while its details load still asks for the files afterwards', async () => {
  let ready = false;
  const a = aria((gid) => (gid === 'g1' ? { status: ready ? 'complete' : 'active', totalLength: '16000', completedLength: ready ? '16000' : '0', ...(ready && { followedBy: ['g2'] }) } : { status: 'paused', totalLength: '5000000000', completedLength: '0', dir: '/dl' }));
  const opts = { id: 'x', aria2: a, magnet: 'magnet:?xt=urn:btih:1', dir: '/dl', pollMs: 20 }; const seen = []; let asked = 0;
  const first = new TorrentDownload({ ...opts, askFiles: async () => '1' }); let gid = ''; first.on('gid', (g) => { gid = g; });
  await first.start(); await sleep(60); await first.pause();
  const second = new TorrentDownload({ ...opts, gid, askFiles: async () => { asked++; return '1'; } }); second.on('done', () => seen.push('done')); second.on('gid', (g) => { gid = g; });
  await second.start(); await sleep(50); ready = true; await until(() => asked); await sleep(80);
  await second.pause();
  assert.deepStrictEqual([asked, seen, gid], [1, [], 'g2']);
  // Paused while the files were being chosen: asked again, not started with everything.
  const third = new TorrentDownload({ ...opts, gid: 'g2', askFiles: async () => { asked++; return '1'; } });
  await third.start(); await until(() => asked === 2); await third.pause();
});

test('one missed answer from aria2 is not a failed torrent; many are, and aria2 is told', async () => {
  let miss = 1;
  const a = aria(() => { if (miss-- > 0) throw new Error('aria2 did not answer'); return { status: 'active', totalLength: '9', completedLength: '1' }; });
  const dl = new TorrentDownload({ id: 'x', aria2: a, torrent: 'x', dir: '/dl', pollMs: 15 }); const errors = []; dl.on('error', (e) => errors.push(e.message));
  await dl.start(); await sleep(150);
  assert.deepStrictEqual([errors, dl.state], [[], 'downloading']);
  miss = 1e9; await until(() => errors.length);
  assert.deepStrictEqual([errors.length, dl.state, a.calls.at(-1)[0]], [1, 'error', 'forcePause']);
});

test('an aria2 that is no program is an error each time, and nothing more', async () => {
  const file = path.join(root, 'not-aria2'); fs.writeFileSync(file, 'text');
  const a = new Aria2({ settings: { get: (k) => (k === 'torrentTrackerList' ? false : undefined) }, userDataDir: root }); a.exe = () => file;
  for (let i = 0; i < 2; i++) await assert.rejects(a.start(), /aria2 did not start/);
});

test('start arguments: files as addresses, web links on Linux, and nothing slipped in beside a novadm: link', () => {
  if (process.platform !== 'win32') assert.deepStrictEqual(parseLaunchArgs(['file:///home/me/a%20b.torrent']), [{ torrentFile: '/home/me/a b.torrent', start: false }]);
  assert.deepStrictEqual(parseLaunchArgs(['https://example.com/', 'file:///x/page.html'], 'linux'), [{ page: 'https://example.com/' }, { page: 'file:///x/page.html' }]);
  assert.strictEqual(parseLaunchArgs(['https://example.com/'], 'win32')[0].url, 'https://example.com/');
  assert.strictEqual(parseLaunchArgs(['--add', 'https://example.com/a', '--start'])[0].start, true);
  assert.deepStrictEqual(parseLaunchArgs(['novadm://add?url=https%3A%2F%2Fexample.com%2Fa', '--add', 'https://example.com/b', '--start']).map((i) => [i.url, i.start]), [['https://example.com/a', false]]);
});

test('"Refresh link" is not offered where it can not work', () => {
  const vm = require('vm'); const ctx = { esc: String, button() {}, dlAct() {} };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/ui/dl-actions.js'), 'utf8'), ctx);
  const labels = (d) => ctx.dlMenu({ id: '1', name: 'a', state: 'paused', ...d }, { queues: [] }).map((i) => i[1]);
  assert.ok(labels({ kind: 'http' }).some((l) => /^Refresh link/.test(l))); assert.ok(!labels({ kind: 'merge' }).some((l) => /^Refresh link/.test(l)));
  assert.ok(!labels({ kind: 'convert', state: 'done' }).includes('Download again'));
});

test('paused in its last moment, a download still knows the name it got, and never another program\'s file', async () => {
  const { m, dir } = manager(); const engine = new EventEmitter(); m.makeEngine = () => engine; engine.progress = () => ({}); engine.start = () => {};
  const rec = { id: 'p', kind: 'http', state: 'queued', name: 'a.pdf', savePath: path.join(dir, 'a.pdf'), sources: ['https://a.example/a.pdf'], category: 'documents' }; m.records.set('p', rec);
  await m.run(rec); m.engines.delete('p'); fs.writeFileSync(rec.savePath, 'of another program');
  engine.savePath = path.join(dir, 'a (1).pdf'); fs.writeFileSync(engine.savePath, 'ours'); engine.emit('renamed', engine.savePath); engine.emit('done');
  assert.strictEqual(rec.name, 'a (1).pdf');
  await m.cancel('p', true);
  assert.deepStrictEqual([fs.existsSync(path.join(dir, 'a.pdf')), fs.existsSync(engine.savePath)], [true, false]);
});

test('a magnet: link brings no start arguments either; --add with a magnet link still works', () => {
  assert.deepStrictEqual(parseLaunchArgs(['magnet:?xt=urn:btih:a', '--add', 'https://e.example/x.exe', '--start'], 'win32').map((x) => x.url), ['magnet:?xt=urn:btih:a']);
  assert.deepStrictEqual(parseLaunchArgs(['--add', 'magnet:?xt=urn:btih:a', '--start'], 'win32'), [{ url: 'magnet:?xt=urn:btih:a', name: '', start: true }]);
});
