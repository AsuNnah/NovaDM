'use strict';
// tools/qc-issues.js: one issue per check and file, for clean-up and tests one per check; known ones updated, gone ones closed, at most MAX new ones.
const test = require('node:test');
const assert = require('node:assert');
const { issuesFor, plan, keyOf, complete, closable, weak } = require('../tools/qc-issues');

const f = (check, file, line, severity = 'low') => ({ check, rule: 'r', file, line, message: 'm', severity });
const opts = { repo: 'o/r', commit: 'abcdef1234' };

test('qc-issues: groups by check and file, links the lines, carries the key', () => {
  const w = issuesFor([f('screens', 'a.js', 9), f('screens', 'a.js', 2, 'medium'), f('wording', 'a.js', 1)], opts);
  assert.deepStrictEqual(w.map((x) => [x.key, x.count, x.severity]), [['screens:a.js', 2, 'medium'], ['wording:a.js', 1, 'low']]);
  assert.strictEqual(keyOf(w[0].body), 'screens:a.js');
  assert.ok(w[0].body.indexOf('#L2') < w[0].body.indexOf('#L9'), 'lines in order');
  assert.match(w[0].body, /blob\/abcdef1234\/a\.js#L2/);
});

test('qc-issues: plan creates new, updates changed, leaves same, closes gone, caps new ones', () => {
  const now = issuesFor([f('screens', 'a.js', 1), f('screens', 'b.js', 1), f('screens', 'c.js', 1, 'medium'), f('screens', 'd.js', 1)], opts);
  const old = issuesFor([f('screens', 'a.js', 1), f('screens', 'b.js', 5), f('screens', 'gone.js', 1)], { ...opts, commit: '9999999aaa' });
  const open = old.map((w, i) => ({ number: i + 1, body: w.body }));
  const p = plan(now, open, 1);
  assert.deepStrictEqual(p.create.map((w) => w.key), ['screens:c.js'], 'medium first, then the cap');
  assert.deepStrictEqual(p.update.map((w) => w.number), [2], 'a.js only changed its commit: no edit');
  assert.deepStrictEqual(p.close.map((i) => i.number), [3]);
  assert.match(p.summary.body, /1 more problem group/);
  assert.match(p.summary.body, /d\.js/);
  assert.strictEqual(plan(now, open, 20).summary.body, null);
});

test('qc-issues: an issue left out for personal data is not closed as fixed', () => {
  const all = issuesFor([f('screens', 'a.js', 1), f('screens', 'b.js', 1)], opts);
  const open = all.map((w, i) => ({ number: i + 1, body: w.body }));
  const sendable = all.filter((w) => w.key !== 'screens:b.js'); // b.js's text matched check-private
  assert.deepStrictEqual(plan(sendable, open, 20, all).close, []);
});

test('qc-issues: clean-up and test findings: one issue per kind, listing its files', () => {
  const w = issuesFor([f('lint', 'a.js', 1), f('lint', 'b.js', 9), f('lint', 'b.js', 2, 'medium'), { ...f('unused', 'a.js', 1), message: ['someone', 'mail.test'].join('@') }], opts);
  assert.deepStrictEqual(w.map((x) => [x.key, x.title, x.count, x.severity]), [['lint', 'Lint findings (2 files)', 3, 'medium'], ['unused', 'Unused code (1 file)', 1, 'low']]);
  assert.match(w[0].body, /\*\*Files:\*\* `b\.js` \(2\), `a\.js` \(1\)/);
  assert.match(w[0].body, /b\.js L2\][\s\S]*b\.js L9\][\s\S]*a\.js L1\]/);
  assert.doesNotMatch(w[1].body, /someone/, 'one private text does not hold back the whole list');
});

test('qc-issues: a run closes only issues of the checks it ran, and old one-file issues of a kind', () => {
  const coverage = closable({ checks: ['coverage'] });
  assert.deepStrictEqual(['coverage', 'coverage:a.js', 'mutation', 'mutation:a.js'].map(coverage), [true, true, false, false]);
  const part = closable({ checks: ['mutation'], files: ['a.js'], missing: ['b.js'] });
  assert.deepStrictEqual(['mutation', 'mutation:b.js', 'coverage'].map(part), [false, true, false], 'b.js was not checked to the end');
  assert.strictEqual(closable({ checks: ['mutation'], files: ['a.js'] })('mutation'), true);
  assert.deepStrictEqual(['screens:tools/qc.js', 'screens:gone.js'].map(closable({ checks: ['screens'], files: ['a.js'] })), [false, true]);
  const [w] = issuesFor([f('mutation', 'a.js', 1)], { ...opts, group: 'tests', missing: ['b.js'] });
  assert.match(w.body, /Not checked to the end this time.*`b\.js`/);
});

test('qc-issues: a file counts as checked only when all its pieces reported', () => {
  assert.deepStrictEqual(complete(['a.js:1-150', 'b.js:1-150', 'b.js:151-200'], ['a.js:1-150', 'a.js:151-300', 'b.js:1-150', 'b.js:151-200']), ['b.js']);
});

test('qc-issues: a long list fits in an issue (GitHub takes 65,536 characters)', () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ ...f('mutation', 'src/main/download/manager.js', i + 1), message: 'x'.repeat(200) }));
  const [w] = issuesFor(many, { ...opts, group: 'tests' });
  assert.ok(w.body.length < 60000, `${w.body.length} characters`);
  assert.match(w.body, /and 2\d\d\d more/);
  const [files] = issuesFor(many.map((x, i) => ({ ...x, file: `src/main/download/file-${i % 400}.js` })), { ...opts, group: 'tests' });
  assert.ok(files.body.length < 65000, `${files.body.length} characters`);
});

test('qc-issues: a fuzz issue is one per parser and keeps its first input', () => {
  const fz = (rule, message) => ({ ...f('fuzz', 'src/main/media/hls.js', 1), rule, message });
  const o = { ...opts, group: 'hostile' };
  const open = issuesFor([fz('hls', 'input one')], o).map((w) => ({ number: 1, body: w.body }));
  const p = plan(issuesFor([fz('picture', 'x'), fz('hls', 'input two')], o), open);
  assert.deepStrictEqual([p.create.map((w) => w.key), p.update], [['fuzz-picture:src/main/media/hls.js'], []]);
});

test('weak tests: a file is listed below 80 % caught, counted over all its pieces', () => {
  assert.deepStrictEqual(weak([{ 'a.js': [10, 10] }, { 'a.js': [6, 10], 'b.js': [79, 100] }, { 'c.js': [0, 0], 'd.js': [7, 10] }, { 'd.js': [1, 1] }]), ['b.js', 'd.js']);
});
