'use strict';
// download/hls-dl.js: whole streams against a server played by the test, and its decisions one by one: which part is asked for
// when, what is done with a refused, wrong or missing part, what is written down, and what stands on the disk at the end.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { HlsDownload } = require('../src/main/download/hls-dl');
const { HttpError } = require('../src/main/net');
const diagnostics = require('../src/main/diagnostics');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-hls-run-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const KB = 1024; let n = 0; const H = 'https://v.example/';
const until = async (ok) => { for (let i = 0; i < 2000; i++) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 2)); } return false; };
const clock = (t, now = 1e9) => t.mock.timers.enable({ apis: ['Date'], now });

/** An fMP4 piece: a box of that type, filled with one letter. */
const box = (type, letter, size = 500) => { const b = Buffer.alloc(size, letter); b.writeUInt32BE(size); b.write(type, 4, 'latin1'); return b; };
const seg = (i) => box('moof', String.fromCharCode(97 + i), 500 + i);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
const list = (parts, { end = true, first = 0, head = '#EXT-X-MAP:URI="init"', dur = 4 } = {}) => `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:${first}\n${head}\n${parts.map((p) => (p.startsWith('#') ? p : `#EXTINF:${dur},\n${p}`)).join('\n')}\n${end ? '#EXT-X-ENDLIST\n' : ''}`;
const names = (k) => Array.from({ length: k }, (_, i) => `s${i}`);

function answer(status, body = Buffer.alloc(0), headers = {}, more = {}) {
  const res = new EventEmitter(); let paused = false; let sent = false; let ended = false; const conn = { status, headers, res, aborted: 0, abort() { this.aborted++; }, ...more };
  const go = () => setImmediate(() => { if (paused || conn.aborted || ended) return; if (!sent && body.length) { sent = true; res.emit('data', body); return go(); } ended = true; res.emit('end'); });
  res.pause = () => { paused = true; }; res.resume = () => { if (paused) { paused = false; go(); } }; go(); return conn;
}
/** files: { name: Buffer | text | (q, times) => answer | Buffer }. d.asked lists what was asked for; waits take no time. */
function make(files = {}, o = {}) {
  const times = {}; const d = new HlsDownload({ id: 7, savePath: path.join(dir, `v${n++}.mp4`), playlistUrl: H + 'list', retryDelayMs: 100, retries: 2, patienceMs: 0,
    fetchText: async (url) => { const f = files[url.replace(H, '')]; const v = typeof f === 'function' ? f() : f; if (v instanceof Error) throw v; if (v === undefined) throw new HttpError(404); return { text: v, finalUrl: url }; },
    openConn: async (url, q) => {
      const name = url.replace(H, ''); times[name] = (times[name] || 0) + 1; d.asked.push(name + (q.range ? ' ' + q.range : '')); let v = files[name]; if (typeof v === 'function') v = await v(q, times[name]); if (v instanceof Error) throw v; if (v === undefined) return answer(404);
      if (!Buffer.isBuffer(v)) return v; if (!q.range) return answer(200, v); const [a, b] = q.range.slice(6).split('-').map(Number); return answer(206, v.subarray(a, b + 1), { 'content-range': `bytes ${a}-${Math.min(b, v.length - 1)}/${v.length}` });
    }, ...o });
  d.asked = []; d.waits = []; d.told = []; const sleep = d.sleep; d.realSleep = sleep; d.sleep = (ms) => { d.waits.push(Math.round(ms)); return new Promise((r) => setImmediate(r)); };
  for (const e of ['done', 'error', 'renamed']) d.on(e, (x) => d.told.push(e === 'error' ? 'error ' + x.message : e)); d.on('progress', (p) => { d.last = p; });
  return d;
}
const stream = (k, more) => ({ list: list(names(k)), init: box('ftyp', 'I', 40), ...Object.fromEntries(names(k).map((s, i) => [s, seg(i)])), ...more });
const wholeOf = (k) => Buffer.concat([box('ftyp', 'I', 40), ...names(k).map((_, i) => seg(i))]);
const left = (d) => fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(d.savePath, '.mp4') + '.')).sort();
const whole = (d, want) => { assert.deepStrictEqual([d.error, d.state, d.told], [null, 'done', ['done']]); assert.ok(fs.readFileSync(d.savePath).equals(want), 'the same byte for byte'); assert.deepStrictEqual([left(d), d._out], [[path.basename(d.savePath)], null]); };
const notes = (t) => { const said = []; t.mock.method(diagnostics, 'add', (level, a) => said.push(`${level}: ${a[0]}`)); return said; };
const seen = (d) => d.asked.map((x) => x.split(' ')[0]);

test('settings: defaults and limits', () => {
  const d = new HlsDownload({ savePath: '/x/a.mp4', playlistUrl: 'u' });
  assert.deepStrictEqual([d.partPath, d.metaPath, d.playlistCopyPath], ['/x/a.mp4.part', '/x/a.mp4.part.meta', '/x/a.mp4.part.m3u8']);
  assert.deepStrictEqual([d.mirrors, d.copyUrls, d.pageUrl, d.height, d.headers, d.taskLimiter, d.transport, d.concurrency, d.minWindow, d.target, d.steady, d.checkpointMs, d.checkpointBytes, d.retries, d.retryDelayMs, d.timeoutMs, d.patienceMs, d.liveGoneMs, d.convertTs, d.sizeEstimate], [[], [], '', 0, {}, null, null, 6, 10, 3, false, 10000, 32 * KB * KB, 10, 3000, 30000, 900000, 60000, true, -1]);
  assert.deepStrictEqual([d.state, d.live, d.liveEnded, d.liveSeq, d.resumed, d.waitNote, d._stopping, d._writing, d._map, d.steady, d.flatSteps], ['queued', false, false, -1, false, '', false, false, '', false, 0]); assert.deepStrictEqual([d.progress().resumable, d.progress().percent, d.progress().size], [true, 0, -1]);
  const c = (concurrency) => { const x = make({}, { concurrency }); return [x.concurrency, x.target, x.steady]; }; assert.deepStrictEqual([c(99), c(-3), c(3), c(4)], [[32, 3, false], [1, 1, true], [3, 3, true], [4, 3, false]]);
  const m = make({}, { convertTs: false, retries: 0, retryDelayMs: 0, timeoutMs: 5, patienceMs: 0, liveGoneMs: 0, window: 4, height: 720, checkpointMs: 1, checkpointBytes: 2, sizeEstimate: 9 }); assert.deepStrictEqual([m.convertTs, m.retries, m.retryDelayMs, m.timeoutMs, m.patienceMs, m.liveGoneMs, m.minWindow, m.height, m.checkpointMs, m.checkpointBytes, m.sizeEstimate], [false, 0, 0, 5, 0, 0, 4, 720, 1, 2, 9]);
});

test('the same part on each known mirror; an address that is none is left out', () => {
  const d = make({}, { mirrors: ['https://m1.example/other/path', 'no address', 'http://m2.example:8080/'] }); assert.deepStrictEqual(d.srcFor(H + 'a/s1?t=1'), [H + 'a/s1?t=1', 'https://m1.example/a/s1?t=1', 'https://m2.example:8080/a/s1?t=1']);
  assert.deepStrictEqual([d.srcFor('nothing'), make().srcFor(H)], [['nothing'], [H]]);
});

test('a whole stream: the header once, every part once and in order, nothing left beside the file', async (t) => {
  const said = notes(t); const d = make(stream(12)); await d.start(); whole(d, wholeOf(12)); assert.deepStrictEqual(seen(d).sort(), ['init', ...names(12)].sort());
  assert.deepStrictEqual(d.last, { id: 7, state: 'done', size: d.writtenBytes, sizeIsEstimate: false, received: wholeOf(12).length, percent: 100, resumable: true, live: false, recording: false, recordedSeconds: 48, liveGaps: 0, segments: 12, doneSegments: 12, connections: 0, speed: 0, error: null, waitNote: '' });
  assert.deepStrictEqual(said, ['note: video download 7: stream fmp4 (init map), 12 segments']); assert.equal(d._tune, null);
  assert.equal(d.last.segments, 12); let asked = 0; const twice = make({ ...stream(1), list: () => { asked++; return list(['s0']); } }); const run = twice.start(); await twice.start(); await run; assert.equal(asked, 1, 'starting twice is one download');
});

test('a second header after a break is written before its parts, a repeated one is not', async () => {
  const d = make({ ...stream(4), list: list(['s0', 's1', '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="two"', 's2', 's3']), two: box('ftyp', 'J', 60) }); await d.start(); assert.equal(seen(d).filter((x) => x === 'two').length, 1); whole(d, Buffer.concat([box('ftyp', 'I', 40), seg(0), seg(1), box('ftyp', 'J', 60), seg(2), seg(3)]));
});

test('which list is read: the best quality of a master; sound of its own needs a join; what can\'t be downloaded is said', async () => {
  const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360\nlow\n#EXT-X-STREAM-INF:BANDWIDTH=9000,RESOLUTION=1920x1080\nhigh\n'; const load = async (files) => { const d = make(files); try { await d.loadPlaylist(); return d; } catch (e) { return e; } };
  const d = await load({ list: MASTER, high: list(names(2)) }); assert.deepStrictEqual([d.totalSegments, d.mediaPlaylist.url, d._variant, d.mediaPlaylist.variant, d.live], [2, H + 'high', '9000|1080', '9000|1080', false]); assert.equal((await load({ list: MASTER.replace(/,RESOLUTION=\S+/g, ''), high: list(['a']) }))._variant, '9000|0');
  const sound = await load({ list: '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x",URI="snd"\n#EXT-X-STREAM-INF:BANDWIDTH=9,AUDIO="a",RESOLUTION=2x2,CODECS="avc1"\nhigh\n', high: list(['a']) }); assert.deepStrictEqual([sound.code, sound.message], ['NEEDS_MERGE', 'The sound is a separate stream']);
  assert.match((await load({ list: list(names(1), { head: '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"' }) })).message, /DRM-protected/); assert.match((await load({ list: list([]) })).message, /no segments/); assert.match((await load({ list: MASTER, high: MASTER })).message, /^Not a media playlist$/); assert.equal((await load({})).status, 404);
  assert.equal(d.asked.length, 0); const fin = make({ list: list(['s0']) }); fin._fetchText = async () => ({ text: list(['s0']), finalUrl: 'https://moved.example/x/list' }); await fin.loadPlaylist(); assert.equal(fin.segments[0].url, 'https://moved.example/x/s0', 'addresses count from where the list really is');
});

test('the list is asked for again after a hiccup, five times at most; a real "no" is final', async () => {
  const go = async (o, ...errors) => { let asked = 0; const d = make({ list: () => { asked++; return errors.shift() || list(['s0']); } }, o); try { return [(await d.firstText(H + 'list')).text.length > 9, asked, d.waits]; } catch (e) { return [e.message, asked, d.waits]; } }; const e = (m) => new Error(m);
  assert.deepStrictEqual(await go({ retries: 10 }, e('a'), e('b'), new HttpError(500)), [true, 4, [100, 160, 256]]); assert.deepStrictEqual((await go({ retries: 10 }, ...'abcdef'.split('').map(e))).slice(0, 2), ['e', 5]); assert.deepStrictEqual((await go({ retries: 1 }, e('a'), e('b'))).slice(0, 2), ['b', 2]); assert.equal((await go({}, new HttpError(403)))[1], 1);
  const d = make({ list: e('x') }); d._stopping = true; await assert.rejects(d.firstText(H + 'list'), /x/); assert.deepStrictEqual(d.waits, []);
});

test('a list link that expired: goes on from the copy kept beside the file', async () => {
  const d = make({ s0: seg(0), init: box('ftyp', 'I', 40) }, { retries: 0 }); fs.writeFileSync(d.playlistCopyPath, JSON.stringify({ text: list(['s0']), url: H + 'x', variant: '5|720' })); await d.loadPlaylist(); assert.deepStrictEqual([d.totalSegments, d._variant, d.mediaPlaylist.url], [1, '5|720', H + 'x']);
  for (const bad of ['{', 'null', '{"text":"x"}', '{"url":"x"}']) { fs.writeFileSync(d.playlistCopyPath, bad); assert.equal(d.loadPlaylistCopy(), null); } d.mediaPlaylist = { text: 'T', url: 'U' }; d.live = true; d.savePlaylistCopy(); assert.equal(d.loadPlaylistCopy(), null, 'a live list is not kept'); d.live = false; d.savePlaylistCopy(); assert.deepStrictEqual(d.loadPlaylistCopy(), { text: 'T', url: 'U' });
});

test('saved progress is used only when it fits this stream and the bytes are there', () => {
  const base = { v: 1, nextWrite: 2, writtenBytes: 30, container: 'fmp4', mapWritten: true, totalSegments: 4, keys: { k: 'ab'.repeat(16), short: 'ab' }, variant: '9|1' };
  const go = (meta, { size = 50, live = false, variant = '9|1' } = {}) => { const d = make(); d.segments = names(4).map((s) => ({ url: s, duration: 4, map: { url: 'M' } })); d.totalSegments = 4; d.live = live; d._variant = variant; if (size !== null) fs.writeFileSync(d.partPath, Buffer.alloc(size, 1)); fs.writeFileSync(d.metaPath, typeof meta === 'string' ? meta : JSON.stringify({ ...base, ...meta })); const ok = d.tryResume(); const at = size === null ? null : fs.statSync(d.partPath).size; d.closeOut(); return [ok, d, at]; };
  const [ok, d, at] = go({}); assert.deepStrictEqual([ok, at, d._nextWrite, d._nextFetch, d.doneSegments, d.writtenBytes, d._container, d._map, d.resumed, d._checkpointWritten, [...d._keyCache.keys()], d._keyCache.get('k').length], [true, 30, 2, 2, 2, 30, 'fmp4', 'map:M', true, 30, ['k'], 16]);
  assert.equal(go({ mapWritten: false })[1]._map, ''); assert.equal(go({}, { size: 30 })[0], true); assert.deepStrictEqual([go({ variant: undefined })[0], go({}, { variant: undefined })[0]], [true, true], 'a quality not known: the bytes are kept');
  for (const [m, o] of [['{'], ['null'], [{ v: 2 }], [{ totalSegments: 5 }], [{ nextWrite: 0 }], [{ nextWrite: undefined }], [{ variant: '9|2' }], [{}, { live: true }], [{}, { size: 29 }], [{}, { size: null }]]) { const [r, x] = go(m, o); assert.deepStrictEqual([r, x._out, x.resumed], [false, null, false], JSON.stringify([m, o])); }
  const ts = go({ container: 'ts' })[1]; assert.ok(ts._tx); assert.equal(ts._tx.at, 8, 'the clock goes on after the parts that are there');
});

test('what is written down: keys but no headers, the place reached, nothing for a live stream or before the first part', async () => {
  const d = make(); const read = () => { try { return JSON.parse(fs.readFileSync(d.metaPath, 'utf8')); } catch { return null; } }; d.saveMeta(); assert.equal(read(), null); d._container = 'fmp4'; d.live = true; d.saveMeta(); assert.equal(read(), null); d.live = false;
  d._keyCache.set('k', Buffer.alloc(16, 1)).set('map:m', Buffer.alloc(16)).set('odd', Buffer.alloc(5)); d._nextWrite = 3; d.writtenBytes = 9; d.totalSegments = 5; d._map = 'map:m'; d.saveMeta(); assert.deepStrictEqual(read(), { v: 1, nextWrite: 3, writtenBytes: 9, container: 'fmp4', mapWritten: true, totalSegments: 5, keys: { k: '01'.repeat(16) } }); assert.equal(fs.existsSync(d.metaPath + '.tmp'), false);
  fs.rmSync(d.metaPath); await d.checkpoint(); assert.equal(read(), null, 'no open file'); d._out = fs.openSync(d.partPath, 'w'); d.live = true; await d.checkpoint(); assert.equal(read(), null); d.live = false; await d.checkpoint(); assert.deepStrictEqual([read().nextWrite, d._checkpointWritten, d._lastCheckpoint > 0], [3, 9, true]); d.closeOut(); assert.equal(d._out, null);
});

test('progress is written after so many seconds or bytes', async () => {
  const count = async (o) => { const d = make(stream(6), o); let k = 0; const real = d.checkpoint; d.checkpoint = () => { k++; return real.call(d); }; await d.start(); whole(d, wholeOf(6)); return k; };
  assert.deepStrictEqual([await count({}), await count({ checkpointBytes: 1 }), await count({ checkpointBytes: 1000, concurrency: 1 })], [0, 6, 3]); const d = make(); d.segments = names(1).map((url) => ({ url })); d.totalSegments = 9; d.checkpointMs = 50; let k = 0; d.checkpoint = async () => { k++; }; d._ready.set(0, null); d._lastCheckpoint = Date.now() - 50; await d.drainWriter(); assert.equal(k, 1);
});

test('pause keeps the parts written, and going on asks only for the others', async () => {
  let give; const hold = new Promise((r) => { give = r; }); const files = stream(6, { s3: async (q, k) => { if (k === 1) await hold; return seg(3); } }); const d = make(files, { concurrency: 1 }); const run = d.start(); await until(() => d.doneSegments === 3); await d.pause(); give(); await run;
  assert.deepStrictEqual([d.state, d.last.state, d.last.connections, d._out, d.told, left(d).length], ['paused', 'paused', 0, null, [], 3]); await d.pause(); const e = make(files, { savePath: d.savePath }); await e.start(); whole(e, wholeOf(6)); assert.deepStrictEqual([e.resumed, seen(e)], [true, ['s3', 's4', 's5']]);
  let free; const c = make(stream(3, { s1: () => new Promise((r) => { free = r; }) }), { concurrency: 1 }); const run2 = c.start(); await until(() => c.doneSegments === 1); await c.cancel(); free(seg(1)); await run2; assert.deepStrictEqual([left(c), c.state, c.told, c.doneSegments, c.writtenBytes, c._container], [[], 'queued', [], 0, 0, null]); const idle = make(); await idle.pause(); assert.equal(idle.state, 'queued');
});

test('more at once while the speed still rises; two steps without gain end it', (t) => {
  clock(t); const d = make({}, { concurrency: 20 }); let filled = 0; d.fillWorkers = () => { filled++; }; let speed = 100; d.recentSpeed = () => speed; d._workers = 99; d.stepStartedAt = Date.now(); const step = (ms, s) => { speed = s; t.mock.timers.tick(ms); d.tune(); return d.target; };
  assert.deepStrictEqual([step(1999, 100), step(1, 100), step(2000, 110), step(2000, 122), step(1999, 999), d.steady], [3, 6, 6, 12, 12, false]); assert.equal(step(1, 999), 20); assert.equal(step(2000, 9999), 20); assert.equal(d.steady, true); assert.equal(filled, 7);
  const flat = make({}, { concurrency: 20 }); flat.fillWorkers = () => {}; flat.recentSpeed = () => 100; flat._workers = 9; flat.stepStartedAt = Date.now(); const f = () => { t.mock.timers.tick(2000); flat.tune(); return [flat.target, flat.steady]; }; assert.deepStrictEqual([f(), f(), f()], [[6, false], [6, false], [6, true]]);
  const w = make({}, { concurrency: 20 }); w.fillWorkers = () => {}; w._workers = 2; w.stepStartedAt = 0; w.tune(); assert.equal(w.target, 3, 'not all in use yet'); w._workers = 3; w.holdUntil = Date.now() + 1; w.tune(); assert.equal(w.target, 3); w._stopping = true; w.holdUntil = 0; w.tune(); assert.equal(w.target, 3); w._stopping = false; w.tune(); assert.equal(w.target, 6);
  w.target = 5; w._workers = 4; w.throttled(7000); assert.deepStrictEqual([w.target, w.steady, w.holdUntil - Date.now()], [3, true, 7000]); w.target = 1; w.throttled(); assert.deepStrictEqual([w.target, w.holdUntil - Date.now()], [1, 5000]); w.target = 2; w._workers = 9; w.throttled(); assert.equal(w.target, 1);
  assert.deepStrictEqual([d.window, make().window, make({}, { window: 2 }).window], [40, 10, 6]);
});

test('through the browser at most six at once on HTTP/1; NovaDM\'s own connections have no such limit', () => {
  const max = (http, transport, more) => { const d = make({}, { concurrency: 16, openConn: null, transport }); d.segments = [{ url: 'a' }, { url: 'b' }]; d.httpMajor = http; Object.assign(d, more); return [d.maxTarget(), d.canGoDirect()]; }; const T = (mode, direct) => ({ mode: () => mode, useDirect: direct });
  assert.deepStrictEqual([max(1, null), max(2, null), max(0, null)], [[6, false], [16, false], [16, false]]); assert.deepStrictEqual([max(1, T('auto', () => true)), max(1, T('auto', () => false)), max(1, T('browser', () => true)), max(1, T('auto', () => true), { _browserOnly: true }), max(1, T('auto', () => true), { segments: [] })], [[16, true], [6, false], [6, false], [6, false], [6, false]]);
  const by = T('auto', (u) => u === 'b'); assert.deepStrictEqual([max(1, by), max(1, by, { _nextFetch: 1 }), max(1, by, { _nextFetch: 9 })], [[6, false], [16, true], [16, true]]); assert.equal(make().canGoDirect(), true); const d = make({}, { concurrency: 16 }); d.fillWorkers = () => {}; d._openConn = null; d.httpMajor = 1; d.target = 12; d.tune(); assert.equal(d.target, 6);
});

test('a part is asked for again, on each mirror in turn; "busy" asks for less and waits as told', async () => {
  const go = async (files, o) => { const d = make(files, o); d.segments = [{ url: H + 's0' }]; d.totalSegments = 1; d._workers = 3; try { return [(await d.fetchSegment(0)).length, d]; } catch (e) { return [e.message, d, e]; } }; const bad = (status, h) => () => answer(status, undefined, h);
  const [ok, d] = await go({ s0: (q, k) => (k < 3 ? answer(500) : seg(0)) }); assert.deepStrictEqual([ok, d.waits, d.waitNote], [500, [100, 160], '']); const [m, x] = await go({ s0: bad(404), 'https://m.example/s0': seg(1) }, { mirrors: ['https://m.example/'] }); assert.deepStrictEqual([m, x.asked], [501, ['s0', 'https://m.example/s0']]);
  const [no, y] = await go({ s0: bad(404) }); assert.deepStrictEqual([no, y.asked.length], ['HTTP 404', 1]); const [busy, z] = await go({ s0: (q, k) => (k === 1 ? answer(503, undefined, { 'retry-after': '9' }) : k === 2 ? answer(429) : seg(0)) }); assert.deepStrictEqual([busy, z.waits, z.target, z.steady], [500, [9000, 160], 1, true]);
  const said = []; const [gone, w, e] = await go({ s0: bad(500) }, { retries: 1, patienceMs: 0 }); assert.deepStrictEqual([gone, w.asked.length, e.status], ['HTTP 500', 2, 500]); const p = make({ s0: (q, k) => (k < 5 ? (k === 4 ? new Error('x'.repeat(60)) : answer(500)) : seg(0)) }, { retries: 1, patienceMs: 1e6 }); p.on('progress', () => said.push(p.waitNote)); p.segments = [{ url: H + 's0' }]; p.totalSegments = 1; await p.fetchSegment(0);
  assert.deepStrictEqual([...new Set(said)], ['Server problem (HTTP 500), trying again', `Server problem (${'x'.repeat(40)}), trying again`, '']); const st = make(); st.segments = [{ url: 'a' }]; st._stopping = true; await assert.rejects(st.fetchSegment(0), /stopped/);
  const long = make({ s0: bad(500) }, { retries: 0, patienceMs: 1 }); long.segments = [{ url: H + 's0' }]; long.sleep = () => new Promise((r) => setTimeout(r, 5)); await assert.rejects(long.fetchSegment(0), /^HttpError: HTTP 500 \(the server kept failing for 1 min\)$|HTTP 500 \(the server kept failing for 1 min\)/);
});

test('two parts wait: the note goes when the last one has come', () => {
  const d = make(); d._waiting.add(1).add(2); d.waitNote = 'x'; let told = 0; d.on('progress', () => told++); d.doneWaiting(9); d.doneWaiting(1); assert.equal(d.waitNote, 'x'); d.doneWaiting(2); assert.deepStrictEqual([d.waitNote, told], ['', 1]); d.setWaitNote(''); assert.equal(told, 1); d.setWaitNote('y'); assert.equal(told, 2); d.state = 'downloading'; assert.equal(d.progress().waitNote, 'y'); d.state = 'paused'; assert.equal(d.progress().waitNote, '');
});

test('a part that failed for good ends the download with its reason, and what was written stays', async () => {
  const d = make(stream(5, { s3: () => answer(403) }), { concurrency: 1 }); await d.start(); await until(() => d._out === null); assert.deepStrictEqual([d.state, d.told, d.last.error, d._tune], ['error', ['error HTTP 403'], 'HTTP 403', null]); const kept = JSON.parse(fs.readFileSync(d.metaPath, 'utf8')).nextWrite; assert.ok(kept >= 1 && kept <= 3); assert.ok(fs.readFileSync(d.partPath).equals(wholeOf(kept)));
});

test('a disk that fails is an error', async (t) => {
  const real = fs.write; let k = 0; t.mock.method(fs, 'write', (...a) => (++k === 3 ? a.at(-1)(Object.assign(new Error('full'), { code: 'ENOSPC', syscall: 'write' })) : real(...a))); const d = make(stream(5)); await d.start(); assert.deepStrictEqual([d.state, d.told, d._writing], ['error', ['error full'], false]);
});

test('parts of one file: asked for by range; a server without ranges sends it once', async () => {
  const FILE = Buffer.concat([seg(0), seg(1), seg(2)]); const BY = list(['#EXT-X-BYTERANGE:500@0', 'one', '#EXT-X-BYTERANGE:501@500', 'one', '#EXT-X-BYTERANGE:502@1001', 'one']); const want = Buffer.concat([box('ftyp', 'I', 40), FILE]); const init = box('ftyp', 'I', 40);
  const d = make({ list: BY, one: FILE, init }, { concurrency: 1 }); await d.start(); whole(d, want); assert.deepStrictEqual(d.asked.filter((x) => /^one/.test(x)), ['one bytes=0-499', 'one bytes=500-1000', 'one bytes=1001-1502']); const w = make({ list: BY, one: () => answer(200, FILE), init }, { concurrency: 1 }); await w.start(); whole(w, want); assert.equal(seen(w).filter((x) => x === 'one').length, 1);
  const s = make({ one: () => answer(200, FILE.subarray(0, 600)) }); await assert.rejects(s.getBytes(H + 'one', { offset: 500, length: 501 }), /another piece than asked/); assert.equal((await s.getBytes(H + 'one', { offset: 100, length: 500 })).length, 500); assert.equal((await s.getBytes(H + 'one', null)).length, 600);
});

test('refused on NovaDM\'s own connection: from then on through the browser; other refusals carry the wait asked for', async () => {
  const go = async (status, more, headers) => { const conns = []; const d = make({ a: (q, k) => { const c = k === 1 ? answer(status, undefined, headers, more) : answer(200, seg(0)); conns.push(c); return c; } }); try { return [(await d.getBytes(H + 'a')).length, !!d._browserOnly, conns.map((c) => c.aborted > 0), d]; } catch (e) { return [e.status, !!d._browserOnly, conns.map((c) => c.aborted > 0), e.retryAfter]; } };
  assert.deepStrictEqual((await go(404, { transport: 'direct' })).slice(0, 3), [500, true, [true, false]]); assert.deepStrictEqual(await go(404, { transport: 'browser' }), [404, false, [true], 0]); assert.deepStrictEqual(await go(429, { transport: 'direct' }, { 'retry-after': '3' }), [429, false, [true], 3000]); assert.equal((await go(500, { transport: 'direct' }))[0], 500); assert.equal((await go(400, { transport: 'direct' }))[0], 500);
  const major = async (more, res) => { const d = make({ a: () => { const c = answer(200, seg(0), {}, more); Object.assign(c.res, res); return c; } }); await d.getBytes(H + 'a'); return d.httpMajor; }; assert.deepStrictEqual([await major({}, { httpVersionMajor: 2 }), await major({}, { httpVersion: '2.0' }), await major({ httpVersion: '3' }), await major()], [2, 2, 3, 1]);
  const d = make({ a: seg(0) }); d.httpMajor = 2; let told = 0; d.on('progress', () => told++); await d.getBytes(H + 'a'); assert.deepStrictEqual([d.httpMajor, d.receivedBytes, told, d._speed.length], [2, 500, 1, 1]); await assert.rejects(make({ a: Buffer.alloc(70) }).getBytes(H + 'a', null, 60));
});

test('encrypted parts: the key is asked for once, and a key of another length is refused', async () => {
  const key = Buffer.alloc(16, 5); const enc = (b, i) => { const iv = Buffer.alloc(16); iv.writeUInt32BE(i, 12); const c = crypto.createCipheriv('aes-128-cbc', key, iv); return Buffer.concat([c.update(b), c.final()]); }; const files = { list: list(names(3), { head: '#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXT-X-MAP:URI="init"' }), init: box('ftyp', 'I', 40), key };
  names(3).forEach((s, i) => { files[s] = enc(seg(i), i); }); const d = make(files, { concurrency: 1 }); d._keyCache.set(`map:${H}init`, box('ftyp', 'I', 40)); await d.start(); whole(d, wholeOf(3)); assert.equal(seen(d).filter((x) => x === 'key').length, 1); const bad = make({ ...files, key: Buffer.alloc(15) }, { retries: 0 }); await bad.start(); assert.deepStrictEqual(bad.told, ['error Invalid AES-128 key length']);
});

test('sound alone gets its own ending; TS stays TS when it is not to be converted', async (t) => {
  const said = notes(t); const go = async (first, o, name) => { const d = make({ list: list(['s0'], { head: '' }), s0: first }, { savePath: path.join(dir, name), ...o }); await d.start(); return [path.basename(d.savePath), d._container, d.told]; }; const aac = Buffer.concat([Buffer.from([0xff, 0xf1]), Buffer.alloc(50, 1)]); const mp3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]), Buffer.alloc(50, 1)]); const ts = Buffer.alloc(376); ts[0] = ts[188] = 0x47;
  assert.deepStrictEqual(await go(aac, {}, 'snd.mp4'), ['snd.aac', 'raw', ['renamed', 'done']]); assert.deepStrictEqual(await go(mp3, {}, 'snd.ts'), ['snd.mp3', 'raw', ['renamed', 'done']]); assert.deepStrictEqual(await go(ts, { convertTs: false }, 'k.ts'), ['k.ts', 'raw', ['done']]); assert.deepStrictEqual(await go(box('styp', 'z'), {}, 'f.mp4'), ['f.mp4', 'fmp4', ['done']]); assert.equal(said[0], 'note: video download 7: stream aac, 1 segments');
  const d = make(); d._out = fs.openSync(d.partPath, 'w'); d.segments = [1]; d.live = true; d.initContainer(ts, { key: { method: 'AES-128' } }); d.closeOut(); assert.deepStrictEqual([d._container, !!d._tx, said.at(-1)], ['ts', true, 'note: video download 7: stream ts, 1 segments, live, encrypted AES-128']);
  fs.writeFileSync(d.partPath, 'no video'); d.writeLength(5); assert.equal(said.at(-1), 'note: video download 7: length not written (no MP4 header found)'); fs.rmSync(d.partPath); d.writeLength(5); assert.match(said.at(-1), /^warn: video download 7: length not written: ENOENT/);
});

const live = (k, more) => ({ ...stream(9), list: list(names(9).slice(0, k), { end: false }), ...more });
test('live: starts near the end, adds what is new, counts what was missed, and stopping finishes the file', async () => {
  const d = make(live(5)); await d.loadPlaylist(); assert.deepStrictEqual([d.live, d.segments.length, d.liveSeq, d.targetDuration, d.concurrency, d.target, d.steady, d.isRecording()], [true, 3, 4, 4, 3, 3, true, true]); let filled = 0; d.fillWorkers = () => { filled++; };
  const P = (...seqs) => ({ segments: seqs.map((seq) => ({ seq, url: 'x' })) }); d.addLiveSegments(P(3, 4)); assert.deepStrictEqual([d.totalSegments, filled], [3, 0]); d.addLiveSegments(P(4, 5, 6)); assert.deepStrictEqual([d.totalSegments, d.liveSeq, d.liveGaps, filled], [5, 6, 0, 1]); d.addLiveSegments(P(9, 10)); assert.deepStrictEqual([d.liveSeq, d.liveGaps], [10, 2]); d.addLiveSegments({ ...P(11), endList: true }); assert.deepStrictEqual([d.liveEnded, d.totalSegments, d.isRecording()], [true, 8, false]);
  const e = make(live(1)); await e.loadPlaylist(); e.liveSeq = -1; e.fillWorkers = () => {}; e.addLiveSegments(P(7)); assert.equal(e.liveGaps, 0, 'the first list is no gap'); const plain = make(); plain.stopRecording(); assert.equal(plain.liveEnded, false);
  const r = make(live(3)); const run = r.start(); await until(() => r.doneSegments === 3); assert.deepStrictEqual([r.progress().percent, r.progress().live, r.progress().recording, r.progress().resumable, r.progress().recordedSeconds], [0, true, true, false, 12]); r.addLiveSegments({ segments: [{ seq: 3, url: H + 's3', duration: 4, map: r.segments[0].map }] }); await until(() => r.doneSegments === 4); await r.pause(); await run; whole(r, wholeOf(4)); assert.equal(fs.existsSync(r.playlistCopyPath), false);
});

test('live: the list is read again; a broadcast that takes it away has ended', async (t) => {
  let k = 0; const files = live(3, { list: () => (++k === 1 ? list(names(3), { end: false }) : k === 2 ? new Error('a miss') : k === 3 ? list(names(5), { end: false }) : list(names(6))) }); const real = setTimeout; const d = make(files); const asked = []; t.mock.method(global, 'setTimeout', (fn, ms, ...a) => { if (ms >= 1000 && ms < 30000) asked.push(ms); return real(fn, ms === 2000 ? 5 : ms, ...a); });
  await d.start(); whole(d, wholeOf(6)); assert.deepStrictEqual([k, asked.filter((x) => x === 2000).length, d.liveGaps], [4, 3, 0]); k = 0; const gone = make(live(3, { list: () => (++k === 1 ? list(names(3), { end: false }) : new Error('gone')) }), { liveGoneMs: 12 }); await gone.start(); whole(gone, wholeOf(3)); assert.ok(k >= 3);
});

test('live: a part that is gone is a gap; a recording that got nothing is an error; what was recorded is kept', async (t) => {
  const said = notes(t); const d = make(live(3, { s1: () => answer(404) })); const run = d.start(); await until(() => d.doneSegments === 3); d.stopRecording(); await run; whole(d, Buffer.concat([box('ftyp', 'I', 40), seg(0), seg(2)])); assert.deepStrictEqual([d.liveGaps, d.recordedSeconds], [1, 8]);
  const none = make(live(3, { s0: () => answer(404), s1: () => answer(404), s2: () => answer(404) })); const r2 = none.start(); await until(() => none.doneSegments === 3); none.stopRecording(); await r2; assert.deepStrictEqual(none.told, ['error HTTP 404']);
  const broke = make(live(3, { s2: (q, k) => until(() => broke.doneSegments === 2).then(() => { void k; return new Error('cut'); }) }), { retries: 0 }); await broke.start(); whole2(broke); assert.equal(said.at(-1), 'note: video download 7: the recording ended early: Error');
  function whole2(x) { assert.deepStrictEqual([x.state, x.told, x.liveEnded], ['done', ['done'], true]); assert.ok(fs.readFileSync(x.savePath).equals(Buffer.concat([box('ftyp', 'I', 40), seg(0), seg(1)]))); }
  const keep = async (o, err = new Error('x')) => { const x = make(); Object.assign(x, { live: true, _out: 9, writtenBytes: 1, finish() { x.state = 'done'; }, ...o }); return x.keepRecording(err); }; assert.deepStrictEqual([await keep({}), await keep({ live: false }), await keep({ _cancelled: true }), await keep({ _out: null }), await keep({ writtenBytes: 0 }), await keep({}, Object.assign(new Error('x'), { syscall: 'write' })), await keep({ finish() {} })], [true, false, false, false, false, false, false]);
});

const IP = 'https://93.184.216.34/'; // a public address, so nothing is looked up; it is never opened: openConn answers
test('another copy: only the very same video, and only from the web', async () => {
  const go = async (copy, { url = IP + 'c', o = {}, live: isLive = false, files = {} } = {}) => { const d = make({ s0: seg(0), s1: seg(1), s2: seg(2), [IP + 's0']: seg(0), [IP + 's1']: seg(1), [IP + 's2']: seg(2), [url]: copy, ...files }, { copies: [url], ...o }); d.segments = names(3).map((s) => ({ url: H + s, duration: 4 })); d.live = isLive; const got = await d.fromCopy(2); return got ? got.length : null; }; const ok = list(names(3), { head: '' });
  assert.equal(await go(ok), 502); assert.equal(await go(ok, { live: true }), null); assert.equal(await go(ok, { o: { copies: [] } }), null); assert.equal(await go(ok, { url: 'http://127.0.0.1/c' }), null); assert.equal(await go(ok, { url: 'file:///c' }), null); assert.equal(await go(new Error('down')), null);
  assert.equal(await go(list(names(2), { head: '' })), null, 'fewer parts'); assert.equal(await go(list(names(3), { head: '', dur: 4.06 })), null, 'other lengths'); assert.equal(await go(list(names(3), { head: '', dur: 4.05 })), 502); assert.equal(await go(list(names(3), { head: '', end: false })), null, 'live'); assert.equal(await go(ok, { files: { [IP + 's0']: seg(5) } }), null, 'another start'); assert.equal(await go(ok, { files: { [IP + 's1']: seg(5) } }), null, 'another middle');
  const master = (...hs) => '#EXTM3U\n' + hs.map((h) => `#EXT-X-STREAM-INF:BANDWIDTH=${h},RESOLUTION=2x${h}\nq${h}\n`).join(''); const q = { [IP + 'q720']: ok, [IP + 'q360']: ok }; assert.equal(await go(master(360), { files: q }), 502, 'one quality only'); assert.equal(await go(master(360, 720), { files: q, o: { height: 720 } }), 502); assert.equal(await go(master(360, 720), { files: q, o: { height: 1080 } }), null);
});

test('the same video: one equal part near the start and one near the middle; what is missing here is passed over', async () => {
  const d = make({ a: seg(0), b: seg(1), c: seg(0), d: seg(2), big1: box('moof', 'x', 9000), big2: Buffer.concat([box('moof', 'x', 9000), Buffer.from('more')]), short: box('moof', 'x', 9000).subarray(0, 4000) }); const S = (...l) => l.map((x) => ({ url: H + x })); const eq = async (mine, theirs, from = 0, to = mine.length) => { d.segments = S(...mine); return d.equalPartFrom(S(...theirs), from, to); };
  assert.deepStrictEqual([await eq(['a'], ['c']), await eq(['a'], ['b']), await eq(['none', 'b'], ['a', 'b']), await eq(['none'], ['a']), await eq(['a'], ['none']), await eq(['big1'], ['big1']), await eq(['big1'], ['short'])], [true, false, true, false, false, true, false]); d.segments = S('a'); assert.equal(await d.equalPartFrom([{ url: H + 'c', range: { offset: 0, length: 499 } }], 0, 1), false, 'a part by range is compared whole'); assert.equal(await d.equalPartFrom([{ url: H + 'c', range: { offset: 0, length: 500 } }], 0, 1), true);
  const at = []; d.equalPartFrom = async (s, from, to) => { at.push([from, to]); return true; }; assert.equal(await d.sameVideo(Array(40)), true); await d.sameVideo(Array(1)); await d.sameVideo(Array(4)); assert.deepStrictEqual(at, [[0, 10], [20, 30], [0, 1], [0, 4], [2, 4]]); const p = async (b) => make({ p: b }).plainPart({ url: 'p' }, async () => b); assert.deepStrictEqual([await p(Buffer.alloc(0)), await p(PNG), (await p(seg(0))).length], [null, null, 500]);
});

test('a part from a copy comes in pieces, each checked', async () => {
  const BIG = crypto.randomBytes(300 * KB); const files = { big: BIG }; const d = make(files); assert.ok((await d.copyPart({ url: H + 'big' })).equals(BIG)); assert.deepStrictEqual(d.asked, ['big bytes=0-131071', 'big bytes=131072-262143', 'big bytes=262144-393215']); assert.deepStrictEqual([d._copyBusy, d.receivedBytes], [0, BIG.length]); assert.equal((await d.copyPart({ url: H + 'big', range: { offset: 5, length: 9 } })).length, 9);
  const cr = (s) => ({ 'content-range': s }); const go = async (reply, at = 0) => { const x = make({ p: reply }); try { return [(await x.copyPiece(H + 'p', at)).total, x.asked.length]; } catch (e) { return [e.message, x.asked.length, x.waits]; } }; const wrong = 'The server sent another piece than asked'; const body = Buffer.alloc(10);
  assert.deepStrictEqual(await go(() => answer(200, body)), [10, 1]); assert.deepStrictEqual(await go(() => answer(206, body, cr('bytes 0-9/50'))), [50, 1]); assert.deepStrictEqual(await go(() => answer(206, body)), [wrong, 4, [100, 160, 256]]); for (const [c, at] of [[() => answer(206, body, cr('bytes 1-9/50')), 0], [() => answer(206, body, cr(`bytes 0-9/${256 * KB * KB + 1}`)), 0], [() => answer(200, body), 5]]) assert.equal((await go(c, at))[0], wrong); assert.deepStrictEqual((await go(() => answer(404))).slice(0, 2), ['HTTP 404', 1]); assert.deepStrictEqual(await go((q, k) => (k < 3 ? answer(500) : answer(200, body))), [10, 3]);
  const odd = make({ big: (q) => (q.range.startsWith('bytes=0-') ? answer(206, BIG.subarray(0, 131072), cr(`bytes 0-131071/${BIG.length}`)) : answer(206, BIG.subarray(131072, 131082), cr(`bytes ${q.range.slice(6)}/${BIG.length}`))) }); await assert.rejects(odd.copyPart({ url: H + 'big' }), /another piece than asked/); const st = make(); st._stopping = true; await assert.rejects(st.copyPiece('u', 0), /stopped/);
});

test('a placeholder picture or a missing part is taken from the copy, and said once', async (t) => {
  const said = notes(t); const d = make({ ...stream(4, { s1: PNG, s2: () => answer(404) }), [IP + 'c']: list(names(4), { head: '' }), ...Object.fromEntries(names(4).map((s, i) => [IP + s, seg(i)])) }, { copies: [IP + 'c'] }); await d.start(); whole(d, wholeOf(4)); assert.equal(said.filter((x) => /taken from another copy/.test(x)).length, 1);
  const alone = make(stream(3, { s1: PNG })); await alone.start(); whole(alone, Buffer.concat([box('ftyp', 'I', 40), seg(0), PNG, seg(2)])); const five = make({ ...stream(2, { s1: () => answer(500) }), [IP + 'c']: list(names(2), { head: '' }), [IP + 's0']: seg(0), [IP + 's1']: seg(1) }, { copies: [IP + 'c'], retries: 9 }); five.sameVideo = async () => true; await five.start(); whole(five, wholeOf(2)); assert.equal(seen(five).filter((x) => x === 's1').length, 3, 'three tries, then the copy');
  const mark = []; const hid = make(stream(2, { s0: Buffer.concat([PNG, Buffer.alloc(300), seg(0)]), s1: Buffer.concat([PNG, seg(1)]) })); await hid.start(); whole(hid, wholeOf(2)); mark.push(...said.filter((x) => /disguised as pictures/.test(x))); assert.equal(mark.length, 1);
});

test('waits are fixed steps, never over two minutes, and end when the download stops', async (t) => {
  const asked = []; const real = setTimeout; t.mock.method(global, 'setTimeout', (fn, ms) => { asked.push(ms); return real(fn, 0); }); const d = make(); for (const ms of [0, -5, NaN, 'x', 5, 6, 100, 119999, 120000, 1e9]) await d.realSleep(ms); assert.deepStrictEqual(asked.slice(0, 6), [5, 5, 5, 5, 5, 6]); assert.ok(asked[6] >= 100 && asked[6] <= 111); assert.deepStrictEqual(asked.slice(7), [120000, 120000, 120000]); assert.equal(d._sleepers.size, 0);
  t.mock.restoreAll(); const w = make(); const p = w.realSleep(60000); assert.equal(w._sleepers.size, 1); w.stop(); await p; assert.equal(w._sleepers.size, 0); assert.deepStrictEqual([0, 1, 20].map((a) => w.backoffMs(a)), [100, 160, 30000]);
});

test('speed counts the last three seconds; the size is guessed from the parts done after four', (t) => {
  clock(t); const d = make(); d.sample(100); t.mock.timers.tick(1000); d.sample(300); assert.deepStrictEqual([d.recentSpeed(500), d.recentSpeed(1000), d.speed()], [600, 400, 400]); t.mock.timers.tick(2000); d.sample(0); assert.equal(d._speed.length, 3); t.mock.timers.tick(1); d.sample(0); assert.equal(d._speed.length, 3);
  d.totalSegments = 10; d.doneSegments = 4; d.writtenBytes = 400; assert.deepStrictEqual([d.progress().size, d.progress().percent, d.progress().sizeIsEstimate], [-1, 40, true]); d.doneSegments = 5; assert.equal(d.progress().size, 800); d.writtenBytes = 0; assert.equal(d.progress().size, -1); d.state = 'downloading'; d._workers = 2; assert.deepStrictEqual([d.progress().connections, d.progress().speed], [2, 150]); d.error = 'text'; assert.equal(d.progress().error, 'text');
  let told = 0; const e = make(); e.on('progress', () => told++); const say = (ms, f) => { t.mock.timers.tick(ms); told = 0; e.emitUpdate(f); return told; }; assert.deepStrictEqual([say(0), say(299), say(0, true), say(299), say(1)], [1, 0, 1, 0, 1]);
});
