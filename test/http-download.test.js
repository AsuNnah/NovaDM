'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { HttpDownload } = require('../src/main/download/http');

// Adapter mimicking net.open() on top of Node's http client (keep-alive off: one TCP per request).
function nodeOpen(url, { headers = {}, range, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (range) h.range = range;
    const req = http.get(url, { headers: h, agent: false }, (res) => {
      resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
  });
}

/**
 * Test server.
 * opts: ranges, throttleMs (pause between chunks), chunkKB (default 32), dropFirst (range responses cut in half), maxConcurrent (403 above),
 *       tooMany (first N extra requests get 429 + Retry-After), etag, expireAfter (410 after N requests),
 *       claimRanges (with ranges: false: says Accept-Ranges: bytes but always sends the whole file),
 *       shiftParts (a later part is answered from N bytes earlier, labelled honestly in Content-Range), otherTotal (Content-Range names another file size)
 */
function makeServer(state, opts = {}) {
  const { ranges = true, throttleMs = 0, chunkKB = 32, maxConcurrent = Infinity, retryAfter = 1 } = opts;
  let drops = opts.dropFirst || 0;
  let tooMany = opts.tooMany || 0;
  state.active = 0; state.peak = 0; state.requests = 0; state.bytes = 0;
  const send = (res, slice) => {
    let off = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (off >= slice.length) return res.end();
      const n = Math.min(chunkKB * 1024, slice.length - off);
      state.bytes += n;
      // Link expires part-way: open responses are cut, new requests get 403 (see the handler).
      if (opts.expireAfterBytes && state.bytes > opts.expireAfterBytes) return res.destroy();
      const ok = res.write(slice.subarray(off, off + n)); off += n;
      if (throttleMs) setTimeout(tick, throttleMs); else if (ok) setImmediate(tick); else res.once('drain', tick);
    };
    tick();
  };
  return http.createServer((req, res) => {
    state.requests++;
    if (opts.expireAfter && state.requests > opts.expireAfter) { res.writeHead(410); return res.end('gone'); }
    if (opts.expireAfterBytes && state.bytes > opts.expireAfterBytes) { res.writeHead(403); return res.end('expired'); }
    if (state.active >= maxConcurrent) { res.writeHead(403); return res.end('too many connections'); }
    if (tooMany > 0 && state.requests > 1) { tooMany--; res.writeHead(429, { 'Retry-After': String(retryAfter) }); return res.end(); }
    state.active++; state.peak = Math.max(state.peak, state.active);
    res.on('close', () => { state.active--; });
    const body = state.body;
    const etag = state.etag || '"v1"';
    const range = req.headers.range;
    const ifRange = req.headers['if-range'];
    if (ranges && range && (!ifRange || ifRange === etag)) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      let start = Number(m[1]); const end = m[2] ? Number(m[2]) : body.length - 1;
      if (opts.shiftParts && start > 0) start = Math.max(0, start - opts.shiftParts);
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${opts.otherTotal && start > 0 ? opts.otherTotal : body.length}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', ETag: etag });
      const slice = body.subarray(start, end + 1);
      if (drops-- > 0 && start > 0) { res.write(slice.subarray(0, Math.floor(slice.length / 2))); return setTimeout(() => res.destroy(), 20); }
      return send(res, slice);
    }
    res.writeHead(200, { 'Content-Length': body.length, 'Content-Type': 'video/mp4', 'Accept-Ranges': ranges || opts.claimRanges ? 'bytes' : 'none', ETag: etag });
    send(res, body);
  });
}
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-dl-')), 'out.mp4');
const run = (dl) => new Promise((res, rej) => { dl.on('done', res); dl.on('error', rej); dl.start(); });
const same = (file, body) => fs.existsSync(file) && fs.statSync(file).size === body.length && crypto.timingSafeEqual(fs.readFileSync(file), body);
const base = (o) => ({ id: 'x', openConn: nodeOpen, retryDelayMs: 30, minSplitBytes: 128 * 1024, ...o });

test('downloads and reassembles the file correctly', async (t) => {
  const st = { body: crypto.randomBytes(5 * 1024 * 1024) };
  const server = makeServer(st); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 8 })));
  assert.ok(same(save, st.body));
});

test('slow start opens more connections over time and parts are re-split', async (t) => {
  // About 0.5 MB/s per connection, so there is still enough work left when slow start wants to grow
  // (the engine doesn't split parts that finish within 1.5 s anyway).
  const st = { body: crypto.randomBytes(12 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 20, chunkKB: 16 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 8 }));
  await run(dl);
  assert.ok(same(save, st.body));
  assert.ok(st.peak >= 4, 'expected several parallel connections, peak was ' + st.peak);
  assert.ok(dl.segments.length >= 4, 'work was split: ' + dl.segments.length + ' parts');
});

test('recovers from dropped connections', async (t) => {
  const st = { body: crypto.randomBytes(3 * 1024 * 1024) };
  const server = makeServer(st, { dropFirst: 3, throttleMs: 2 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4 })));
  assert.ok(same(save, st.body));
});

test('server without ranges falls back to one connection', async (t) => {
  const st = { body: crypto.randomBytes(1024 * 1024) };
  const server = makeServer(st, { ranges: false }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 8 }));
  await run(dl);
  assert.ok(same(save, st.body));
  assert.equal(dl.resumable, false);
  assert.equal(st.requests, 1, 'the first response was used, no probe');
});

test('pause keeps progress and a new engine resumes without re-downloading', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 10 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4 }));
  dl.start();
  await new Promise((r) => dl.on('progress', (p) => { if (p.received > st.body.length * 0.4 && dl.state === 'downloading') r(); }));
  await dl.pause();
  assert.equal(dl.state, 'paused');
  assert.ok(fs.existsSync(save + '.part.meta'));
  const doneAtPause = dl.segments.reduce((s, x) => s + x.done, 0);
  st.bytes = 0;
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4 })));
  assert.ok(same(save, st.body));
  assert.ok(st.bytes <= st.body.length - doneAtPause + 512 * 1024, `resume re-downloaded too much: ${st.bytes} bytes`);
});

test('cancel removes the partial file', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 15 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 2 }));
  dl.start();
  await new Promise((r) => dl.on('progress', (p) => { if (p.received > 0 && dl.state === 'downloading') r(); }));
  await dl.cancel();
  assert.ok(!fs.existsSync(save + '.part'));
  assert.ok(!fs.existsSync(save + '.part.meta'));
  assert.ok(!fs.existsSync(save));
});

test('a server connection limit (403 on extra connections) is respected and the download finishes', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { maxConcurrent: 2, throttleMs: 5 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 8 }));
  await run(dl);
  assert.ok(same(save, st.body));
  assert.ok(st.peak <= 2);
});

test('429 Too Many Requests backs off and still completes', async (t) => {
  const st = { body: crypto.randomBytes(2 * 1024 * 1024) };
  const server = makeServer(st, { tooMany: 3, retryAfter: 1, throttleMs: 3 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4 })));
  assert.ok(same(save, st.body));
});

test('if the file changed on the server, resume starts over instead of mixing versions', async (t) => {
  const st = { body: crypto.randomBytes(3 * 1024 * 1024), etag: '"v1"' };
  const server = makeServer(st, { throttleMs: 10 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 3 }));
  dl.start();
  await new Promise((r) => dl.on('progress', (p) => { if (p.received > st.body.length * 0.3 && dl.state === 'downloading') r(); }));
  await dl.pause();
  st.body = crypto.randomBytes(3 * 1024 * 1024); // new version, new ETag
  st.etag = '"v2"';
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 3 })));
  assert.ok(same(save, st.body), 'file must be entirely the new version');
});

test('after a crash, resume continues from the last checkpoint', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 30 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 3, checkpointMs: 300 }));
  dl.start();
  // Crash right after the first checkpoint saved progress, while most of the file is still to come
  // (a fixed wait could land after the download finished on a fast machine).
  const checkpointed = () => { try { return JSON.parse(fs.readFileSync(save + '.part.meta', 'utf8')).segments.some((x) => x.done > 0); } catch { return false; } };
  await new Promise((r) => { const iv = setInterval(() => { if (checkpointed() || dl.state === 'done' || dl.state === 'error') { clearInterval(iv); r(); } }, 10); });
  assert.equal(dl.state, 'downloading', 'crash happens mid-download');
  // Simulated crash: stop everything without writing caches or saving progress.
  dl._stopping = true;
  for (const c of dl.conns) if (c.abort) c.abort();
  clearInterval(dl._tick);
  dl.closeFd();
  const meta = JSON.parse(fs.readFileSync(save + '.part.meta', 'utf8'));
  const saved = meta.segments.reduce((s, x) => s + x.done, 0);
  assert.ok(saved > 0, 'checkpoint recorded progress');
  st.bytes = 0;
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 3 })));
  assert.ok(same(save, st.body));
  assert.ok(st.bytes <= st.body.length - saved + 512 * 1024, `crash resume re-downloaded too much: ${st.bytes}`);
});

test('an expired link is reported as LINK_EXPIRED', async (t) => {
  const st = { body: crypto.randomBytes(3 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 10 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 2, retries: 2 }));
  dl.start();
  await new Promise((r) => dl.on('progress', (p) => { if (p.received > 300 * 1024 && dl.state === 'downloading') r(); }));
  await dl.pause();
  // The link now answers 410 Gone for everything.
  server.close();
  const st2 = { body: st.body };
  const server2 = makeServer(st2, { expireAfter: 0.5 }); t.after(() => server2.close());
  await new Promise((r) => server2.listen(new URL(url).port, '127.0.0.1', r));
  const dl2 = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 2, retries: 2 }));
  const err = await new Promise((r) => { dl2.on('done', () => r(null)); dl2.on('error', r); dl2.start(); });
  assert.ok(err, 'should fail');
  assert.equal(err.code, 'LINK_EXPIRED');
});

test('a download paused by the 0.1.0 engine resumes without starting over', async (t) => {
  const MB = 1024 * 1024;
  const st = { body: crypto.randomBytes(4 * MB) };
  const server = makeServer(st); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  // 0.1.0 wrote parts in place (no preallocation) and saved { start, end, pos } per part.
  const part = Buffer.alloc(2.5 * MB);
  st.body.copy(part, 0, 0, 1 * MB);
  st.body.copy(part, 2 * MB, 2 * MB, 2.5 * MB);
  fs.writeFileSync(save + '.part', part);
  fs.writeFileSync(save + '.part.meta', JSON.stringify({
    v: 1, sources: [url + '/f.mp4'], size: st.body.length, resumable: true, received: 1.5 * MB,
    segments: [{ start: 0, end: 2 * MB, pos: 1 * MB }, { start: 2 * MB, end: 4 * MB, pos: 2.5 * MB }],
  }));
  await run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4 })));
  assert.ok(same(save, st.body));
  // What the server had already sent when a part was split comes twice (Windows buffers more): as in the tests above.
  assert.ok(st.bytes <= 2.5 * MB + 512 * 1024, `downloaded again: ${st.bytes} bytes`);
});

test('a link that expires during the download fails with LINK_EXPIRED instead of retrying forever', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 5, expireAfterBytes: 1024 * 1024 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4, retries: 3 }));
  const t0 = Date.now();
  const err = await new Promise((r) => { dl.on('done', () => r(null)); dl.on('error', r); dl.start(); });
  assert.ok(err, 'should fail');
  assert.equal(err.code, 'LINK_EXPIRED');
  assert.ok(Date.now() - t0 < 15000, 'failed promptly');
  assert.ok(fs.existsSync(save + '.part.meta'), 'progress kept for Refresh link');
});

test('a speed-limited download from a fast server finishes without "closed early" retries', async (t) => {
  const { RateLimiter } = require('../src/main/download/limiter');
  const st = { body: crypto.randomBytes(1024 * 1024) };
  const server = makeServer(st); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 2, taskLimiter: new RateLimiter(256 * 1024) }));
  const sleeps = [];
  const origSleep = dl.sleep.bind(dl);
  dl.sleep = (ms) => { sleeps.push(ms); return origSleep(ms); };
  const t0 = Date.now();
  await run(dl);
  assert.ok(same(save, st.body));
  assert.deepEqual(sleeps, [], 'no retry backoff happened');
  assert.ok(Date.now() - t0 >= 2500, 'the limit was applied (1 MB at 256 KB/s after a 256 KB burst)');
});

test('AU-03: a download paused while connecting leaves the files alone when the server answers late', async (t) => {
  const body = crypto.randomBytes(256 * 1024);
  let release;
  const gate = new Promise((r) => { release = r; });
  const server = http.createServer(async (req, res) => {
    await gate; // the first answer arrives only after the pause
    res.writeHead(206, { 'Content-Range': `bytes 0-${body.length - 1}/${body.length}`, 'Content-Length': body.length, 'Accept-Ranges': 'bytes' });
    res.end(body);
  });
  t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.bin', connections: 1 }));
  dl.on('error', () => {});
  dl.start();
  await new Promise((r) => setTimeout(r, 50));
  await dl.pause();
  fs.writeFileSync(save + '.part', 'new engine data'); // what a resumed engine wrote meanwhile
  release();
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(fs.readFileSync(save + '.part', 'utf8'), 'new engine data');
  assert.strictEqual(fs.existsSync(save + '.part.meta'), false);
});

test('AU-21: an empty file whose server refuses every range downloads as an empty file', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.headers.range) { res.writeHead(416, { 'Content-Range': 'bytes */0' }); return res.end(); }
    res.writeHead(200, { 'Content-Length': 0 }); res.end();
  });
  t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  await run(new HttpDownload(base({ savePath: save, url: url + '/empty.bin' })));
  assert.strictEqual(fs.statSync(save).size, 0);
});

test('AU-04: a name sent by the server skips the paths of other queued downloads', async (t) => {
  const body = crypto.randomBytes(64 * 1024);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': body.length, 'Content-Disposition': 'attachment; filename="file.zip"' });
    res.end(body);
  });
  t.after(() => server.close()); const url = await listen(server);
  const dir = path.dirname(tmp());
  const queued = path.join(dir, 'file.zip'); // another download's path, no file on disk yet
  const dl = new HttpDownload(base({ savePath: path.join(dir, 'get'), url: url + '/get?id=5', allowRename: true, reserved: () => new Set([queued.toLowerCase()]) }));
  await run(dl);
  assert.strictEqual(dl.savePath, path.join(dir, 'file (1).zip'));
  assert.ok(same(dl.savePath, body));
});

test('AU-13: a server that claims ranges but ignores them still finishes, without a request loop', async (t) => {
  const st = { body: crypto.randomBytes(6 * 1024 * 1024) };
  const server = makeServer(st, { ranges: false, claimRanges: true, throttleMs: 20, chunkKB: 16 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 8 }));
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`no end after 30 s, ${st.requests} requests`)), 30000); });
  await Promise.race([run(dl), timeout]).finally(() => { clearTimeout(timer); return dl.pause(); });
  assert.ok(same(save, st.body));
  assert.ok(st.requests < 20, `${st.requests} requests`);
});

test('AU-13: when the earlier part has already finished, the whole-file answer is read past what is there', async (t) => {
  const body = crypto.randomBytes(6 * 1024 * 1024);
  let requests = 0;
  let extras = 0;
  const server = http.createServer((req, res) => {
    requests++;
    const extra = /bytes=([1-9]\d*)-/.test(req.headers.range || '');
    if (extra) extras++;
    res.writeHead(200, { 'Content-Length': body.length, 'Accept-Ranges': 'bytes' }); // claims ranges, ignores them
    let off = 0;
    const tick = () => { if (res.destroyed) return; if (off >= body.length) return res.end(); res.write(body.subarray(off, off += 16 * 1024)); setTimeout(tick, extra ? 0 : 20); };
    setTimeout(tick, extra ? 6000 : 0); // the extra connection's answer comes after part 1 is done
  });
  t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.bin', connections: 8 }));
  await run(dl);
  assert.ok(same(save, body));
  assert.ok(extras > 0, 'the download was split');
  assert.ok(requests < 10, `${requests} requests`);
});

test('R03: a part answered from the wrong place, or from another file, is never written into the download', async (t) => {
  for (const opts of [{ shiftParts: 1000 }, { otherTotal: 9999999 }]) {
    const st = { body: crypto.randomBytes(12 * 1024 * 1024) }; // slow enough that extra connections ask for later parts
    const server = makeServer(st, { throttleMs: 20, chunkKB: 16, ...opts }); t.after(() => server.close()); const url = await listen(server);
    const save = tmp();
    await assert.rejects(run(new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 4, retries: 2 }))), /wrong part/, JSON.stringify(opts));
    assert.ok(!same(save, st.body) && !fs.existsSync(save), 'no file is saved as finished');
  }
});

test('R03: a resumed download whose server answers from the wrong place starts over instead of mixing bytes', async (t) => {
  const st = { body: crypto.randomBytes(4 * 1024 * 1024) };
  const server = makeServer(st, { throttleMs: 10 }); t.after(() => server.close()); const url = await listen(server);
  const save = tmp();
  const dl = new HttpDownload(base({ savePath: save, url: url + '/f.mp4', connections: 1 }));
  dl.start();
  await new Promise((r) => dl.on('progress', (p) => { if (p.received > st.body.length * 0.4 && dl.state === 'downloading') r(); }));
  await dl.pause();
  // The same file, but this server answers a part from 1000 bytes earlier than asked.
  const st2 = { body: st.body };
  const bad = makeServer(st2, { shiftParts: 1000 }); t.after(() => bad.close()); const url2 = await listen(bad);
  await run(new HttpDownload(base({ savePath: save, url: url2 + '/f.mp4', connections: 1 })));
  assert.ok(same(save, st.body), 'the file is right');
  assert.ok(st2.bytes >= st.body.length, `started over: ${st2.bytes} bytes fetched`);
});

test('1.10.1: a refused YouTube link is replaced once for all connections and the file is whole', async (t) => {
  const body = crypto.randomBytes(3 * 1024 * 1024); let asked = 0;
  const server = http.createServer((req, res) => { // "/old" serves only the first MB
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range); const s = Number(m[1]); const e = m[2] ? Number(m[2]) : body.length - 1;
    if (req.url === '/old' && s >= 1024 * 1024) { res.writeHead(403); return res.end(); }
    res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${body.length}`, 'Content-Length': e - s + 1 }); res.end(body.subarray(s, e + 1));
  });
  t.after(() => server.close());
  const url = await listen(server); const save = tmp();
  await run(new HttpDownload(base({ savePath: save, sources: [url + '/old'], connections: 4, relink: async () => { asked++; return url + '/new'; } })));
  assert.ok(same(save, body)); assert.ok(asked >= 1 && asked <= 4);
});

test('1.10.1: the speed shown is the last 3 seconds, and 0 when nothing arrives', () => {
  const { speedOf } = require('../src/main/util');
  assert.equal(speedOf([[0, 9e6], [8000, 2e6], [9000, 2e6]], 10000), 2e6);
  assert.equal(speedOf([[1000, 5e6]], 10000), 0);
  assert.equal(speedOf([[9990, 1000]], 10000), 1000); // one early packet isn't "100 KB/s"
});
