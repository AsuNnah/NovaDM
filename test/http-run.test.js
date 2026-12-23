'use strict';
// download/http.js: whole downloads against a server played by the test, without a network and without real waits: what is asked
// for, what is done when an answer is cut, wrong, refused or silent, and what stands on the disk after each way to end.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { HttpDownload } = require('../src/main/download/http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-http-run-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const KB = 1024; const MB = 1024 * KB;
const FILE = Buffer.alloc(3 * MB); for (let i = 0; i < FILE.length; i += 4) FILE.writeUInt32LE((i * 2654435761) >>> 0, i);
let n = 0;
const until = async (ok) => { for (let i = 0; i < 2000; i++) { if (ok()) return true; await new Promise((r) => setTimeout(r, 2)); } return false; };

/** An answer that sends `body` in pieces and then ends, is cut (`end: 'error' | 'aborted'`) or says nothing more ('silent'). */
function answer(status, headers, body = Buffer.alloc(0), { end = 'end', step = 64 * KB } = {}) {
  const res = new EventEmitter(); let off = 0; let paused = false; let ended = false; const conn = { status, headers, res, aborted: 0, abort() { this.aborted++; } };
  const go = () => setImmediate(() => {
    if (paused || conn.aborted || ended) return;
    if (off < body.length) { const piece = body.subarray(off, off + step); off += step; res.emit('data', piece); return go(); }
    ended = true; if (end === 'error') res.emit('error', new Error('cut')); else if (end !== 'silent') res.emit(end);
  });
  res.pause = () => { paused = true; }; res.resume = () => { if (paused) { paused = false; go(); } }; go();
  return conn;
}
const part = (q, file = FILE, o = {}, more = {}) => {
  const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(q.range); const to = b === '' ? file.length - 1 : Number(b);
  return answer(206, { 'content-range': `bytes ${a}-${to}/${file.length}`, ...more }, file.subarray(Number(a), o.cut ? Number(a) + o.cut : to + 1), o);
};

/** A download whose requests are answered by `reply(q, i, url)`; waits are written down and take no time. */
function make(reply, o = {}) {
  const d = new HttpDownload({ savePath: path.join(dir, `f${n++}.bin`), url: 'https://a.example/f', connections: 1, retries: 2, retryDelayMs: 100, ...o, openConn: async (url, q) => {
    d.asked.push(q.range); const c = await reply(q, d.asked.length - 1, url); d.answers.push(c); return c;
  } });
  d.asked = []; d.answers = []; d.waits = []; d.told = []; d.sleep = async (ms) => { d.waits.push(Math.round(ms)); };
  for (const e of ['done', 'error', 'renamed']) d.on(e, (x) => d.told.push(e === 'error' ? 'error ' + x.message : e)); d.on('progress', (p) => { d.last = p; d.states = [...(d.states || []), p.state]; });
  return d;
}
const left = (d) => fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(d.savePath)));
const whole = (d, file = FILE) => { assert.deepStrictEqual([d.error, d.state, d.told.at(-1)], [null, 'done', 'done']); assert.ok(fs.readFileSync(d.savePath).equals(file), 'the file is the same byte for byte'); assert.deepStrictEqual(left(d), [path.basename(d.savePath)], 'nothing left next to it'); assert.deepStrictEqual([d.fd, d._tick], [null, null]); };
const ended = (d) => until(() => d.told.some((x) => /^(done|error)/.test(x)));

test('four connections: every byte is asked for, the file is exact, and the last word is "done"', async () => {
  const d = make((q) => part(q), { connections: 4 }); assert.equal(d.progress().percent, 0); await d.start(); whole(d);
  assert.equal(d.asked[0], 'bytes=0-'); assert.ok(d.asked.length >= 4, 'more than one connection'); assert.deepStrictEqual([d.states[0], d.states.at(-1)], ['connecting', 'done']);
  assert.deepStrictEqual(d.last, { id: undefined, state: 'done', size: 3 * MB, received: 3 * MB, percent: 100, speed: 0, resumable: true, connections: 0, directConnections: 0, error: null, errorCode: null });
  assert.ok(d.answers[0].aborted, 'the first answer is stopped where another connection took over');
});

test('a size the server doesn\'t say: read to the end; an empty file is a file', async () => {
  const d = make(() => answer(200, {}, FILE)); await d.start(); whole(d); assert.equal(d.size, FILE.length);
  const e = make((q) => (q.range ? answer(416, {}) : answer(200, {}))); await e.start(); whole(e, Buffer.alloc(0)); assert.deepStrictEqual([e.size, e.asked], [0, ['bytes=0-', undefined]]);
});

test('no ranges: after a cut the only way is from the beginning, and nothing is written twice', async () => {
  const d = make((q, i) => answer(200, { 'content-length': String(FILE.length) }, i ? FILE : FILE.subarray(0, MB + 7), { end: i ? 'end' : 'error' })); await d.start(); whole(d);
  assert.deepStrictEqual([d.resumable, d.asked, d.waits], [false, ['bytes=0-', undefined], [160]]);
});

test('cut after new data: on from the byte reached, at once; cut without data: waits longer each time, then gives up', async () => {
  for (const end of ['error', 'aborted', 'end']) {
    const d = make((q, i) => part(q, FILE, i < 5 ? { cut: 512 * KB, end } : {})); await d.start(); whole(d);
    assert.deepStrictEqual([d.asked, d.waits], [[0, 1, 2, 3, 4, 5].map((i) => (i ? `bytes=${i * 512 * KB}-${3 * MB - 1}` : 'bytes=0-')), []], end);
  }
  const d = make((q, i) => part(q, FILE, i ? { cut: 1, end: 'error' } : { cut: 256 * KB, end: 'error' })); d.start(); await ended(d);
  assert.deepStrictEqual([d.told, d.waits, d.state, d.last.error, d.last.errorCode], [['error cut'], [160, 256], 'error', 'cut', null]); assert.equal(d.asked.length, 4);
  assert.deepStrictEqual(d.loadMeta().segments, [{ start: 0, end: 3 * MB, done: 256 * KB + 3 }], 'what came is kept'); assert.ok(fs.readFileSync(d.partPath).subarray(0, 256 * KB + 3).equals(FILE.subarray(0, 256 * KB + 3)));
  const say = make((q) => part(q, FILE, { cut: 1, end: 'end' }), { retries: 0 }); say.start(); await ended(say); assert.deepStrictEqual(say.told, ['error Connection closed early']);
  const ab = make((q) => part(q, FILE, { cut: 1, end: 'aborted' }), { retries: 0 }); ab.start(); await ended(ab); assert.deepStrictEqual(ab.told, ['error Connection aborted']);
});

test('a server that says nothing more is left after the time limit, and asked again', async () => {
  const d = make((q, i) => part(q, FILE, i ? {} : { cut: 100, end: 'silent' }), { timeoutMs: 40 }); await d.start(); whole(d); assert.deepStrictEqual([d.answers[0].aborted > 0, d.asked[1]], [true, `bytes=100-${3 * MB - 1}`]);
  const e = make((q) => part(q, FILE, { cut: 100, end: 'silent' }), { timeoutMs: 20, retries: 0 }); e.start(); await ended(e); assert.deepStrictEqual(e.told, ['error Connection stalled']);
});

test('a server that forgets about ranges sends the whole file: what is there already is passed over', async () => {
  const d = make((q, i) => (i ? answer(200, {}, FILE) : part(q, FILE, { cut: MB, end: 'error' }))); await d.start(); whole(d); assert.deepStrictEqual([d.resumable, d.cap, d.asked.length], [false, 1, 2]);
  const four = make((q, i) => (i ? answer(200, {}, FILE) : part(q)), { connections: 4 }); await four.start(); whole(four); assert.equal(four.resumable, false); assert.ok(four.answers.slice(1).every((c) => c.aborted), 'the part before reads on; the other answers are stopped');
});

test('another part or another file than asked for is never written into this one', async () => {
  const wrong = make((q, i) => (i ? answer(206, { 'content-range': `bytes 5-9/${FILE.length}` }, Buffer.alloc(5)) : part(q, FILE, { cut: MB, end: 'error' }))); wrong.start(); await ended(wrong);
  assert.deepStrictEqual([wrong.told, wrong.error.code, wrong.last.errorCode], [['error Server sent the wrong part of the file'], 'WRONG_PART', 'WRONG_PART']); assert.ok(wrong.answers.slice(1).every((c) => c.aborted)); assert.equal(wrong.loadMeta().segments[0].done, MB);
  const old = { etag: 'a', 'last-modified': 'x' }; const next = make((q, i) => part(q, FILE, i ? {} : { cut: MB, end: 'error' }, i ? { etag: 'b', 'last-modified': 'y' } : old)); next.start(); await ended(next);
  assert.match(next.told[0], /^error The file changed on the server during the download/); assert.equal(next.error.code, 'WRONG_PART'); assert.ok(next.answers[1].aborted); assert.equal(next.loadMeta().segments[0].done, MB);
});

test('"busy" on an extra connection: fewer connections and a pause; 403 means a fixed limit; the file still comes whole', async () => {
  for (const [status, held, tried] of [[429, 7000, true], [503, 7000, true], [403, 0, false]]) {
    const d = make((q) => (d.activeConns() > 1 ? answer(status, { 'retry-after': '7' }) : part(q, FILE, { step: 16 * KB })), { connections: 3 }); const t0 = Date.now(); await d.start(); whole(d);
    assert.deepStrictEqual([d.cap < 3, d.refusedAt > 0], [true, tried], String(status)); if (held) assert.ok(d.holdUntil >= t0 + held && d.holdUntil <= Date.now() + held); else assert.equal(d.holdUntil, 0); assert.ok(d.answers.filter((c) => c.status === status).length >= 2 && d.answers.every((c) => c.status === 206 || c.aborted));
  }
  const one = make((q, i) => (i === 1 ? answer(503, {}) : part(q, FILE, i ? {} : { cut: MB, end: 'error' }))); const t0 = Date.now(); await one.start(); whole(one); assert.ok(one.holdUntil >= t0 + 5000 && one.holdUntil <= Date.now() + 5000); assert.deepStrictEqual(one.waits, [160]);
});

test('a dead link ends the download and says so; a dead mirror is only left out', async () => {
  const d = make((q, i) => (i ? answer(404, {}) : part(q, FILE, { cut: MB, end: 'error' }))); d.start(); await ended(d); assert.equal(d.error.code, 'LINK_EXPIRED'); assert.deepStrictEqual([d.asked.length, d.waits], [2, []]);
  const gone = make((q, i, url) => (url === 'm' ? answer(404, {}) : part(q, FILE, i ? {} : { cut: MB, end: 'error' }))); gone.sources = ['s', 'm']; gone._srcIdx = 1; await gone.start(); whole(gone); assert.deepStrictEqual(gone.sources, ['s']);
});

test('pause keeps what came and writes it down; going on asks for the rest only', async () => {
  const d = make((q, i) => part(q, FILE, i ? {} : { cut: MB + 5, end: 'silent' })); const run = d.start(); await until(() => d.received === MB + 5); await d.start(); assert.equal(d.asked.length, 1, 'starting twice is one download');
  await d.pause(); await run; assert.deepStrictEqual([d.state, d.last.state, d.last.speed, d.fd, d._tick, d.answers[0].aborted > 0, d.told], ['paused', 'paused', 0, null, null, true, []]); assert.deepStrictEqual(d.loadMeta().segments, [{ start: 0, end: 3 * MB, done: MB + 5 }]);
  await d.pause(); assert.equal(d.state, 'paused'); await d.start(); whole(d); assert.deepStrictEqual(d.asked, ['bytes=0-', `bytes=${MB + 5}-${3 * MB - 1}`]);
  const idle = make(() => { throw new Error('not asked'); }); await idle.pause(); assert.equal(idle.state, 'queued');
});

test('cancel leaves nothing; stopping while the first answer is awaited lets go of it', async () => {
  const d = make((q) => part(q, FILE, { cut: MB, end: 'silent' })); const run = d.start(); await until(() => d.received === MB); assert.equal(left(d).length, 2); await d.cancel(); await run; assert.deepStrictEqual([left(d), d.state, d.told], [[], 'queued', []]);
  let give; const w = make(() => new Promise((r) => { give = r; })); const run2 = w.start(); await until(() => give); await w.pause(); const c = part({ range: 'bytes=0-' }); give(c); await run2; assert.deepStrictEqual([c.aborted > 0, w.state, w.fd, left(w), w.told], [true, 'paused', null, [], []]);
});

test('an error stops all connections and is told once, when the progress is on the disk', async () => {
  const d = make((q) => part(q, FILE, { cut: 300 * KB, end: 'silent' }), { connections: 3 }); d.start(); await until(() => d.conns.size === 3 && [...d.conns].every((c) => c.total === 300 * KB));
  const seen = new Promise((r) => { d.once('error', () => r([d.fd, d.loadMeta().segments.reduce((s, x) => s + x.done, 0)])); }); d.fail(new Error('disk')); d.fail(new Error('again')); await d.pause(); assert.deepStrictEqual(await seen, [null, 900 * KB]);
  assert.deepStrictEqual([d.told, d.state, d.last.error, d._tick], [['error disk'], 'error', 'disk', null]); assert.ok(d.answers.every((c) => c.aborted)); assert.equal(d.error.message, 'disk');
  const gone = make((q) => part(q, FILE, { cut: MB, end: 'silent' })); gone.start(); await until(() => gone.received === MB); gone.fail(new Error('x')); gone.state = 'queued'; await gone._failing; assert.deepStrictEqual(gone.told, [], 'removed meanwhile: not told'); await gone.cancel(); assert.deepStrictEqual(left(gone), []);
});

test('a disk that fails is an error, not a hole in the file', async (t) => {
  const real = fs.write; t.mock.method(fs, 'write', (fd, buf, off, len, pos, cb) => (pos >= MB ? cb(Object.assign(new Error('full'), { code: 'ENOSPC' })) : real(fd, buf, off, Math.min(len, 1000 * KB), pos, cb)));
  const d = make((q) => part(q)); d.start(); await ended(d); assert.deepStrictEqual([d.told, d.last.errorCode], [['error full'], 'ENOSPC']); assert.equal(d.loadMeta().segments[0].done, MB, 'a write in two pieces counts, the failed one doesn\'t');
});

test('progress is written down while it runs, never more than is on the disk', async () => {
  const d = make((q) => part(q, FILE, { cut: MB + 9, end: 'silent' })); const run = d.start(); await until(() => d.received === MB + 9); assert.equal(d.loadMeta().segments[0].done, 0);
  d._sinceCheckpoint = 5; d._lastCheckpoint = 0; await Promise.all([d.checkpoint(), d.checkpoint()]); assert.equal(d.loadMeta().segments[0].done, MB + 9); assert.deepStrictEqual([d._sinceCheckpoint, d._lastCheckpoint > 0, d._checkpointing], [0, true, false]);
  await d.pause(); await run; fs.rmSync(d.metaPath); await d.checkpoint(); assert.equal(fs.existsSync(d.metaPath), false, 'nothing to write after a pause');
  const by = async (o) => { const x = make((q) => part(q, FILE, { cut: MB, end: 'silent' }), o); const r = x.start(); const ok = await until(() => x.loadMeta()?.segments[0].done === MB); await x.pause(); await r; return ok; }; assert.deepStrictEqual(await Promise.all([by({ checkpointMs: 1 }), by({ checkpointBytes: MB })]), [true, true], 'after a time, or after so many bytes');
});

test('nothing runs and nothing can start: an error instead of waiting for ever', () => {
  const d = make(() => {}); let done = 0; d._doneResolve = () => { done++; }; const say = (more) => { Object.assign(d, { _finishing: false, error: null, holdUntil: 0 }, more); done = 0; d.checkDone(); return [done, d.error && d.error.message]; };
  const s = d.newSegment(0, 10); s.got = 10; const stuck = [1, 'Download stopped before finishing']; assert.deepStrictEqual(say(), stuck); assert.equal(d._finishing, true); assert.deepStrictEqual(say({ error: new Error('own') }), [1, 'own'], 'the first error stays');
  assert.deepStrictEqual(say({ holdUntil: Date.now() + 1e5 }), [0, null], 'the server asked for a pause'); s.got = 9; assert.deepStrictEqual(say(), [0, null], 'there is work to pick up'); s.conn = {}; assert.deepStrictEqual(say(), stuck); d.conns.add({ closed: false }); assert.deepStrictEqual(say(), [0, null]); d.conns.clear();
  s.done = 10; assert.deepStrictEqual(say(), [1, null], 'all there'); s.end = Infinity; assert.equal(say()[1], stuck[1]); s.end = 10; d.newSegment(10, 20).conn = {}; assert.equal(say()[1], stuck[1], 'one part is missing'); assert.deepStrictEqual(say({ _stopping: true }), [0, null]); d._stopping = false; d._finishing = true; done = 0; d.checkDone(); assert.equal(done, 0);
});

test('less than the whole file is never called done', async () => {
  const d = make(() => {}); d.size = 10; d.newSegment(0, 10).done = 9; await assert.rejects(d.finish(), /^Error: Incomplete download$/); d.error = new Error('own'); await assert.rejects(d.finish(), /own/); assert.deepStrictEqual(d.told, []);
});

test('the name is taken meanwhile: the file gets another one and says so; a .part that is too long is cut', async () => {
  const d = make(() => {}); fs.writeFileSync(d.partPath, 'abcdef'); fs.writeFileSync(d.metaPath, '{}'); fs.writeFileSync(d.savePath, 'other'); const first = d.savePath; d.size = 5; d.newSegment(0, 5).done = 5; await d.finish();
  assert.notEqual(d.savePath, first); assert.deepStrictEqual([fs.readFileSync(d.savePath, 'utf8'), fs.readFileSync(first, 'utf8'), d.told, fs.existsSync(first + '.part.meta')], ['abcde', 'other', ['renamed', 'done'], false]);
});

test('progress: at most every 300 ms, except a change that must be seen', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e9 }); const d = make(() => {}); let told = 0; d.on('progress', () => told++); const say = (ms, force) => { t.mock.timers.tick(ms); told = 0; d.emitUpdate(force); return told; };
  assert.deepStrictEqual([say(0), say(299), say(0, true), say(299), say(1), say(299), say(1)], [1, 0, 1, 0, 1, 0, 1]);
  d.size = 200; d.newSegment(0, 200).got = 50; d.state = 'downloading'; d._speedSamples = [[1e9, 1000], [Date.now(), 1000]]; d.conns.add({ closed: false, direct: true }).add({ closed: true, direct: true }).add({ closed: false, direct: false }); d.error = 'text';
  const p = d.progress(); assert.deepStrictEqual([p.percent, p.connections, p.directConnections, p.error, p.errorCode], [25, 2, 1, 'text', null]); assert.ok(p.speed > 0); d.state = 'paused'; assert.equal(d.progress().speed, 0); d.segments[0].got = 500; assert.equal(d.progress().percent, 100); d.size = 0; assert.equal(d.progress().percent, 0);
});

test('which way a request goes, and how long it may take', async () => {
  const go = async (mode, direct, q = {}, more = {}) => { let got; const d = new HttpDownload({ savePath: path.join(dir, 'x'), url: 'https://a.example/f', timeoutMs: 30000, transport: { mode: () => mode, useDirect: () => direct, open: async (u, o) => { got = o; return answer(200, {}); } } }); Object.assign(d, more); await d.requestOnce('https://a.example/f', q); return [!!got.direct, got.timeoutMs, got.firstConnection]; };
  assert.deepStrictEqual(await go('direct', false, { first: true }), [true, 30000, true]); assert.equal((await go('auto', true, { first: true }))[0], false, 'the first goes through the browser'); assert.equal((await go('auto', true))[0], true); assert.equal((await go('auto', false))[0], false);
  assert.equal((await go('auto', true, {}, { httpMajor: 2 }))[0], false, 'HTTP/2 shares one line'); assert.equal((await go('direct', true, {}, { httpMajor: 2 }))[0], true); assert.deepStrictEqual([(await go('auto', false, { direct: true }))[0], (await go('direct', true, { direct: false }))[0]], [true, false]);
  assert.deepStrictEqual([(await go('auto', true, {}, { connectMs: 100 }))[1], (await go('auto', true, {}, { connectMs: 2000 }))[1], (await go('auto', true, {}, { connectMs: 9000 }))[1]], [8000, 10000, 30000]);
  const major = async (res) => { const d = make(async () => Object.assign(answer(200, {}), res)); await d.requestWithRetry('u', { first: true }); return d.httpMajor; }; assert.deepStrictEqual([await major({ res: { httpVersionMajor: 2 } }), await major({ res: { httpVersion: '2.0' } }), await major({ res: {}, httpVersion: '3' }), await major({ res: {} }), await major({ res: null })], [2, 2, 3, 1, 1]);
});

test('a speed limit is asked before every piece, and pieces are small under it', async () => {
  for (const which of ['limiter', 'taskLimiter']) {
    const asked = []; const limiter = { rate: 1e9, take: async (k) => { asked.push(k); return Math.min(k, 50 * KB); } }; const d = make((q) => part(q, FILE, { step: 200 * KB }), { [which]: limiter }); await d.start(); whole(d);
    assert.equal(Math.max(...asked), 64 * KB, which); assert.ok(asked.length >= FILE.length / (50 * KB));
  }
});
