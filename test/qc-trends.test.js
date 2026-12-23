'use strict';
// tools/qc-trends.js: only a lasting, noticeable slowdown is a finding; unstable tests are counted per system.
const test = require('node:test');
const assert = require('node:assert');
const { medians, notMeasured, trendFindings, flakyFindings } = require('../tools/qc-trends');

const run = (old, ms) => ({ old, numbers: { 'capped-100m.ms': [6000, ms] } });

test('trends: worse twice in a row against the same release is a finding, one bad night is not', () => {
  const rules = (...h) => trendFindings(h).map((f) => f.rule);
  assert.deepStrictEqual(rules(run('v1', 7000), run('v1', 7100)), ['capped-100m.ms']);
  assert.deepStrictEqual(rules(run('v1', 6000), run('v1', 7100)), []);
  assert.deepStrictEqual(rules(run('v1', 7100)), []);
  assert.deepStrictEqual(rules(run('v1', 7100), run('v2', 7100)), [], 'another release: start again');
  assert.deepStrictEqual(rules(run('v1', 6500), run('v1', 6500)), [], 'under 10 %');
});

test('trends: medians leave out a number one side lacks', () => {
  const r = (ms) => ({ 'small-256k': { ms }, uiperf: {} });
  assert.deepStrictEqual(medians([r(1), r(3), r(90)], [r(4), r(5), r(6)]), { 'small-256k.ms': [3, 5] });
  assert.deepStrictEqual(medians([r(1), r(3)], [r(9), r(1), r(5), r(4)]), { 'small-256k.ms': [2, 4.5] }, 'an even number of rounds: the mean of the middle two');
  const all = notMeasured([r(1)]); assert.ok(!all.includes('small-256k.ms') && all.length > 5); assert.ok(notMeasured([r(undefined)]).includes('small-256k.ms'), 'only the new version counts: the last release can\'t know a new benchmark');
});

test('trends: a test that needed a second try twice is unstable; one that always fails is broken, not unstable', () => {
  const night = (a, b) => ({ os: 'Linux', tests: [{ name: 'a', state: a }, { name: 'b', state: b }] });
  assert.deepStrictEqual(flakyFindings([night('flaky', 'failed'), night('ok', 'failed'), night('failed', 'failed')]).map((f) => f.file), ['tools/selftest-a.js']);
  const good = Array.from({ length: 20 }, () => night('ok', 'ok'));
  assert.deepStrictEqual(flakyFindings([night('flaky', 'ok'), night('failed', 'ok'), ...good]), [], 'fixed two weeks ago');
});
