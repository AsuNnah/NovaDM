'use strict';
// 1.9.4: a stream whose host lost some parts for good is completed from another copy the page lists.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HlsDownload } = require('../src/main/download/hls-dl');
const { unpack, streamsIn } = require('../src/main/media/page-streams');
const { MediaRegistry } = require('../src/main/media/registry');

const SEG = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'mux.js', 'test', 'segments', 'test-segment.ts'));
const SEG2 = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'mux.js', 'test', 'segments', 'test-stuffed-pes.ts'));
const PIXEL = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000049454e44ae426082', 'hex');

function open(url, { range } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: range ? { range } : {} }, (res) => resolve({ req, res, finalUrl: url, status: res.statusCode, headers: res.headers, abort: () => req.destroy() }));
    req.on('error', reject);
  });
}

/** A 6-part video at /a (parts overridden by `bad`) and a copy at /b. Returns the output bytes, or throws the download's error. */
async function run(t, bad, { copies = ['/b/master.m3u8'], other = SEG, durations = 5, master = true, ranges = true } = {}) {
  const hits = [], pieces = [];
  const list = (d, dur) => '#EXTM3U\n#EXT-X-TARGETDURATION:5\n' + Array.from({ length: 6 }, (_, i) => `#EXTINF:${dur},\n/${d}/${i}.ts\n`).join('') + '#EXT-X-ENDLIST\n';
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const m = /^\/(a|b)\/(\d)\.ts$/.exec(req.url);
    let body = null;
    if (req.url === '/a/index.m3u8') body = list('a', 5);
    else if (req.url === '/b/master.m3u8') body = master ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n/b/index.m3u8\n' : list('b', durations);
    else if (req.url === '/b/index.m3u8') body = list('b', durations);
    else if (m && m[1] === 'a') body = Number(m[2]) in bad ? bad[m[2]] : SEG;
    else if (m) body = other;
    if (!body) { res.writeHead(404); return res.end(); }
    const g = ranges && /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (g) {
      const part = body.subarray(Number(g[1]), Number(g[2]) + 1);
      pieces.push(part.length);
      res.writeHead(206, { 'content-range': `bytes ${g[1]}-${Number(g[1]) + part.length - 1}/${body.length}`, 'content-length': part.length });
      return res.end(part);
    }
    res.writeHead(200, { 'content-length': Buffer.byteLength(body) }); res.end(body);
  });
  const base = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const savePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-194-')), 'out.mp4');
  const dl = new HlsDownload({
    id: 'x', savePath, playlistUrl: base + '/a/index.m3u8', copies: copies.map((c) => base + c), pageUrl: base + '/page.html', openConn: open, concurrency: 3, retries: 1, retryDelayMs: 5, patienceMs: 0,
    fetchText: async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return { text: await r.text(), finalUrl: u }; },
  });
  await new Promise((res, rej) => { dl.on('done', res); dl.on('error', rej); dl.start(); });
  return { out: fs.readFileSync(savePath), hits, pieces };
}

test('parts that are gone (404) or only a placeholder picture come from the other copy; the file equals a complete one', async (t) => {
  const whole = await run(t, {}, { copies: [] });
  const mended = await run(t, { 0: null, 3: null, 4: PIXEL });
  assert.ok(mended.out.equals(whole.out), 'same bytes as a download with nothing missing');
  assert.ok(mended.pieces.length > 4 && Math.max(...mended.pieces) === 128 * 1024, 'the copy is read in pieces');
  assert.ok((await run(t, { 3: null }, { ranges: false })).out.equals(whole.out), 'a server without ranges sends the part whole');
  assert.deepStrictEqual([...new Set(mended.hits.filter((u) => /^\/b\/\d/.test(u)))].sort(), ['/b/0.ts', '/b/1.ts', '/b/3.ts', '/b/4.ts', '/b/5.ts'], 'only the missing parts, and one to compare near the start and one near the middle');
});

test('a copy that is not the same video is never mixed in: the download stops as before', async (t) => {
  await assert.rejects(run(t, { 3: null }, { other: SEG2 }), /404/, 'other content');
  await assert.rejects(run(t, { 3: null }, { durations: 4 }), /404/, 'other part lengths');
  await assert.rejects(run(t, { 3: null }, { copies: [] }), /404/, 'no copy listed');
  await assert.rejects(run(t, { 3: null }, { copies: ['/gone.m3u8'] }), /404/, 'copy unreachable');
});

test('a complete download never asks for the copy', async (t) => {
  const r = await run(t, {});
  assert.ok(!r.hits.some((u) => u.startsWith('/b/')));
});

const PACKED = String.raw`eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\b'+c.toString(a)+'\\b','g'),k[c]);return p}('0 1={"2":"3://4.5/6/7.8?9=b","a":"/c/7.8","d":"3://e.5/f/7.g"};h(\'i\')',36,19,'var|links|s2|https|one|example|v|master|m3u8|t|s4|x|stream|s3|two|w|txt|play|it'.split('|'),0,{}))`;

test('streamsIn reads the copies out of a packed or plain player script, without running it', () => {
  assert.match(unpack(PACKED), /^var links=/);
  assert.deepStrictEqual(streamsIn(PACKED, 'https://player.example/e/1'), ['https://one.example/v/master.m3u8?t=x', 'https://player.example/stream/master.m3u8', 'https://two.example/w/master.txt']);
  assert.deepStrictEqual(streamsIn(String.raw`s=[{file:"https:\/\/a.example\/1.m3u8"},{file:"https:\/\/b.example\/1.m3u8"}]`, 'https://p.example/'), ['https://a.example/1.m3u8', 'https://b.example/1.m3u8']);
  assert.deepStrictEqual(streamsIn('file:"/only.m3u8"', 'https://p.example/'), [], 'one address is no copy');
  assert.deepStrictEqual(streamsIn(Array.from({ length: 9 }, (_, i) => `"/v${i}.m3u8"`).join(), 'https://p.example/'), [], 'a list of different videos');
  assert.deepStrictEqual(streamsIn(undefined, undefined), []);
});

test('copiesOf gives the other addresses of the same script, for the master or a quality of it, and forgets them with the page', () => {
  const m = new MediaRegistry({ fetchText: async () => ({ text: '' }) });
  m.addCopies(1, ['https://p.example/a.m3u8', 'https://q.example/a.m3u8']);
  assert.deepStrictEqual(m.copiesOf(1, { url: 'https://p.example/a.m3u8', variants: [] }), ['https://q.example/a.m3u8']);
  assert.deepStrictEqual(m.copiesOf(1, { url: 'https://x.example/', variants: [{ url: 'https://q.example/a.m3u8' }] }), ['https://p.example/a.m3u8']);
  assert.deepStrictEqual(m.copiesOf(1, { url: 'https://x.example/other.m3u8', variants: [] }), []);
  m.resetTab(1, 'https://next.example/');
  assert.deepStrictEqual(m.copiesOf(1, { url: 'https://p.example/a.m3u8', variants: [] }), []);
});

test('review: copies a public page lists on this PC or the home network are never fetched', async () => {
  const { HlsDownload } = require('../src/main/download/hls-dl');
  const asked = [];
  const dl = Object.assign(Object.create(HlsDownload.prototype), {
    copyUrls: ['http://127.0.0.1:631/a.m3u8', 'http://192.168.1.1/b.m3u8', 'file:///etc/c.m3u8'], pageUrl: 'https://videos.example/watch',
    segments: [{ url: 'x', duration: 10 }], height: 0, _stopping: false,
    fetchText: async (u) => { asked.push(u); throw new Error('no'); },
  });
  assert.deepStrictEqual(await dl.loadCopies(), []);
  assert.deepStrictEqual(asked, []);
});

test('review: a copy that answers a part with nothing is not the same video', async () => {
  const { HlsDownload } = require('../src/main/download/hls-dl');
  const dl = Object.assign(Object.create(HlsDownload.prototype), {
    segments: [{ url: 'mine' }], _stopping: false,
    getBytes: async () => Buffer.alloc(9000, 7), copyPiece: async () => ({ data: Buffer.alloc(0), total: 0 }),
  });
  assert.strictEqual(await dl.sameVideo([{ url: 'theirs' }]), false);
});
