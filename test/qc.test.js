'use strict';
// tools/qc.js on a pull request: only findings on lines the change adds are shown.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('qc: changedLines lists added lines; touches matches them and copied blocks on either side', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-qc-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'a.js'), 'one\ntwo\nthree\nfour\n');
  git('add', '.'); git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(root, 'a.js'), 'one\nTWO\nthree\nfour\nfive\n');
  fs.writeFileSync(path.join(root, 'b.js'), 'new\n');
  git('add', '.'); git('commit', '-qm', 'change');
  // qc.js runs git in the repository it lives in: run it from a copy placed in the throwaway one.
  fs.mkdirSync(path.join(root, 'tools'));
  fs.copyFileSync(path.join(__dirname, '..', 'tools', 'qc.js'), path.join(root, 'tools', 'qc.js'));
  const { changedLines, touches } = require(path.join(root, 'tools', 'qc.js'));
  const changed = changedLines('HEAD~1');
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepStrictEqual([...changed.get('a.js')], [2, 5]);
  assert.deepStrictEqual([...changed.get('b.js')], [1]);
  assert.ok(touches({ file: 'a.js', line: 2 }, changed));
  assert.ok(!touches({ file: 'a.js', line: 3 }, changed), 'an old line is not shown');
  assert.ok(touches({ file: 'a.js', line: 3, end: 5 }, changed), 'a block that reaches a new line is shown');
  assert.ok(touches({ file: 'c.js', line: 9, other: { file: 'a.js', line: 4, end: 5 } }, changed), 'a copy of new code is shown');
  assert.ok(!touches({ file: 'c.js', line: 1 }, changed));
});
