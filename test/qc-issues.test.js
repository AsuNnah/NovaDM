'use strict';
// tools/qc-issues.js: one issue per check and file; known ones updated, gone ones closed, at most MAX new ones.
const test = require('node:test');
const assert = require('node:assert');
const { issuesFor, plan, keyOf, complete } = require('../tools/qc-issues');

const f = (check, file, line, severity = 'low') => ({ check, rule: 'r', file, line, message: 'm', severity });
const opts = { repo: 'o/r', commit: 'abcdef1234' };

test('qc-issues: groups by check and file, links the lines, carries the key', () => {
  const w = issuesFor([f('lint', 'a.js', 9), f('lint', 'a.js', 2, 'medium'), f('unused', 'a.js', 1)], opts);
  assert.deepStrictEqual(w.map((x) => [x.key, x.count, x.severity]), [['lint:a.js', 2, 'medium'], ['unused:a.js', 1, 'low']]);
  assert.strictEqual(keyOf(w[0].body), 'lint:a.js');
  assert.ok(w[0].body.indexOf('#L2') < w[0].body.indexOf('#L9'), 'lines in order');
  assert.match(w[0].body, /blob\/abcdef1234\/a\.js#L2/);
});

test('qc-issues: plan creates new, updates changed, leaves same, closes gone, caps new ones', () => {
  const now = issuesFor([f('lint', 'a.js', 1), f('lint', 'b.js', 1), f('lint', 'c.js', 1, 'medium'), f('lint', 'd.js', 1)], opts);
  const old = issuesFor([f('lint', 'a.js', 1), f('lint', 'b.js', 5), f('lint', 'gone.js', 1)], { ...opts, commit: '9999999aaa' });
  const open = old.map((w, i) => ({ number: i + 1, body: w.body }));
  const p = plan(now, open, 1);
  assert.deepStrictEqual(p.create.map((w) => w.key), ['lint:c.js'], 'medium first, then the cap');
  assert.deepStrictEqual(p.update.map((w) => w.number), [2], 'a.js only changed its commit: no edit');
  assert.deepStrictEqual(p.close.map((i) => i.number), [3]);
  assert.match(p.summary.body, /1 more problem group/);
  assert.match(p.summary.body, /d\.js/);
  assert.strictEqual(plan(now, open, 20).summary.body, null);
});

test('qc-issues: an issue left out for personal data is not closed as fixed', () => {
  const all = issuesFor([f('lint', 'a.js', 1), f('lint', 'b.js', 1)], opts);
  const open = all.map((w, i) => ({ number: i + 1, body: w.body }));
  const sendable = all.filter((w) => w.key !== 'lint:b.js'); // b.js's text matched check-private
  assert.deepStrictEqual(plan(sendable, open, 20, all).close, []);
});

test('qc-issues: a run closes only issues of the checks it ran', () => {
  const open = [
    ...issuesFor([f('coverage', 'a.js', 1)], { ...opts, group: 'tests' }),
    ...issuesFor([f('mutation', 'b.js', 1)], { ...opts, group: 'tests' }),
  ].map((w, i) => ({ number: i + 1, body: w.body }));
  const coverageOnly = (k) => k.startsWith('coverage:');
  assert.deepStrictEqual(plan([], open, 20, [], coverageOnly, 'summary:coverage').close.map((i) => i.number), [1]);
  const onlyA = (k) => k === 'mutation:a.js'; // b.js's mutation job failed: its issue stays open
  assert.deepStrictEqual(plan([], open, 20, [], onlyA).close.map((i) => i.number), []);
});

test('qc-issues: a file counts as checked only when all its pieces reported', () => {
  assert.deepStrictEqual(complete(['a.js:1-150', 'b.js:1-150', 'b.js:151-200'], ['a.js:1-150', 'a.js:151-300', 'b.js:1-150', 'b.js:151-200']), ['b.js']);
});

test('qc-issues: a long list fits in an issue (GitHub takes 65,536 characters)', () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ ...f('mutation', 'src/main/download/manager.js', i + 1), message: 'x'.repeat(200) }));
  const [w] = issuesFor(many, { ...opts, group: 'tests' });
  assert.ok(w.body.length < 60000, `${w.body.length} characters`);
  assert.match(w.body, /and 2\d\d\d more/);
});

test('qc-issues: a fuzz issue is one per parser and keeps its first input', () => {
  const fz = (rule, message) => ({ ...f('fuzz', 'src/main/media/hls.js', 1), rule, message });
  const o = { ...opts, group: 'hostile' };
  const open = issuesFor([fz('hls', 'input one')], o).map((w) => ({ number: 1, body: w.body }));
  const p = plan(issuesFor([fz('picture', 'x'), fz('hls', 'input two')], o), open);
  assert.deepStrictEqual([p.create.map((w) => w.key), p.update], [['fuzz-picture:src/main/media/hls.js'], []]);
});
