'use strict';
// 1.10.5, the download engine: each case failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { HttpDownload } = require('../src/main/download/http');
const { RateLimiter } = require('../src/main/download/limiter');

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = Buffer.from('<!doctype html><title>Sign in</title>');

function open(url, { headers = {}, range, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { ...headers, ...(range ? { range } : {}) }, agent: false }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
    req.on('error', reject); req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
  });
}
/** A server with ranges; `answer(req, res, n)` may take a request over by returning true. */
async function serve(t, body, answer = () => false, headers = {}) {
  let n = 0; const log = [];
  const server = http.createServer((req, res) => {
    n++; const row = { url: req.url, range: req.headers.range, ifRange: req.headers['if-range'], bytes: 0 }; log.push(row);
    if (answer(req, res, n) === true) return;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''); const a = m ? Number(m[1]) : 0; const b = m && m[2] ? Number(m[2]) : body.length - 1;
    res.writeHead(m ? 206 : 200, { 'content-type': 'application/zip', 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(m ? { 'content-range': `bytes ${a}-${b}/${body.length}` } : {}), ...headers });
    let at = a; const step = () => { if (res.destroyed) return; if (at > b) { res.end(); return; } const next = Math.min(at + 65536, b + 1); res.write(body.subarray(at, next)); row.bytes += next - at; at = next; setTimeout(step, 2); }; step();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return Object.assign(`http://127.0.0.1:${server.address().port}`, { log, toString() { return `http://127.0.0.1:${server.address().port}`; } });
}
const folder = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1105-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const make = (url, savePath, o = {}) => new HttpDownload({ id: 'x', sources: [].concat(url), savePath, connections: 4, retries: 2, retryDelayMs: 50, timeoutMs: 5000, openConn: open, ...o });
const outcome = (dl) => new Promise((r) => { dl.on('done', () => r('done')); dl.on('error', (e) => r(e)); dl.start(); });

test('a web page sent instead of the file is an error, not a finished download', async (t) => {
  const page = (type, body) => (req, res) => { res.writeHead(200, { 'content-type': type, 'content-length': body.length }); res.end(body); return true; };
  const dir = folder(t);
  for (const [type, body] of [['text/html; charset=utf-8', PAGE], ['application/json', Buffer.from('{"error":"limit"}')]]) {
    const url = await serve(t, PAGE, page(type, body));
    const e = await outcome(make(`${url}/file.zip`, path.join(dir, 'file.zip')));
    assert.match(String(e), /instead of the file/); assert.strictEqual(e.code, 'LINK_EXPIRED', 'so "Refresh link" is offered');
    assert.ok(!fs.existsSync(path.join(dir, 'file.zip')));
  }
  // A page the user did ask for, and a file the server only labels badly.
  const url = await serve(t, PAGE, page('text/html', PAGE));
  assert.strictEqual(await outcome(make(`${url}/page.html`, path.join(dir, 'page.html'))), 'done');
  const data = await serve(t, PAGE, page('application/json', Buffer.from('{}')));
  for (const f of ['map.geojson', 'book.ipynb', 'app.js.map']) assert.strictEqual(await outcome(make(`${data}/${f}`, path.join(dir, f))), 'done', f);
  const named = await serve(t, PAGE, (req, res) => { res.setHeader('content-disposition', 'attachment; filename="file.zip"'); return page('text/html', PAGE)(req, res); });
  assert.strictEqual(await outcome(make(`${named}/file.zip`, path.join(dir, 'file2.zip'))), 'done');
});

test('a sign-in page on resume keeps the half-finished file, and the download goes on later', async (t) => {
  const body = crypto.randomBytes(8 * MB); let signedOut = false; const dir = folder(t); const save = path.join(dir, 'big.zip');
  const url = await serve(t, body, (req, res) => { if (!signedOut) return false; res.writeHead(200, { 'content-type': 'text/html', 'content-length': PAGE.length }); res.end(PAGE); return true; });
  const first = make(`${url}/big.zip`, save); first.start();
  while (first.received < 2 * MB) await sleep(5);
  await first.pause(); signedOut = true;
  assert.match(String(await outcome(make(`${url}/big.zip`, save))), /instead of the file/);
  assert.ok(fs.existsSync(`${save}.part`), 'the progress is still there');
  signedOut = false; url.log.length = 0;
  assert.strictEqual(await outcome(make(`${url}/big.zip`, save)), 'done');
  assert.ok(fs.readFileSync(save).equals(body));
  assert.ok(url.log.reduce((n, r) => n + r.bytes, 0) < 7 * MB, 'only the rest was fetched');
});

test('a file that appeared under the same name meanwhile is not overwritten', async (t) => {
  const body = crypto.randomBytes(2 * MB); const save = path.join(folder(t), 'report.pdf');
  const dl = make(`${await serve(t, body)}/report.pdf`, save); const names = []; dl.on('renamed', (p) => names.push(path.basename(p)));
  const end = outcome(dl); while (dl.received < 100000) await sleep(5);
  fs.writeFileSync(save, 'MY OTHER FILE');
  assert.strictEqual(await end, 'done');
  assert.strictEqual(fs.readFileSync(save, 'utf8'), 'MY OTHER FILE');
  assert.deepStrictEqual(names, ['report (1).pdf']);
  assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('a mirror that disappears is dropped; the download goes on from the first server', async (t) => {
  const body = crypto.randomBytes(6 * MB); let asked = 0;
  const good = await serve(t, body);
  const gone = await serve(t, body, (req, res) => { if (++asked <= 2) return false; res.writeHead(404); res.end(); return true; });
  const dl = make([`${good}/f.zip`, `${gone}/f.zip`], path.join(folder(t), 'f.zip'));
  assert.strictEqual(await outcome(dl), 'done');
  assert.ok(asked > 2, 'the mirror was used'); assert.ok(fs.readFileSync(dl.savePath).equals(body));
});

test('a limit on one download leaves the rest of the overall speed to the others', async (t) => {
  const body = crypto.randomBytes(12 * MB); const url = await serve(t, body); const dir = folder(t);
  const all = new RateLimiter(MB);
  const slow = make(`${url}/a.zip`, path.join(dir, 'a.zip'), { limiter: all, taskLimiter: new RateLimiter(50 * 1024) }); slow.on('error', () => {}); slow.start();
  const fast = make(`${url}/b.zip`, path.join(dir, 'b.zip'), { limiter: all }); fast.on('error', () => {}); fast.start();
  await sleep(1500); const from = fast.received; await sleep(1500); const rate = (fast.received - from) / 1.5 / 1024;
  await Promise.all([slow.pause(), fast.pause()]);
  assert.ok(rate > 800, `${Math.round(rate)} KB/s`);
});

test('resume works on a server with a weak ETag', async (t) => {
  const body = crypto.randomBytes(6 * MB); const save = path.join(folder(t), 'w.zip');
  // As the HTTP standard says: a weak tag in If-Range never matches, so the whole file comes.
  const url = await serve(t, body, (req) => { if (/^W\//.test(req.headers['if-range'] || '')) delete req.headers.range; return false; }, { etag: 'W/"1"' });
  const first = make(`${url}/w.zip`, save); first.start(); while (first.received < 3 * MB) await sleep(5);
  await first.pause(); url.log.length = 0;
  assert.strictEqual(await outcome(make(`${url}/w.zip`, save)), 'done');
  assert.ok(url.log.reduce((n, r) => n + r.bytes, 0) < 4 * MB, 'only the missing bytes'); assert.ok(fs.readFileSync(save).equals(body));
});
