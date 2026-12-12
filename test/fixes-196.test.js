'use strict';
// 1.9.6: download-engine techniques from Mister Download Manager, checked on the bench's local server (byte-exact).
const test = require('node:test');
const assert = require('node:assert');
const { SCENARIOS, once } = require('../tools/bench-http');
const MB = 1024 * 1024;

test('a connection that keeps getting cut goes on from the byte reached at once (old engine: about 4x slower)', async () => {
  SCENARIOS['t-drops'] = { size: 16 * MB, rate: 4 * MB, dropEvery: 2, dropAfter: 512 * 1024 };
  const r = await once('t-drops', 8);
  assert.ok(r.ms < 4000, `took ${Math.round(r.ms)} ms`);
});

test('a crawling connection reconnects for the rest of its part, and the file stays exact', async () => {
  // Every 3rd request crawls at 32 KB/s: its 4 MB part would take over 2 minutes.
  SCENARIOS['t-slow'] = { size: 32 * MB, rate: 2 * MB, slowEvery: 3, slowRate: 32 * 1024 };
  const r = await once('t-slow', 8);
  assert.ok(r.ms < 12000, `took ${Math.round(r.ms)} ms`);
});

test('review: on one line shared by all connections, no connection is cut as slow', async () => {
  SCENARIOS['t-shared'] = { size: 64 * MB, totalRate: 8 * MB, latency: 300 }; // the first connection runs alone for a round trip
  const r = await once('t-shared', 8);
  assert.ok(r.requests <= 9, `${r.requests} requests: connections were cut`);
});
