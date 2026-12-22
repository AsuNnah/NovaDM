'use strict';
// download/limiter.js: the speed limit. The clock is made up, so every number is exact.
const test = require('node:test');
const assert = require('node:assert');
const { RateLimiter, allow } = require('../src/main/download/limiter');

/** Runs the clock and keeps what each take() was given. */
function setup(t, rate) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const l = new RateLimiter(rate); const got = [];
  const take = (n) => { l.take(n).then((v) => got.push(v)); };
  const pass = async (ms) => { t.mock.timers.tick(ms); await Promise.resolve(); await Promise.resolve(); return got.splice(0); };
  return { l, take, pass };
}

test('no limit: everything at once, nobody waits', async () => {
  assert.equal(await new RateLimiter().take(5e9), 5e9);
  assert.equal(await allow(null, null, 7), 7);
});

test('a limit gives one second\'s worth at first and then its rate, in the order asked', async (t) => {
  const { take, pass } = setup(t, 1000);
  take(600); take(600); take(100);
  assert.deepStrictEqual(await pass(0), [600, 400], 'the second gets what is left');
  assert.deepStrictEqual(await pass(49), []);
  assert.deepStrictEqual(await pass(1), [50]);
  assert.deepStrictEqual(await pass(100), []);
  take(1000); assert.deepStrictEqual(await pass(0), [100], 'what was not used is there for the next');
});

test('time without downloads is not saved up beyond one second', async (t) => {
  const { take, pass } = setup(t, 1000);
  take(1000); await pass(0); await pass(60000);
  take(5000); assert.deepStrictEqual(await pass(0), [1000]);
});

test('over ten seconds a waiting download gets the rate, no more and hardly less', async (t) => {
  const { take, pass } = setup(t, 100000);
  take(100000); await pass(0);
  let sum = 0; take(16384);
  for (let i = 0; i < 1000; i++) for (const n of await pass(10)) { sum += n; take(16384); }
  assert.ok(sum > 950000 && sum <= 1000000, `${sum}`);
});

test('changing the limit works at once; taking it off lets everyone go', async (t) => {
  const { l, take, pass } = setup(t, 10);
  take(10); take(500); take(0); await pass(0);
  l.setRate(1000); assert.deepStrictEqual(await pass(50), [50]); assert.deepStrictEqual(await pass(50), [1], 'asking for nothing still gets an answer');
  take(1000); take(1000); await pass(0);
  l.setRate(undefined); assert.deepStrictEqual(await pass(0), [1000]);
  assert.deepStrictEqual([l.rate, l.timer, l.waiters.length], [0, null, 0]);
  l.setRate(-5); assert.equal(l.rate, 0);
});

test('a download\'s own limit comes first, and what the overall limit refuses is given back to it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const own = new RateLimiter(100); const all = new RateLimiter(30);
  assert.equal(await allow(own, all, 1000), 30);
  assert.deepStrictEqual([own.tokens, all.tokens], [70, 0]);
  assert.equal(await allow(own, null, 1000), 70);
});
