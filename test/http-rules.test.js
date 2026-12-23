'use strict';
// download/http.js: the engine's decisions one by one, without a network: how many connections, whose work is split, what
// counts as the same file, and what a saved progress file must look like to go on from it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { HttpDownload } = require('../src/main/download/http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-http-rules-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const make = (o = {}) => new HttpDownload({ savePath: path.join(dir, `f${n++}.bin`), url: 'https://a.example/f', openConn: () => { throw new Error('no network here'); }, ...o });
const clock = (t, now = 1e9) => t.mock.timers.enable({ apis: ['Date'], now });
const MB = 1024 * 1024;
const answer = (status, headers = {}, body) => {
  const res = Object.assign(new EventEmitter(), { pause() {}, resume() {} });
  const conn = { status, headers, res, aborted: 0, abort() { this.aborted++; } };
  if (body) setImmediate(() => { res.emit('data', body); setImmediate(() => res.emit('end')); });
  return conn;
};

test('settings: defaults, and limits on what a caller can ask for', () => {
  const d = make(); assert.deepStrictEqual([d.maxConnections, d.retries, d.retryDelayMs, d.timeoutMs, d.minPart, d.checkpointMs, d.checkpointBytes, d.raiseFirstMs, d.raiseMs, d.size, d.state, d.sources], [8, 10, 3000, 30000, 512 * 1024, 30000, 64 * MB, 30000, 30000, -1, 'queued', ['https://a.example/f']]);
  assert.deepStrictEqual([make({ connections: 99 }).maxConnections, make({ connections: -5 }).maxConnections, make({ connections: 3 }).maxConnections, make({ retries: 0 }).retries, make({ retryDelayMs: 0 }).retryDelayMs, make({ size: 0 }).size], [32, 1, 3, 0, 0, 0]);
  const list = ['x', 'y', 'z']; const m = make({ sources: list }); assert.deepStrictEqual([m.sources, m.mirrors, m.home, list.length], [['x'], ['y', 'z'], 'x', 3]);
  assert.deepStrictEqual([0, 1, 2, 20].map((a) => Math.round(d.backoffMs(a))), [3000, 4800, 7680, 30000]);
});

test('how many connections: one without ranges, six through the browser on HTTP/1, else as many as set', () => {
  const cap = (o, more = {}) => { const d = make({ connections: 12, ...o }); Object.assign(d, { resumable: true, size: 10 * MB }, more); return d.capLimit(); };
  const via = (mode, direct) => ({ openConn: null, transport: { mode: () => mode, useDirect: () => direct } });
  assert.deepStrictEqual([cap(), cap({}, { resumable: false }), cap({}, { size: 0 }), cap({}, { size: -1 })], [12, 1, 1, 1]);
  assert.deepStrictEqual([cap({ openConn: null }), cap({ openConn: null }, { httpMajor: 2 }), cap(via('browser', false)), cap(via('auto', true)), cap(via('auto', true), { httpMajor: 2 }), cap(via('auto', false), { httpMajor: 3 }), cap(via('direct', true), { httpMajor: 2 }), cap({ ...via('browser', false), connections: 4 })], [6, 12, 6, 12, 12, 12, 12, 4]);
});

test('"server busy" lowers the number of connections, then it is raised again step by step', (t) => {
  clock(t); const d = make({ raiseMs: 1000 }); const later = (ms, limit = 8) => { t.mock.timers.tick(ms); d.raiseAgain(Date.now(), limit); return d.cap; };
  d.fillConnections = () => {}; d.activeConns = () => d.cap; d.cap = 8;
  d.lowerCap(5, false); assert.deepStrictEqual([d.cap, d.refusedAt, later(1e6)], [5, 0, 5], 'a fixed limit is not tried again');
  d.lowerCap(9, true); assert.equal(d.cap, 5, 'never up'); d.lowerCap(0, true); assert.equal(d.cap, 1); d.lowerCap(1, true);
  assert.deepStrictEqual([later(999), later(1)], [1, 2]); assert.equal(d.raiseMs, 1000);
  assert.deepStrictEqual([later(999), later(1), d.raiseMs], [2, 3, 500], 'the next one sooner'); assert.deepStrictEqual([later(499), later(1), d.raiseMs], [3, 4, 500], 'but not under half a second');
  d.lowerCap(3, true); assert.deepStrictEqual([d.cap, d.raiseMs], [3, 1000], 'refused again: back to the first wait or twice the last'); d.raiseMs = 4000; d.raisedAt = 1; d.lowerCap(3, true); assert.equal(d.raiseMs, 8000); d.raiseMs = 200000; d.raisedAt = 1; d.lowerCap(3, true); assert.equal(d.raiseMs, 300000);
  d.raiseMs = 1000; d.holdUntil = Date.now() + 5000; assert.equal(later(4999), 3, 'not while the server asked for a pause'); assert.equal(later(1), 4);
  d.activeConns = () => 3; assert.equal(later(1e5), 4, 'not while the present number isn\'t in use'); d.activeConns = () => 4; assert.equal(later(1e5, 4), 4); assert.equal(d.refusedAt, 0, 'at the limit: finished raising');
});

const conn = (speed) => ({ speed, closed: false });
test('a free part goes first; otherwise the part with the most time left is split in two', (t) => {
  clock(t); const d = make(); d.resumable = true; const seg = (start, end, got, c) => { const s = d.newSegment(start, end); s.got = got; s.conn = c; return s; };
  const slow = seg(0, 10 * MB, 2 * MB, conn(MB)); const fast = seg(10 * MB, 30 * MB, 0, conn(10 * MB)); const free = seg(30 * MB, 31 * MB, MB / 2, null);
  assert.equal(d.pickWork(), free); free.got = MB; const got = d.pickWork();
  assert.deepStrictEqual([got.start, got.end, slow.end, got.got, got.done, got.conn], [6 * MB, 10 * MB, 6 * MB, 0, 0, null]); assert.equal(slow.lastSteal, Date.now()); assert.equal(got.lastSteal, Date.now());
  got.conn = conn(MB); assert.equal(d.stealFrom(), null, 'both rest for 5 s, and the fast one has only 2 s left'); t.mock.timers.tick(4999); assert.equal(d.stealFrom(), null); t.mock.timers.tick(1); assert.equal(d.stealFrom().end, 6 * MB);
  const g = make(); g.resumable = true; g.newSegment(0, 20 * MB).conn = conn(10 * MB); assert.equal(g.stealFrom(), null); assert.equal(g.stealFrom(1.5).end, 20 * MB, 'a new connection helps earlier'); fast.end = Infinity; slow.end = 2 * MB + 1; got.end = got.start; assert.equal(d.stealFrom(0), null, 'nothing to take from an unknown end or a small rest');
  const s = make(); s.resumable = true; const one = s.newSegment(0, MB); one.conn = conn(1); one.got = 1; assert.equal(s.stealFrom(), null, 'under two smallest parts'); one.got = 0; assert.equal(s.stealFrom().start, MB / 2);
  const u = make(); u.resumable = true; u.newSegment(0, 2 * MB).conn = conn(0); assert.equal(u.stealFrom().start, MB, 'speed not known yet'); u.segments = []; assert.equal(u.pickWork(), null);
  const w = make(); w.newSegment(0, 90 * MB).conn = conn(1); assert.equal(w.pickWork(), null, 'no ranges: nothing to split');
});

test('a crawling connection next to fast ones is opened again', (t) => {
  clock(t); const run = (o = {}, speeds = [10 * MB, MB], d = make(o.opts)) => {
    d.resumable = o.resumable ?? true; let cut = [];
    speeds.forEach((speed, i) => { const seg = d.newSegment(0, o.left ?? 100 * MB); d.conns.add({ seg, speed, closed: false, pumpSince: Date.now() - (o.age ?? 2000), abort: () => cut.push(i) }); });
    d.bestConnSpeed = o.best; d.bestTotalSpeed = o.total ?? 20 * MB; d.shedSlow(Date.now()); return cut;
  };
  assert.deepStrictEqual(run(), [1]); assert.deepStrictEqual(run({}, [10 * MB, 2.5 * MB]), [], 'a quarter is fast enough'); assert.deepStrictEqual(run({ age: 1999 }), [], 'too early to judge'); assert.deepStrictEqual(run({ left: 2 * MB }), [], 'soon ready'); assert.deepStrictEqual(run({ left: 2 * MB + 1 }), [1]);
  assert.deepStrictEqual(run({ resumable: false }), []); assert.deepStrictEqual(run({ opts: { limiter: { rate: 5 } } }), [], 'slow on purpose'); assert.deepStrictEqual(run({ opts: { taskLimiter: { rate: 5 } } }), []); assert.deepStrictEqual(run({ opts: { limiter: { rate: 0 } } }), [1]);
  assert.deepStrictEqual(run({ total: 6 * MB }), [], 'its fair share of a shared line'); assert.deepStrictEqual(run({ best: 10 * MB }, [MB]), [0]); assert.deepStrictEqual(run({}, [0]), []);
});

test('speed is measured over the last three seconds', (t) => {
  clock(t); const d = make(); const c = { samples: [], speed: 0 }; const feed = (ms, b) => { t.mock.timers.tick(ms); d.sample(c, b); };
  feed(0, 100); feed(49, 100); assert.deepStrictEqual(c.samples.map((x) => x[1]), [200]); assert.equal(c.speed, 0); feed(1, 100); assert.equal(c.samples.length, 2); feed(350, 100); assert.equal(c.speed, 0, 'too short to say'); feed(100, 0); assert.equal(c.speed, 800);
  assert.equal(d.recentSpeed(450), 200 / 0.45); assert.equal(d.recentSpeed(100), 1000); feed(2500, 0); assert.equal(c.samples.length, 5); feed(1, 0); assert.equal(c.samples[0][1], 100, 'the oldest is dropped'); assert.equal(c.total, 400); assert.equal(d.bestConnSpeed, undefined);
  const quick = { samples: [], pumpSince: Date.now() }; t.mock.timers.tick(99); d.sample(quick, 256 * 1024); assert.equal(d.bestConnSpeed, undefined); t.mock.timers.tick(1); d.sample(quick, 0); assert.equal(d.bestConnSpeed, 256 * 1024 * 10);
});

test('another file on the server: only when both its tag and its date differ', () => {
  const d = make(); const is = (v, etag, lm) => { d.validator = v; return d.isNewVersion({ etag, 'last-modified': lm }); }; const v = { etag: 'a', lastModified: '1' };
  assert.deepStrictEqual([is(v, 'b', '2'), is(v, 'b', '1'), is(v, 'a', '2'), is(v, '', '2'), is(v, 'b', undefined), is({ ...v, stamped: true }, 'b', '2'), is({ etag: '', lastModified: '1' }, 'b', '2'), is({ etag: 'a', lastModified: '' }, 'b', '2'), is(null, 'b', '2')], [true, false, false, false, false, false, false, false, false]);
});

test('a web page instead of the file is refused; a page that was asked for is not', () => {
  const refused = (name, type, disp) => { const d = make({ savePath: path.join(dir, name) }); const c = answer(200, { 'content-type': type, 'content-disposition': disp }); try { d.refusePage(c); return false; } catch (e) { assert.deepStrictEqual([e.code, c.aborted], ['LINK_EXPIRED', 1]); assert.match(e.message, /web page instead of the file/); return true; } };
  for (const type of ['text/html', ' Text/HTML; charset=utf-8', 'application/json', 'application/problem+json', 'application/xhtml+xml']) assert.equal(refused('a.zip', type), true, type);
  for (const x of [['a.zip', 'application/zip'], ['a.zip', 'x-text/html'], ['a.zip', undefined], ['a.zip', 'text/html', 'attachment'], ['a.zip', 'text/html', 'inline; filename=a'], ['a.html', 'text/html'], ['a.json', 'application/json'], ['a.php5', 'text/html'], ['a.geojson', 'application/json'], ['a', 'text/html']]) assert.equal(refused(...x), false, x.join(' '));
});

test('the first answer says how large the file is and whether it can be resumed', async () => {
  const first = async (status, headers, o = {}) => { const d = make({ openConn: async (u, q) => { d.asked = q; return d.answer = answer(status, headers); }, retries: 0, ...o }); try { const r = await d.freshStart(); assert.equal(r.seg.end, d.size > 0 ? d.size : Infinity); return [d.size, d.resumable, d]; } finally { d.closeFd(); } };
  const two = async (...x) => (await first(...x)).slice(0, 2);
  assert.deepStrictEqual(await two(206, { 'content-range': 'bytes 0-99/100' }), [100, true]); assert.deepStrictEqual(await two(206, { 'content-range': 'bytes 0-99/*' }), [-1, false]); assert.deepStrictEqual(await two(200, { 'content-length': '70', 'accept-ranges': 'Bytes' }), [70, true]);
  assert.deepStrictEqual(await two(200, { 'content-length': '70' }), [70, false]); assert.deepStrictEqual(await two(200, { 'content-length': '70', 'accept-ranges': 'none' }), [70, false]); assert.deepStrictEqual(await two(200, { 'content-length': '0', 'accept-ranges': 'bytes' }), [-1, false]); assert.deepStrictEqual(await two(200, { 'content-range': 'bytes 0-99/100' }), [-1, false], 'only a 206 answer has a range');
  await assert.rejects(first(206, { 'content-range': 'bytes 5-99/100' }), /wrong part/); await assert.rejects(first(500, {}), (e) => e.status === 500);
  const at = 'Wed, 23 Dec 2026 01:00:00 GMT'; const v = async (date) => (await first(200, { etag: 'x', 'last-modified': at, date }))[2].validator; assert.deepStrictEqual(await v('Wed, 23 Dec 2026 01:00:04 GMT'), { etag: 'x', lastModified: at, stamped: true }); assert.equal((await v('Wed, 23 Dec 2026 01:00:05 GMT')).stamped, false);
  const d = (await first(206, { 'content-range': 'bytes 0-99/100' }))[2]; assert.equal(d.asked.range, 'bytes=0-'); assert.equal(fs.statSync(d.partPath).size, 100); assert.deepStrictEqual(JSON.parse(fs.readFileSync(d.metaPath, 'utf8')), { v: 2, sources: ['https://a.example/f'], size: 100, resumable: true, validator: { etag: '', lastModified: '', stamped: false }, segments: [{ start: 0, end: 100, done: 0 }] });
  const asked = []; const empty = make({ openConn: async (u, q) => { asked.push(q.range); return q.range ? answer(416) : answer(200, {}); } }); await empty.freshStart(); empty.closeFd(); assert.deepStrictEqual(asked, ['bytes=0-', undefined], 'an empty file has no first byte');
});

test('going on from saved progress: asks for the missing part only, and starts over when the file is not the same', async () => {
  const go = async (meta, reply, { part = 100 } = {}) => {
    const d = make({ retries: 0, openConn: async (u, q) => { d.asked = q; return d.answer = reply; } }); if (part !== null) fs.writeFileSync(d.partPath, Buffer.alloc(part, 7));
    const r = await d.tryResume({ size: 100, resumable: true, validator: { etag: '"e"', lastModified: 'L' }, segments: [{ start: 50, end: 100, done: 10 }, { start: 0, end: 50, done: 50 }], ...meta }); d.closeFd(); return [r && (r.seg ? r.seg.start + r.seg.done : 'whole'), d];
  };
  const ok = (from = 60, size = 100, more = {}) => answer(206, { 'content-range': `bytes ${from}-99/${size}`, ...more });
  const [from, d] = await go({}, ok()); assert.deepStrictEqual([from, d.asked.range, d.asked.headers['if-range'], d.segments.map((s) => s.start)], [60, 'bytes=60-99', '"e"', [0, 50]]);
  assert.equal((await go({ validator: { etag: 'W/"e"', lastModified: 'L' } }, ok()))[1].asked.headers['if-range'], 'L'); assert.equal('if-range' in (await go({ validator: null }, ok()))[1].asked.headers, false);
  for (const reply of [answer(200), ok(61), ok(60, 101), answer(206), ok(60, 100, { etag: 'x', 'last-modified': 'M' })]) { const [r, x] = await go({}, reply); assert.deepStrictEqual([r, reply.aborted, fs.existsSync(x.partPath)], [null, 1, false]); }
  assert.equal((await go({}, ok(60, '*')))[0], 60);
  for (const [meta, o] of [[{}, { part: null }], [{}, { part: 99 }], [{ legacy: true }, { part: 101 }], [{ segments: [] }], [{ resumable: false }], [{ segments: [{ start: 0, end: 50, done: 50 }, { start: 51, end: 100, done: 0 }] }]]) { const [r, x] = await go(meta, ok(), o); assert.deepStrictEqual([r, x.asked], [null, undefined]); }
  const [old, l] = await go({ legacy: true }, ok(), { part: 70 }); assert.equal(old, 60); assert.equal(fs.statSync(l.partPath).size, 100, 'a short file from 0.1.0 is made full size');
  const [all, w] = await go({ segments: [{ start: 0, end: 100, done: 100 }] }); assert.deepStrictEqual([all, w.asked], ['whole', undefined], 'all there: nothing to ask');
});

test('the progress file: read back as written, the oldest form too, and never trusted when damaged', () => {
  const d = make(); const read = (x) => { fs.writeFileSync(d.metaPath, typeof x === 'string' ? x : JSON.stringify(x)); return d.loadMeta(); };
  assert.equal(d.loadMeta(), null); for (const x of ['{', 'null', { v: 2 }, { v: 3, segments: [] }]) assert.equal(read(x), null); assert.deepStrictEqual(read({ v: 2, segments: [], size: 1 }), { v: 2, segments: [], size: 1 });
  assert.deepStrictEqual(read({ v: 1, sources: ['u'], size: 9, resumable: true, segments: [{ start: 5, end: 9, pos: 7 }, { start: 0, end: 5 }, { start: 3, end: 5, pos: 1 }] }), { v: 2, legacy: true, sources: ['u'], size: 9, resumable: true, validator: null, segments: [{ start: 5, end: 9, done: 2 }, { start: 0, end: 5, done: 0 }, { start: 3, end: 5, done: 0 }] });
  fs.rmSync(d.metaPath); d.newSegment(0, Infinity); assert.deepStrictEqual(d.partsDone(), [{ start: 0, end: -1, done: 0 }]); d.syncError = new Error('disk'); d.saveMeta(); assert.equal(fs.existsSync(d.metaPath), false, 'after a failed sync the last good progress stays'); d.syncError = null; d.saveMeta(); assert.deepStrictEqual(d.loadMeta().segments, d.partsDone());
});

test('a disk that is too full is said before the download, with both sizes', (t) => {
  const d = make(); let free = 0; t.mock.method(fs, 'statfsSync', () => ({ bavail: free / 4096, bsize: 4096 })); const say = (size, f) => { d.size = size; free = f; try { d.checkFreeSpace(); return null; } catch (e) { return e; } };
  assert.equal(say(MB, 17 * MB), null); const e = say(MB, 17 * MB - 4096); assert.equal(e.code, 'NO_SPACE'); assert.match(e.message, /^Not enough disk space: needs 1.*MB, 1[67].*MB free$/); assert.equal(say(MB, 0), null, 'a disk that doesn\'t say'); assert.equal(say(-1, 4096), null);
  t.mock.method(fs, 'statfsSync', () => { throw new Error('unsupported'); }); assert.doesNotThrow(() => d.checkFreeSpace());
});

test('the server\'s name is taken only when the name was a guess', () => {
  const name = (o, info) => { const d = make(o); const told = []; d.on('renamed', (p) => told.push(p)); d.applyServerName({ mime: '', disposition: '', ...info }); if (told.length) assert.deepStrictEqual([told, d.partPath, d.metaPath], [[d.savePath], d.savePath + '.part', d.savePath + '.part.meta']); return path.basename(d.savePath); };
  const guess = (f, more) => ({ savePath: path.join(dir, f), allowRename: true, ...more }); const disposition = 'attachment; filename="real.zip"';
  assert.equal(name(guess('g'), { disposition }), 'real.zip'); assert.equal(name({ ...guess('g'), allowRename: false }, { disposition }), 'g'); assert.equal(name(guess('g'), { mime: 'application/pdf' }), 'g.pdf'); assert.equal(name(guess('g.zip'), { mime: 'application/pdf' }), 'g.zip');
  assert.equal(name(guess('g', { reserved: () => new Set([path.join(dir, 'real.zip').toLowerCase()]) }), { disposition }), 'real (1).zip', 'the name of another download that runs');
});

test('tries again after an error, with the wait the server asks for; a dead link is final', async () => {
  const go = async (answers, o = {}) => { const waits = []; const d = make({ retries: 2, retryDelayMs: 100, openConn: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; }, ...o }); d.sleep = async (ms) => { waits.push(Math.round(ms)); }; try { return [(await d.requestWithRetry('u', {})).status, waits]; } catch (e) { return [e.message, waits, e]; } };
  assert.deepStrictEqual(await go([new Error('cut'), answer(503, { 'retry-after': '7' }), answer(200)]), [200, [100, 7000]]); assert.deepStrictEqual((await go([1, 2, 3].map((x) => new Error('cut ' + x)))).slice(0, 2), ['cut 3', [100, 160, 256]]);
  const gone = await go([answer(404)]); assert.deepStrictEqual([gone[1], gone[2].status, gone[2].code], [[], 404, undefined]);
  for (const s of [401, 403, 404, 410]) { const d = make({ openConn: async () => answer(s) }); d.newSegment(0, 9).got = 1; await assert.rejects(d.requestWithRetry('u', {}), (e) => e.code === 'LINK_EXPIRED' && e.status === s && e.message.includes(`HTTP ${s}`)); }
  const d = make(); d._stopping = true; await assert.rejects(d.requestWithRetry('u', {}), /stopped/);
});

test('a refused link is asked for again with its fresh address, once', async () => {
  const asked = []; const d = make({ relink: async (u) => (u.endsWith('/f') ? 'https://a.example/fresh' : ''), openConn: async (u) => { asked.push(u); return answer(u.endsWith('fresh') ? 206 : 403); } }); assert.equal((await d.request('https://a.example/f', {})).status, 206); assert.deepStrictEqual([asked, d.sources], [['https://a.example/f', 'https://a.example/fresh'], ['https://a.example/fresh']]);
  assert.equal((await d.request('https://a.example/other', {})).status, 403); assert.equal(asked.length, 3);
});

test('a mirror is used only when its middle and end are the same', async () => {
  const size = 200000; const file = Buffer.alloc(size, 1); const bad = Buffer.from(file); bad[size - 1] = 2; const mid = Buffer.from(file); mid[100000] = 2; const files = { m: file, same: file, end: bad, middle: mid }; const asked = [];
  const d = make({ sources: ['m', 'same', 'end', 'middle', 'whole', 'other', 'gone'], openConn: async (u, q) => { const [, a, b] = /bytes=(\d+)-(\d+)/.exec(q.range).map(Number); asked.push(a + '-' + b); if (u === 'gone') throw new Error('gone'); if (u === 'whole') return answer(200, {}, file); return answer(206, { 'content-range': `bytes ${a}-${b}/${u === 'other' ? size + 1 : size}` }, (files[u] || file).subarray(a, b + 1)); } });
  d.size = size; await d.checkMirrors(); assert.deepStrictEqual(d.sources, ['m', 'same']); assert.deepStrictEqual([...new Set(asked)], ['100000-165535', '134464-199999']);
  assert.deepStrictEqual([d.nextSource(), d.nextSource(), d.nextSource()], ['m', 'same', 'm'], 'in turn');
});
