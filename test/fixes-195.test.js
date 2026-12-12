'use strict';
// 1.9.5 (issue #93): borrowed stream parts use more connections; a copy that doesn't answer gives way to the next.
const test = require('node:test');
const assert = require('node:assert');
const { PassThrough } = require('stream');
const { HlsDownload } = require('../src/main/download/hls-dl');
const { MediaRegistry } = require('../src/main/media/registry');

async function peakCopyConnections(concurrency) {
  let now = 0, peak = 0;
  const e = Object.assign(Object.create(HlsDownload.prototype), {
    concurrency, _copyBusy: 0, _stopping: false, headers: {}, timeoutMs: 5000, receivedBytes: 0, sample() {}, emitUpdate() {},
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    _openConn: async (url, { range }) => {
      now++; peak = Math.max(peak, now);
      const [a, b] = /bytes=(\d+)-(\d+)/.exec(range).slice(1).map(Number);
      const res = new PassThrough();
      setTimeout(() => { now--; res.end(Buffer.alloc(b - a + 1)); }, 40);
      return { res, status: 206, headers: { 'content-range': `bytes ${a}-${b}/${128 * 1024 * 64}` }, abort() {} };
    },
  });
  await Promise.all(Array.from({ length: 64 }, (_, i) => e.copyPiece('https://copy.example/p.ts', i * 128 * 1024)));
  return peak;
}

test('A: parts from a copy use twice the connection setting, at most 32', async () => {
  assert.strictEqual(await peakCopyConnections(8), 16);
  assert.strictEqual(await peakCopyConnections(20), 32);
});

test('B: when the copy the player tried does not answer, the next copy the page lists is offered, each tried once', async () => {
  const fetched = [];
  const list = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' + Array.from({ length: 30 }, (_, i) => `#EXTINF:10,\n${i}.ts\n`).join('') + '#EXT-X-ENDLIST\n';
  const reg = new MediaRegistry({
    fetchText: async (url) => { fetched.push(url); if (!url.includes('good')) throw new Error('timed out'); return { text: list, finalUrl: url }; },
    getSetting: (k) => ({ minMediaKB: 0, pageTitleNames: true, convertTsToMp4: true }[k]),
  });
  reg.setPageInfo(1, { url: 'https://site.example/embed', title: 'clip' });
  reg.addCopies(1, ['https://hang.example/a.m3u8', 'https://dead.example/a.m3u8', 'https://good.example/a.m3u8']);
  reg.onResponse(1, { id: 1, url: 'https://hang.example/a.m3u8', method: 'GET', statusCode: 200, resourceType: 'xhr', headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  await new Promise((r) => setTimeout(r, 50));
  const items = reg.list(1).items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(reg.get(1, items[0].id).url, 'https://good.example/a.m3u8');
  assert.deepStrictEqual(fetched, ['https://hang.example/a.m3u8', 'https://dead.example/a.m3u8', 'https://good.example/a.m3u8']);
});
