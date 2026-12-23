'use strict';
// 1.10.2: findings of the 1.10.1 audit (no damaged files, no leaked sign-ins). Each test failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { HttpDownload } = require('../src/main/download/http');
const { Transport } = require('../src/main/transport');
const net = require('../src/main/net');
const { isPrivateIp } = require('../src/main/netguard');

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nodeOpen = (url, { headers = {}, range } = {}) => new Promise((resolve, reject) => {
  const req = http.get(url, { headers: { ...headers, ...(range ? { range } : {}) }, agent: false }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
  req.on('error', reject);
});
// hook(start, url) may answer { status }, { silent }, { cut: bytes }, { rate: bytes per second }, { body, headers }
async function serve(t, body, hook = () => ({})) {
  const server = http.createServer(async (req, res) => {
    res.on('error', () => {});
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-');
    const from = Number(m[1]); const to = m[2] ? Number(m[2]) : body.length - 1;
    const a = hook(from, req.url) || {};
    if (a.silent) return undefined; // never answers
    if (a.status) { res.writeHead(a.status, { 'Retry-After': '1' }); return res.end(); }
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${body.length}`, 'Content-Length': to - from + 1, ...a.headers });
    const end = a.cut ? Math.min(to + 1, from + a.cut) : to + 1;
    for (let p = from; p < end && !res.destroyed; p += 65536) {
      res.write((a.body || body).subarray(p, Math.min(end, p + 65536)));
      await sleep(a.rate ? (65536 / a.rate) * 1000 : 0);
    }
    if (a.cut) res.destroy(); else res.end();
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
}
const make = (sources, o = {}) => new HttpDownload({
  id: 'x', sources, savePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1102-')), 'out.bin'), openConn: nodeOpen, retryDelayMs: 20, connections: 4, ...o,
});
const outcome = (dl) => new Promise((r) => { dl.on('done', () => r('done')); dl.on('error', (e) => r(e)); dl.start(); });
const stubFs = (t, name, fn) => { const real = fs[name]; fs[name] = fn(real); t.after(() => { fs[name] = real; }); };

test('D1: a failed write ends the download, also when the server then cuts and refuses; resuming gives the whole file', async (t) => {
  const body = crypto.randomBytes(12 * MB); const at = 6 * MB; let failed = false; let refused = false;
  stubFs(t, 'write', (real) => (fd, b, off, len, pos, cb) => {
    if (!failed && pos >= at && len > 4096) { failed = true; return setImmediate(() => cb(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' }))); }
    return real(fd, b, off, len, pos, cb);
  });
  const url = await serve(t, body, (from) => {
    if (failed && !refused && from > at && from < at + 3 * MB) { refused = true; return { status: 503 }; }
    return from === at && !failed ? { rate: 20 * MB, cut: 2 * MB } : { rate: 3 * MB };
  });
  const dl = make([url + '/f']);
  const err = await outcome(dl);
  assert.equal(err.code, 'EIO', String(err));
  assert.equal(fs.existsSync(dl.savePath), false, 'never reported as a finished file');
  await sleep(100); // the progress file is written
  const again = make([url + '/f'], { savePath: dl.savePath });
  assert.equal(await outcome(again), 'done');
  assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('D5: a slow disk slows the network down instead of filling the memory', async (t) => {
  const body = crypto.randomBytes(32 * MB); let disk = Promise.resolve(); let most = 0;
  stubFs(t, 'write', (real) => (...a) => { disk = disk.then(() => sleep(15)).then(() => new Promise((r) => { const cb = a.pop(); real(...a, (...x) => { cb(...x); r(); }); })); });
  const dl = make([await serve(t, body) + '/f']);
  const watch = setInterval(() => { most = Math.max(most, dl.received - dl.segments.reduce((s, x) => s + x.done, 0)); }, 5);
  assert.equal(await outcome(dl), 'done'); clearInterval(watch);
  assert.ok(most < 12 * MB, `${(most / MB).toFixed(0)} MB waited in memory`);
  assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('D10: the saved progress claims only what was written before the sync, and nothing after a failed sync', async (t) => {
  const body = crypto.randomBytes(8 * MB); let onSync = null;
  stubFs(t, 'fdatasync', (real) => (fd, cb) => (onSync ? onSync(real, fd, cb) : real(fd, cb)));
  const dl = make([await serve(t, body, () => ({ rate: 2 * MB })) + '/f'], { connections: 1 });
  const end = outcome(dl);
  const saved = () => JSON.parse(fs.readFileSync(dl.metaPath, 'utf8')).segments.reduce((s, x) => s + x.done, 0);
  const written = () => dl.segments.reduce((s, x) => s + x.done, 0);
  while (written() < MB) await sleep(10);
  let before = 0;
  onSync = (real, fd, cb) => { before = written(); setTimeout(() => real(fd, cb), 700); };
  await dl.checkpoint();
  assert.ok(written() > before, 'more was written during the sync');
  assert.equal(saved(), before);
  onSync = (real, fd, cb) => setImmediate(() => cb(Object.assign(new Error('EIO: i/o error, fdatasync'), { code: 'EIO' })));
  dl.checkpointMs = 0; // the next tick
  assert.equal((await end).code, 'EIO');
  await sleep(100);
  assert.equal(saved(), before, 'the last good progress stays');
});

test('D11: a mirror with another file of the same size is not used; an equal one is', async (t) => {
  const body = crypto.randomBytes(12 * MB); const other = crypto.randomBytes(12 * MB); const hits = {};
  const url = await serve(t, body, (_from, u) => { hits[u] = (hits[u] || 0) + 1; return { rate: 4 * MB, ...(u === '/other' ? { body: other } : {}) }; });
  const dl = make([url + '/f', url + '/other', url + '/same']);
  assert.equal(await outcome(dl), 'done');
  assert.ok(fs.readFileSync(dl.savePath).equals(body), 'the two files were mixed');
  assert.deepEqual(dl.sources, [url + '/f', url + '/same']);
  assert.ok(hits['/same'] > 2 && hits['/other'] <= 2, JSON.stringify(hits));
});

test('D11: a file that changes on the server during the download is not mixed with the old one', async (t) => {
  const body = crypto.randomBytes(8 * MB); const newer = crypto.randomBytes(8 * MB);
  const v = (n) => ({ etag: `"${n}"`, 'last-modified': `Sun, 20 Dec 2026 0${n}:00:00 GMT` });
  const url = await serve(t, body, (from) => (from === 0 ? { rate: 2 * MB, headers: v(1) } : { body: newer, headers: v(2) }));
  const dl = make([url + '/f'], { retries: 1 });
  assert.match(String(await outcome(dl)), /changed on the server/);
  assert.equal(fs.existsSync(dl.savePath), false);
});

test('S2: sign-ins never follow a redirect from https to http, also on the same host', async () => {
  const { MockAgent } = require('undici'); const agent = new MockAgent(); agent.disableNetConnect(); let sent = null;
  agent.get('https://files.example').intercept({ path: '/f' }).reply(302, '', { headers: { location: 'http://files.example/g' } });
  agent.get('http://files.example').intercept({ path: '/g' }).reply((r) => { sent = r.headers; return { statusCode: 200, data: 'x' }; });
  const tr = new Transport({ session: {}, settings: { get: () => 'auto' } }); tr.dispatcherFor = async () => agent;
  await tr.directOpen('https://files.example/f', { headers: { cookie: 'sid=1', authorization: 'Bearer t', referer: 'https://p.example/', accept: 'video/mp4' }, session: { getUserAgent: () => 'x', cookies: { get: async () => [] } } });
  assert.equal(sent.cookie, undefined); assert.equal(sent.authorization, undefined); assert.equal(sent.accept, 'video/mp4');
  assert.equal(sent.referer, undefined); // 1.10.8: nothing about an https page goes to http, as in browsers
  assert.equal(net.keepsSecrets('https://a.example/x', 'http://a.example/y'), false); // net.open asks the same question
  assert.equal(net.keepsSecrets('http://a.example/x', 'https://a.example/y'), true); // a step up is safe
  assert.equal(net.keepsSecrets('https://a.example/x', 'https://a.example/y'), true);
  assert.equal(net.keepsSecrets('https://a.example/x', 'https://b.example/y'), false);
});

test('S4: a private IPv4 address written as hexadecimal NAT64 is private', () => {
  assert.equal(isPrivateIp('64:ff9b::7f00:1'), true); assert.equal(isPrivateIp('64:ff9b::c0a8:101'), true); assert.equal(isPrivateIp('64:ff9b::808:808'), false);
});

test('V6: copies of a stream are looked up through the session, never the system DNS', async () => {
  const { HlsDownload } = require('../src/main/download/hls-dl'); const asked = [];
  const session = { resolveProxy: async () => 'DIRECT', resolveHost: async (h) => { asked.push(h); return { endpoints: [{ address: '10.0.0.5' }] }; } };
  const dl = new HlsDownload({ id: 'x', savePath: path.join(os.tmpdir(), 'novadm-v6.mp4'), playlistUrl: 'https://v.example/a.m3u8', copies: ['https://copy-v6.example/b.m3u8'], pageUrl: 'https://p.example/', session, fetchText: async () => { throw new Error('fetched a private address'); } });
  assert.deepEqual(await dl.loadCopies(), []);
  assert.deepEqual(asked, ['copy-v6.example']);
});

// ---- found by the review of this version ----

const V = (n) => ({ etag: `"${n}"`, 'last-modified': `Sun, 20 Dec 2026 0${n}:00:00 GMT` });

test('review 1: a resume starts over when the file changed, also on a server that ignores If-Range', async (t) => {
  const old = crypto.randomBytes(6 * MB); const newer = crypto.randomBytes(6 * MB); let changed = false;
  const url = await serve(t, old, () => (changed ? { body: newer, headers: V(2) } : { rate: 4 * MB, headers: V(1) }));
  const dl = make([url + '/f']); dl.start();
  while (dl.received < 2 * MB) await sleep(10);
  await dl.pause(); changed = true;
  assert.equal(await outcome(make([url + '/f'], { savePath: dl.savePath })), 'done');
  assert.ok(fs.readFileSync(dl.savePath).equals(newer), 'one version, whole');
});

test('review 2: a sync that fails while the download finishes is an error, never "done"', async (t) => {
  const body = crypto.randomBytes(4 * MB); let syncs = 0;
  stubFs(t, 'fdatasync', () => (fd, cb) => { if (syncs++) return setImmediate(() => cb(null)); setTimeout(() => cb(Object.assign(new Error('EIO'), { code: 'EIO' })), 1500); });
  const dl = make([await serve(t, body, () => ({ rate: 4 * MB })) + '/f'], { connections: 1 });
  const seen = []; dl.on('done', () => seen.push('done')); dl.on('error', (e) => seen.push(e.code)); dl.start();
  while (dl.received < 2 * MB) await sleep(10);
  dl.checkpointMs = 0; await sleep(2500);
  assert.deepEqual(seen, ['EIO']);
  assert.equal(fs.existsSync(dl.savePath), false);
});

test('review 3: after an error, progress is saved only once it is on the disk', async (t) => {
  const body = crypto.randomBytes(6 * MB); const order = [];
  stubFs(t, 'fdatasync', (real) => (fd, cb) => { order.push('sync'); real(fd, cb); });
  const url = await serve(t, body, (from) => (from === 0 ? { rate: 20 * MB, cut: 3 * MB } : { status: 404 }));
  const dl = make([url + '/f'], { connections: 1 }); const save = dl.saveMeta.bind(dl);
  dl.saveMeta = (...a) => { order.push('save'); save(...a); };
  assert.match(String(await outcome(dl)), /expired|404/);
  await sleep(200);
  assert.deepEqual(order, ['save', 'sync', 'save'], 'the first save is the empty one at the start');
});

test('review 4 and 6: a mirror takes over with one connection, and a silent mirror does not hold up a small file', async (t) => {
  const body = crypto.randomBytes(6 * MB);
  const url = await serve(t, body, (from, u) => (u !== '/f' ? { rate: 20 * MB } : from === 0 ? { rate: 10 * MB, cut: 2 * MB } : from === 3 * MB || from === 6 * MB - 65536 ? {} : { status: 503 }));
  const dl = make([url + '/f', url + '/m'], { connections: 1, retries: 2 });
  assert.equal(await outcome(dl), 'done'); assert.ok(fs.readFileSync(dl.savePath).equals(body));
  const small = crypto.randomBytes(MB); const url2 = await serve(t, small, (_f, u) => (u === '/m' ? { silent: true } : {}));
  const t0 = Date.now(); const dl2 = make([url2 + '/f', url2 + '/m']);
  assert.equal(await outcome(dl2), 'done'); assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});

test('review 5: the sign-in headers of a download stay with its own server, mirrors get none', async (t) => {
  const body = crypto.randomBytes(8 * MB); const a = await serve(t, body, () => ({ rate: 3 * MB })); const b = await serve(t, body, () => ({ rate: 3 * MB })); const got = [];
  const dl = make([a + '/f', b + '/m'], { headers: { authorization: 'Bearer t', cookie: 'sid=1', referer: 'https://p.example/' }, openConn: (u, o) => { got.push([u.startsWith(a), !!(o.headers.authorization || o.headers.cookie), !!o.headers.referer]); return nodeOpen(u, o); } });
  assert.equal(await outcome(dl), 'done');
  assert.ok(got.some(([own]) => !own), 'the mirror was used');
  for (const [own, secret, referer] of got) { assert.equal(secret, own); assert.ok(referer); }
});

test('review 7: a server that stamps every answer with the current time is not "changed"', async (t) => {
  const body = crypto.randomBytes(6 * MB); let n = 0;
  const url = await serve(t, body, () => { const at = new Date(Date.now() + 1000 * n).toUTCString(); return { rate: 4 * MB, headers: { etag: `"${n++}"`, date: at, 'last-modified': at } }; });
  const dl = make([url + '/f'], { retries: 1 });
  assert.equal(await outcome(dl), 'done'); assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('review 8: waiting for a slow disk is not a stalled connection', async (t) => {
  const body = crypto.randomBytes(4 * MB); stubFs(t, 'write', (real) => (...a) => { setTimeout(() => real(...a), 500); }); const asked = [];
  const url = await serve(t, body, (from) => { asked.push(from); return {}; });
  const dl = make([url + '/f'], { connections: 1, timeoutMs: 300 });
  assert.equal(await outcome(dl), 'done'); assert.deepEqual(asked, [0]);
});

test('review 9: an error is reported once its progress is saved, so removing or a new link meets a finished engine', async (t) => {
  const body = crypto.randomBytes(6 * MB); stubFs(t, 'fdatasync', (real) => (fd, cb) => setTimeout(() => real(fd, cb), 500));
  const url = await serve(t, body, (from) => (from === 0 ? { rate: 20 * MB, cut: 3 * MB } : { status: 404 }));
  const claimed = (dl) => JSON.parse(fs.readFileSync(dl.metaPath, 'utf8')).segments.reduce((s, x) => s + x.done, 0);
  const dl = make([url + '/f'], { connections: 1 }); let at = -1; const states = [];
  dl.on('progress', (p) => states.push(p.state)); dl.on('error', () => { at = claimed(dl); assert.ok(!states.includes('error'), 'shown only now'); });
  await outcome(dl);
  assert.ok(at >= 2 * MB, `${at} bytes claimed when the error was reported`); assert.equal(dl.fd, null);
  for (const act of ['pause', 'cancel']) { // while the error is being saved
    const d = make([url + '/f'], { connections: 1 }); d.on('error', () => {}); d.start();
    while (d.state !== 'error') await sleep(5);
    await d[act](); await sleep(700);
    if (act === 'pause') assert.ok(claimed(d) >= 2 * MB); else assert.deepEqual(fs.readdirSync(path.dirname(d.savePath)), []);
  }
});
