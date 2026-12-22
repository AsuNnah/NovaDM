'use strict';
// tools/qc.js on a pull request: only findings on lines the change adds are shown.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

test('qc: changedLines lists added lines; touches matches them and copied blocks on either side', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-qc-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'a.js'), 'one\ntwo\nthree\nfour\n');
  git('add', '.'); git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(root, 'a.js'), 'one\nTWO\nthree\nfour\nfive\n');
  fs.writeFileSync(path.join(root, 'b.js'), 'new\n');
  fs.writeFileSync(path.join(root, 'with space.js'), 'x\n');
  fs.writeFileSync(path.join(root, '\u00fc.js'), 'x\n');
  fs.writeFileSync(path.join(root, 'c.js'), '++ x\ny\n'); // an added line "++ x" shows as "+++ x" in the diff
  git('add', '.'); git('commit', '-qm', 'change');
  // qc.js runs git in the repository it lives in: run it from a copy placed in the throwaway one.
  fs.mkdirSync(path.join(root, 'tools'));
  fs.copyFileSync(path.join(__dirname, '..', 'tools', 'qc.js'), path.join(root, 'tools', 'qc.js'));
  const { changedLines, touches } = require(path.join(root, 'tools', 'qc.js'));
  const changed = changedLines('HEAD~1');
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepStrictEqual([...changed.get('a.js')], [2, 5]);
  assert.deepStrictEqual([...changed.get('b.js')], [1]);
  assert.deepStrictEqual([...(changed.get('with space.js') || [])], [1], 'a name with a space');
  assert.deepStrictEqual([...(changed.get('\u00fc.js') || [])], [1], 'a non-ASCII name');
  assert.deepStrictEqual([...(changed.get('c.js') || [])], [1, 2], 'a line that looks like a file header');
  assert.ok(touches({ file: 'a.js', line: 2 }, changed));
  assert.ok(!touches({ file: 'a.js', line: 3 }, changed), 'an old line is not shown');
  assert.ok(touches({ file: 'a.js', line: 3, end: 5 }, changed), 'a block that reaches a new line is shown');
  assert.ok(touches({ file: 'c.js', line: 9, other: { file: 'a.js', line: 4, end: 5 } }, changed), 'a copy of new code is shown');
  assert.ok(!touches({ file: 'd.js', line: 1 }, changed));
});

test('qc: a file name with commas or colons stays one property of the warning', () => {
  const { annotation } = require('../tools/qc');
  const line = annotation({ check: 'lint', rule: 'r', file: 'x,title=pwn.js', line: 3, message: 'a::b\nc' });
  assert.strictEqual(line, '::warning file=x%2Ctitle=pwn.js,line=3,title=QC lint/r::a::b%0Ac');
  assert.strictEqual(annotation({ check: 'slop', rule: 'placeholder', file: 'a::b.js', line: 1, message: 'm' }),
    '::warning file=a%3A%3Ab.js,line=1,title=QC slop/placeholder::m');
});

test('qc: an export used as a member of its module is used', () => {
  const { usedAsMember } = require('../tools/qc');
  const texts = { 'src/net.js': 'module.exports = { probe, lost };', 'src/a.js': "const net = require('./net');\nnet.probe(1);", 'src/b.js': "const net = require('net');\nconst x = require('./net');\nnet.lost(); fetch('https://api.lost.dev');" };
  assert.deepStrictEqual(['probe', 'lost'].map((n) => usedAsMember('src/net.js', n, texts)), [true, false]);
});

test('qc: a test that fails now and then is named, with its error', () => {
  const { failedTests } = require('../tools/qc');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-tap-')), 'x.test.js');
  fs.writeFileSync(f, "const { test } = require('node:test');\ntest('fine', () => {});\ntest('late', () => { throw new Error('too slow'); });\n");
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap', f], { encoding: 'utf8', env }).stdout;
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
  assert.deepStrictEqual(failedTests(tap), ["late, error: 'too slow'"]);
});
