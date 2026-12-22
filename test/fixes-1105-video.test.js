'use strict';
// 1.10.5, the video engines (HLS, DASH, separate picture and sound): each case failed before its fix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { HlsDownload } = require('../src/main/download/hls-dl');
const { MergeDownload } = require('../src/main/download/merge-dl');
const { RateLimiter } = require('../src/main/download/limiter');
const { makeBox } = require('../src/main/media/mp4');

const SEG = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'mux.js', 'test', 'segments', 'test-segment.ts'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = (url, { headers = {}, range } = {}) => new Promise((resolve, reject) => {
  const req = http.get(url, { headers: { ...headers, ...(range ? { range } : {}) }, agent: false }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
  req.on('error', reject);
});
/** answer(path, req, res): a Buffer or text to send, a number to refuse with, or nothing when it answered itself. */
async function serve(t, answer) {
  const log = [];
  const server = http.createServer((req, res) => {
    log.push({ url: req.url, headers: req.headers });
    const a = answer(req.url, req, res);
    if (a === undefined) return;
    if (typeof a === 'number') { res.writeHead(a); res.end(); return; }
    res.writeHead(200, { 'content-length': Buffer.byteLength(a) }); res.end(a);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, other: `http://localhost:${server.address().port}`, log };
}
const text = async (url, { headers = {} } = {}) => { const r = await fetch(url, { headers }); if (!r.ok) { const { HttpError } = require('../src/main/net'); throw new HttpError(r.status); } return { text: await r.text(), finalUrl: url }; };
const save = (t, name = 'v.mp4') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-1105v-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, name); };
const hls = (url, savePath, o = {}) => new HlsDownload({ id: 'v', playlistUrl: url, savePath, openConn: open, fetchText: text, retries: 2, retryDelayMs: 20, patienceMs: 0, timeoutMs: 3000, concurrency: 3, ...o });
const outcome = (dl) => new Promise((r) => { dl.on('done', () => r('done')); dl.on('error', (e) => r(e)); dl.start(); });
const list = (parts, { end = true, seq = 0, extra = '' } = {}) => `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:${seq}\n${extra}${parts.map((p) => `#EXTINF:1,\n${p}\n`).join('')}${end ? '#EXT-X-ENDLIST\n' : ''}`;

test('live: a part that is gone is a gap, not the end of the recording', async (t) => {
  let n = 3;
  const s = await serve(t, (u) => (u === '/l.m3u8' ? list(Array.from({ length: n }, (_, i) => `p${i}.ts`), { end: false }) : u === '/p4.ts' ? 404 : SEG));
  const grow = setInterval(() => { if (n < 7) n++; }, 300); t.after(() => clearInterval(grow));
  const dl = hls(`${s.url}/l.m3u8`, save(t)); const end = outcome(dl);
  while (dl.doneSegments < 6) await sleep(50);
  dl.stopRecording();
  assert.strictEqual(await end, 'done');
  assert.strictEqual(dl.liveGaps, 1); assert.ok(fs.statSync(dl.savePath).size > SEG.length * 3);
});

test('live: a recording that fails, or is started again, never loses what was recorded', async (t) => {
  let broken = false;
  const s = await serve(t, (u, req, res) => { if (u === '/l.m3u8') return list(['p0.ts', 'p1.ts', 'p2.ts', 'p3.ts', 'p4.ts'], { end: false }); if (u === '/p4.ts') { broken = true; res.destroy(); return undefined; } return SEG; });
  const dl = hls(`${s.url}/l.m3u8`, save(t)); const end = await outcome(dl);
  assert.ok(broken); assert.strictEqual(end, 'done', String(end)); assert.ok(fs.statSync(dl.savePath).size > SEG.length);
  // A half-made recording left by a crash is kept under its own name.
  const again = hls(`${s.url}/l.m3u8`, save(t)); fs.writeFileSync(`${again.savePath}.part`, 'an earlier recording');
  await outcome(again);
  const kept = fs.readdirSync(path.dirname(again.savePath)).map((f) => fs.readFileSync(path.join(path.dirname(again.savePath), f))).filter((b) => b.toString() === 'an earlier recording');
  assert.strictEqual(kept.length, 1);
});

test('live: a stream that disappears ends the recording', async (t) => {
  let gone = false; const s = await serve(t, (u) => (u === '/l.m3u8' ? (gone ? 404 : list(['p0.ts', 'p1.ts', 'p2.ts'], { end: false })) : SEG));
  const dl = hls(`${s.url}/l.m3u8`, save(t), { liveGoneMs: 1500 }); const end = outcome(dl);
  while (dl.doneSegments < 3) await sleep(50);
  gone = true;
  assert.strictEqual(await Promise.race([end, sleep(9000).then(() => 'still recording')]), 'done');
});

test('parts of one big file from a server without ranges: each part once', async (t) => {
  const file = Buffer.concat([SEG, SEG, SEG, SEG]); const n = SEG.length;
  const pl = `#EXTM3U\n#EXT-X-TARGETDURATION:1\n${[0, 1, 2, 3].map((i) => `#EXTINF:1,\n#EXT-X-BYTERANGE:${n}@${i * n}\nall.ts\n`).join('')}#EXT-X-ENDLIST\n`;
  const s = await serve(t, (u) => (u === '/l.m3u8' ? pl : file));
  const dl = hls(`${s.url}/l.m3u8`, save(t, 'v.ts'), { convertTs: false });
  assert.strictEqual(await outcome(dl), 'done');
  assert.ok(fs.readFileSync(dl.savePath).equals(file), `${fs.statSync(dl.savePath).size} of ${file.length} bytes`);
});

test('a stream with a second header after a break gets both, in order', async (t) => {
  const box = (type, c) => makeBox(type, Buffer.alloc(16, c));
  const files = { '/a.mp4': box('ftyp', 1), '/b.mp4': box('ftyp', 2), '/1.m4s': box('moof', 3), '/2.m4s': box('moof', 4), '/3.m4s': box('moof', 5) };
  const pl = '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI="a.mp4"\n#EXTINF:1,\n1.m4s\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="b.mp4"\n#EXTINF:1,\n2.m4s\n#EXTINF:1,\n3.m4s\n#EXT-X-ENDLIST\n';
  const s = await serve(t, (u) => (u === '/l.m3u8' ? pl : files[u]));
  const dl = hls(`${s.url}/l.m3u8`, save(t));
  assert.strictEqual(await outcome(dl), 'done');
  assert.ok(fs.readFileSync(dl.savePath).equals(Buffer.concat([files['/a.mp4'], files['/1.m4s'], files['/b.mp4'], files['/2.m4s'], files['/3.m4s']])));
});

test('one failed first request does not end a video download', async (t) => {
  let first = true; const s = await serve(t, (u) => { if (u !== '/l.m3u8') return SEG; if (first) { first = false; return 503; } return list(['p0.ts']); });
  assert.strictEqual(await outcome(hls(`${s.url}/l.m3u8`, save(t))), 'done');
  const gone = await serve(t, () => 404); const dl = hls(`${gone.url}/l.m3u8`, save(t));
  assert.match(String(await outcome(dl)), /404/); assert.strictEqual(gone.log.length, 1, '"not found" is not asked again');
  let once = true; const d = await serve(t, () => { if (once) { once = false; return 503; } return 404; });
  await outcome(new MergeDownload({ id: 'm', savePath: save(t), source: { type: 'dash', url: `${d.url}/m.mpd` }, openConn: open, fetchText: text, retries: 2, retryDelayMs: 20 }));
  assert.strictEqual(d.log.length, 2);
});

test('sign-in data goes only to the host it is for, not to the hosts a playlist names', async (t) => {
  const s = await serve(t, (u) => (u === '/l.m3u8' ? list(['p0.ts', `${s.other}/p1.ts`]) : SEG));
  const headers = { Cookie: 'session=secret', Authorization: 'Bearer secret', 'X-Token': 'secret', Referer: 'https://page.example/' };
  assert.strictEqual(await outcome(hls(`${s.url}/l.m3u8`, save(t), { headers })), 'done');
  const of = (u) => s.log.find((r) => r.url === u).headers;
  assert.strictEqual(of('/p0.ts').cookie, 'session=secret');
  assert.deepStrictEqual([of('/p1.ts').cookie, of('/p1.ts').authorization, of('/p1.ts')['x-token']], [undefined, undefined, undefined]);
  assert.strictEqual(of('/p1.ts').referer, 'https://page.example/', 'the page it came from is no secret');
  // The engine for separate picture and sound.
  const m = await serve(t, (u) => (u === '/m.mpd' ? `<MPD type="static" mediaPresentationDuration="PT1S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1"><BaseURL>${m.other}/v.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>` : 404));
  await outcome(new MergeDownload({ id: 'm', savePath: save(t), source: { type: 'dash', url: `${m.url}/m.mpd` }, headers, openConn: open, fetchText: text, retries: 0 }));
  assert.strictEqual(m.log.find((r) => r.url === '/m.mpd').headers.cookie, 'session=secret');
  assert.strictEqual(m.log.find((r) => r.url === '/v.mp4').headers.cookie, undefined);
});

test('a low speed limit is not a stalled connection', async (t) => {
  const s = await serve(t, (u) => (u === '/l.m3u8' ? list(Array.from({ length: 6 }, (_, i) => `p${i}.ts`)) : SEG));
  const dl = hls(`${s.url}/l.m3u8`, save(t), { limiter: new RateLimiter(SEG.length), timeoutMs: 700, retries: 0, concurrency: 6 });
  assert.strictEqual(String(await outcome(dl)), 'done');
});

test('sound alone is not saved as .mp4', async (t) => {
  const aac = Buffer.concat(Array.from({ length: 40 }, () => Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
  const s = await serve(t, (u) => (u === '/l.m3u8' ? list(['a.aac']) : aac));
  const dl = hls(`${s.url}/l.m3u8`, save(t)); const names = []; dl.on('renamed', (p) => names.push(path.extname(p)));
  assert.strictEqual(await outcome(dl), 'done');
  assert.strictEqual(path.extname(dl.savePath), '.aac'); assert.deepStrictEqual(names, ['.aac']);
});

test('cancelled while picture and sound are joined: no file, no "ready"', async (t) => {
  const body = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(5000)]);
  const s = await serve(t, (u, req, res) => { const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || 'bytes=0-'); const b = body.subarray(Number(m[1]), m[2] ? Number(m[2]) + 1 : undefined); res.writeHead(206, { 'content-range': `bytes ${m[1]}-${Number(m[1]) + b.length - 1}/${body.length}`, 'content-length': b.length }); res.end(b); });
  let joining; const started = new Promise((r) => { joining = r; });
  const ffmpeg = { available: () => true, merge: async (v, a, out) => { joining(); await sleep(400); fs.writeFileSync(out, 'joined'); } };
  const dl = new MergeDownload({ id: 'm', savePath: save(t), source: { type: 'direct', tracks: [{ kind: 'video', url: `${s.url}/v` }, { kind: 'audio', url: `${s.url}/a` }] }, openConn: open, ffmpeg, retries: 0 });
  const seen = []; for (const e of ['done', 'renamed', 'error']) dl.on(e, () => seen.push(e));
  dl.start(); await started; await dl.cancel(); await sleep(700);
  assert.deepStrictEqual(seen, []); assert.deepStrictEqual(fs.readdirSync(path.dirname(dl.savePath)), []);
});

test('live: a recording that got nothing is an error, not an empty file', async (t) => {
  const s = await serve(t, (u) => (u === '/l.m3u8' ? list(['p0.ts', 'p1.ts'], { end: false }) : 403));
  const dl = hls(`${s.url}/l.m3u8`, save(t)); const end = outcome(dl);
  while (dl.liveGaps < 2) await sleep(50);
  dl.stopRecording();
  assert.match(String(await end), /403/); assert.ok(!fs.existsSync(dl.savePath));
});

test('live DASH: starting again keeps the recording a crash left; a failed join leaves no half file', async (t) => {
  const dl = new MergeDownload({ id: 'm', source: { type: 'dash' }, savePath: save(t), ffmpeg: { available: () => true, merge: async (_v, _a, out) => { fs.writeFileSync(out, 'half'); throw new Error('no'); } } });
  dl.live = true; dl.writeOut = async () => {}; dl.saveMeta = () => {}; dl.fetchPart = async () => Buffer.alloc(8);
  const dir = path.dirname(dl.savePath);
  Object.assign(dl, { tracks: [{ kind: 'video', ready: new Map([[0, Buffer.alloc(8)]]) }, { kind: 'audio', ready: new Map([[0, Buffer.alloc(8)]]) }], writeTrack: async () => {} });
  fs.writeFileSync(`${dl.savePath}.video.part`, 'an earlier picture');
  await dl.prepareFiles();
  assert.ok(fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f)).toString() === 'an earlier picture'));
  await assert.rejects(dl.finishFiles(), /no/);
  assert.ok(!fs.existsSync(dl.savePath));
});
