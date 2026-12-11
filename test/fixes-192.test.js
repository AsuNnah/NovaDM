'use strict';
// 1.9.2: fixes from the owner's reports of 2026-12-08..10.
const test = require('node:test');
const assert = require('node:assert');
const { PassThrough } = require('stream');

// A stream part the server refuses on NovaDM's own (direct) connection but serves on the browser's.
function fakeTransport(log) {
  return {
    useDirect: () => true, mode: () => 'direct',
    open: async (url, { direct }) => {
      log.push(direct ? 'direct' : 'browser');
      const res = new PassThrough();
      if (direct) return { res, status: 404, headers: {}, transport: 'direct', abort() {} };
      setImmediate(() => res.end(Buffer.from('part')));
      return { res, status: 200, headers: {}, transport: 'browser', abort() {} };
    },
  };
}

test('R10: a stream part refused on NovaDM\'s own connection is fetched through the browser, and the rest of the download stays there', async () => {
  const { HlsDownload } = require('../src/main/download/hls-dl');
  const { MergeDownload } = require('../src/main/download/merge-dl');
  for (const [name, Engine, call] of [
    ['hls', HlsDownload, (e) => e.getBytes('https://cdn.example/seg8.ts')],
    ['merge', MergeDownload, (e) => e.getBytes('https://cdn.example/seg8.m4s', null, false, null)],
  ]) {
    const log = [];
    const e = Object.assign(Object.create(Engine.prototype), { transport: fakeTransport(log), headers: {}, timeoutMs: 5000, httpMajor: 1, target: 8, concurrency: 8,
      receivedBytes: 0, sample() {}, emitUpdate() {}, _stopping: false });
    assert.strictEqual(String(await call(e)), 'part', name);
    assert.deepStrictEqual(log, ['direct', 'browser'], name + ': refused once, then the browser');
    await call(e);
    assert.deepStrictEqual(log, ['direct', 'browser', 'browser'], name + ': no more direct tries');
  }
});

test('R10 review: after moving to the browser, an HTTP/1.1 download asks for at most 6 parts at once', () => {
  const { HlsDownload } = require('../src/main/download/hls-dl');
  const e = Object.assign(Object.create(HlsDownload.prototype), { transport: fakeTransport([]), concurrency: 16, httpMajor: 1, segments: [{ url: 'https://cdn.example/1.ts' }], _nextFetch: 0 });
  assert.strictEqual(e.maxTarget(), 16);
  e._browserOnly = true;
  assert.strictEqual(e.maxTarget(), 6);
});
