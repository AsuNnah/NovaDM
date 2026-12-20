'use strict';
// 1.10.3: speed on HTTP/2 servers and after errors (audit D2 D4 D6 D7 D8). Each test failed before its change.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const http2 = require('http2');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { HttpDownload } = require('../src/main/download/http');
const { Transport } = require('../src/main/transport');

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const session = { resolveProxy: async () => 'DIRECT', resolveHost: async () => ({ endpoints: [{ address: '127.0.0.1', family: 'ipv4' }] }), getUserAgent: () => 'test', cookies: { get: async () => [] } };
const settings = { get: (k) => (k === 'downloadTransport' ? 'direct' : undefined) };
const savePath = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1103-')), 'out.bin');
const finish = (dl) => new Promise((res, rej) => { dl.on('done', res); dl.on('error', rej); dl.start(); });
async function listen(t, handler) {
  const server = http.createServer(handler);
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/f` };
}
const partOf = (req, size) => { const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); return [Number(m[1]), m[2] ? Number(m[2]) : size - 1]; };

test('D2: own connections to a server with HTTP/2 use HTTP/1.1, also where an accepted certificate is looked up', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1103-tls-')); const key = path.join(dir, 'key.pem'); const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const seen = [];
  const server = http2.createSecureServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert), allowHTTP1: true }, (req, res) => { seen.push(req.httpVersion); res.end('x'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const fp = 'sha256/' + crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(cert)).raw).digest('base64');
  const tr = new Transport({ session, settings, certFor: () => [fp] }); t.after(() => tr.close({ now: true }));
  const conn = await tr.open(`https://localhost:${server.address().port}/f`, { direct: true });
  assert.equal(conn.transport, 'direct'); conn.abort();
  assert.deepEqual(seen, ['1.1']);
});

test('D4: the speed samples stay few, however small the chunks are', () => {
  const dl = new HttpDownload({ id: 'x', url: 'http://x.example/f', savePath: savePath() });
  const c = { samples: [], speed: 0 };
  for (let i = 0; i < 20000; i++) dl.sample(c, 1000);
  assert.ok(c.samples.length < 100 && dl._speedSamples.length < 100, `${c.samples.length} samples`);
  assert.equal(c.samples.reduce((s, x) => s + x[1], 0), 20000 * 1000, 'nothing is lost');
});

test('D6: one hiccup does not switch own connections off for a server; two do, for ten minutes; a refusal does at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const tr = new Transport({ session, settings, browserOpen: async () => ({ status: 206 }) }); const url = 'https://cdn.example/f';
  let answer = async () => { throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); };
  tr.directOpen = (...a) => answer(...a);
  const ask = () => tr.open(url, { direct: true });
  assert.equal((await ask()).status, 206, 'the browser answers instead'); assert.equal(tr.useDirect(url), true);
  await Promise.all([ask(), ask()]); assert.equal(tr.useDirect(url), true, 'failures at the same moment are one');
  t.mock.timers.tick(3000); await ask(); assert.equal(tr.useDirect(url), false);
  t.mock.timers.tick(10 * 60000 + 1); assert.equal(tr.useDirect(url), true, 'tried again later');
  await ask(); answer = async () => ({ status: 206, abort() {} }); await ask(); // a success in between: start counting anew
  answer = async () => { throw new Error('reset'); }; await ask(); assert.equal(tr.useDirect(url), true);
  answer = async () => ({ status: 403, abort() {} }); await ask(); assert.equal(tr.useDirect(url), false);
});

test('D7: connections come back after a short "busy", and more slowly while the server still refuses', async (t) => {
  const size = 72 * MB; const body = crypto.randomBytes(size); let limit = 3; let active = 0; let peak = 0; let refused = 0;
  const { url } = await listen(t, async (req, res) => {
    if (active >= limit) { refused++; res.writeHead(503, { 'Retry-After': '1' }); return res.end(); }
    active++; peak = Math.max(peak, active); res.on('close', () => { active--; });
    const [from, to] = partOf(req, size);
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': to - from + 1 });
    for (let p = from; p <= to && !res.destroyed; p += 65536) { res.write(body.subarray(p, Math.min(to + 1, p + 65536))); await sleep(65); }
    res.end();
  });
  const open = (u, { range, headers }) => new Promise((resolve, reject) => { const r = http.get(u, { headers: { ...headers, range }, agent: false }, (res) => resolve({ res, status: res.statusCode, headers: res.headers, abort: () => r.destroy() })); r.on('error', reject); });
  const dl = new HttpDownload({ id: 'x', url, savePath: savePath(), connections: 8, openConn: open, raiseMs: 600 }); t.after(() => dl.cancel());
  const end = finish(dl); end.catch(() => {});
  await sleep(1500); assert.equal(peak, 3); const before = refused;
  await sleep(2500); assert.ok(refused - before <= 4, `${refused - before} more tries in 2.5 s while refused`);
  limit = 99; for (let i = 0; i < 100 && peak < 8; i++) await sleep(100);
  assert.equal(peak, 8, 'all 8 again');
  await end; assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('D7: a server that says "busy" once and then refuses for good (403) is not asked again and again', () => {
  const dl = new HttpDownload({ id: 'x', url: 'http://x.example/f', savePath: savePath(), connections: 8 });
  dl.cap = 8; dl.activeConns = () => dl.cap; dl.fillConnections = () => {};
  dl.lowerCap(3, true); dl.raiseAgain(dl.refusedAt + 30000, 8); assert.equal(dl.cap, 4);
  dl.lowerCap(3, false);
  for (let s = 0; s < 600; s++) dl.raiseAgain(Date.now() + s * 1000, 8);
  assert.equal(dl.cap, 3);
});

test('D8: the next part uses the open connection', async (t) => {
  const size = 4 * MB; const body = crypto.randomBytes(size); let sockets = 0; let requests = 0;
  const { server, url } = await listen(t, (req, res) => {
    requests++; const [from, to] = partOf(req, size);
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${size}`, 'Content-Length': to - from + 1 }); res.end(body.subarray(from, to + 1));
  });
  server.on('connection', () => { sockets++; });
  const transport = new Transport({ session, settings }); t.after(() => transport.close({ now: true }));
  const p = savePath(); const part = size / 8; // a paused download with 8 parts left
  fs.writeFileSync(p + '.part', Buffer.alloc(size));
  fs.writeFileSync(p + '.part.meta', JSON.stringify({ v: 2, sources: [url], size, resumable: true, validator: {}, segments: Array.from({ length: 8 }, (_, i) => ({ start: i * part, end: (i + 1) * part, done: 0 })) }));
  const dl = new HttpDownload({ id: 'x', url, savePath: p, connections: 1, transport, session }); t.after(() => dl.cancel());
  await finish(dl);
  assert.ok(fs.readFileSync(dl.savePath).equals(body));
  assert.equal(requests, 8); assert.equal(sockets, 1);
});

test('D8: guarded page reads (netguard.js) open a new connection each time: they have no browser stack to fall back on', async (t) => {
  let sockets = 0; const { server, url } = await listen(t, (req, res) => res.end('x')); server.on('connection', () => { sockets++; });
  const tr = new Transport({ session, settings, refuse: () => false }); t.after(() => tr.close({ now: true }));
  for (let i = 0; i < 3; i++) { const c = await tr.directOpen(url, { session }); await new Promise((r) => { c.res.on('end', r); c.res.resume(); }); }
  assert.equal(sockets, 3);
});
