'use strict';
// tools/qc.js test checks: lcov is read right, and coverage findings follow the changed lines.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseLcov, coverageFindings, ranges } = require('../tools/qc');

test('qc tests: ranges, lcov and coverage findings', () => {
  assert.deepStrictEqual(ranges([9, 3, 4, 5]), [[3, 5], [9, 9]]);
  const cov = parseLcov('SF:src/main/a.js\nDA:1,1\nDA:2,0\nDA:3,0\nDA:5,2\nend_of_record\n');
  assert.deepStrictEqual([...cov.get('src/main/a.js')], [[1, 1], [2, 0], [3, 0], [5, 2]]);
  const files = ['src/main/a.js', 'src/main/b.js'];

  // A pull request: only its lines count; a file no test loads is one finding, not one per line.
  const pr = coverageFindings(cov, files, new Map([['src/main/a.js', new Set([2, 3, 4, 5])], ['src/main/b.js', new Set([7])]]));
  assert.deepStrictEqual([pr.hit, pr.all], [1, 3], 'line 4 is not code, so it does not count');
  assert.deepStrictEqual(pr.findings.map((f) => [f.rule, f.file, f.line, f.end]),
    [['untested', 'src/main/a.js', 2, 3], ['not-loaded', 'src/main/b.js', 7, undefined]]);

  // Nightly: a file under half covered, and a file never loaded.
  const all = coverageFindings(cov, files, null);
  assert.deepStrictEqual(all.findings.map((f) => f.rule), ['not-loaded']); // a.js runs 2 of 4 lines: not under half
  const low = coverageFindings(parseLcov('SF:src/main/a.js\nDA:1,0\nDA:2,0\nDA:3,1\n'), ['src/main/a.js'], null);
  assert.match(low.findings[0].message, /run 33 %.*untested: 1-2/);
});

test('qc failfirst: a test that passes on the old code is flagged, a real one is not, and no worktree is left', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ff-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8' });
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  const testOf = (want) => `require('node:test')('t', () => require('node:assert').ok(${want}));\n`;
  git('init', '-q');
  put('.gitignore', 'node_modules\n');
  put('node_modules/x', '');
  put('src/a.js', 'module.exports = () => 1;\n'); // the bug: it should give 2
  put('tools/qc.js', fs.readFileSync(path.join(__dirname, '..', 'tools', 'qc.js'), 'utf8'));
  git('add', '.'); git('commit', '-qm', 'base');
  const { failFirst } = require(path.join(root, 'tools', 'qc.js'));
  const base = git('rev-parse', 'HEAD').trim();

  put('src/a.js', 'module.exports = () => 2;\n');
  git('commit', '-qam', 'fix without a test');
  assert.deepStrictEqual(failFirst(base).findings.map((f) => f.rule), ['no-test']);

  put('test/a.test.js', testOf("require('../src/a')() > 0")); // true before and after the fix
  git('add', '.'); git('commit', '-qm', 'weak test');
  assert.deepStrictEqual(failFirst(base).findings.map((f) => f.rule), ['passes-on-old-code']);

  put('test/a.test.js', testOf("require('../src/a')() === 2"));
  git('commit', '-qam', 'real test');
  assert.deepStrictEqual(failFirst(base).findings, []);
  assert.strictEqual(git('worktree', 'list').trim().split('\n').length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});
