'use strict';
// 1.10.0: the Downloads page, the panel and the new tab page share one wording for a download.
const test = require('node:test');
const assert = require('node:assert');
const { fmtOf, dlState, dlFail, dlAct, dlLine } = require('../src/ui/format');

const GB = 1024 ** 3;
test('a running download: speed, connections, time left and size, in that order', () => {
  const d = { state: 'downloading', speed: 10 * 1024 ** 2, connections: 8, received: 2 * GB, size: 4 * GB };
  assert.equal(dlState(d), 'run');
  assert.equal(dlLine(d), '10.0 MB/s, 8 connections, 3m 25s left, 2.00 of 4.00 GB');
  assert.equal(dlLine(d, [], true), '10.0 MB/s, 3m 25s left, 2.00 of 4.00 GB');
});

test('sizes keep both units when they differ, and an unknown size shows what arrived', () => {
  assert.equal(fmtOf(512 * 1024 ** 2, 2 * GB), '512 MB of 2.00 GB');
  assert.equal(fmtOf(5 * 1024 ** 2, -1), '5.0 MB');
});

test('every failure says what happened and offers the action that helps', () => {
  const act = (o) => [dlFail({ state: 'error', ...o })[0], dlAct({ state: 'error', ...o })[0]];
  assert.deepEqual(act({ errorCode: 'LINK_EXPIRED', error: 'HTTP 403' }), ['The download link expired', 'refresh']);
  assert.deepEqual(act({ errorCode: 'NEEDS_FFMPEG' }), ['Joining this video needs FFmpeg', 'install']);
  assert.deepEqual(act({ error: 'HTTP 404' }), ['The file is no longer at this address', 'resume']);
  assert.deepEqual(act({ error: 'odd' }), ['odd', 'resume']);
  assert.deepEqual([dlState({ state: 'done', scan: 'threat' }), dlAct({ state: 'done', scan: 'threat' })[0]], ['fail', 'remove']);
});
