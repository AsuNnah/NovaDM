'use strict';
// tools/qc.js test checks: lcov is read right, and coverage findings follow the changed lines.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseLcov, withInApp, coverageFindings, ranges, readsSource } = require('../tools/qc');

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
  // Deleting lines from a file no test loads is no finding; new code there counts as untested; comments don't count.
  assert.deepStrictEqual(coverageFindings(cov, files, new Map([['src/main/b.js', new Set()]])).findings, []);
  assert.strictEqual(pr.unmeasured, 1);
  const text = () => ['// why', '', 'code();', '/* a', ' * b */', 'more();'].join('\n');
  const six = parseLcov('SF:src/main/a.js\nDA:1,1\nDA:2,1\nDA:3,0\nDA:4,1\nDA:5,1\nDA:6,1\n');
  const c = coverageFindings(six, ['src/main/a.js'], new Map([['src/main/a.js', new Set([1, 2, 3, 4, 5, 6])]]), text);
  assert.deepStrictEqual([c.hit, c.all], [1, 2]);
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
  assert.deepStrictEqual(failFirst(base).findings.map((f) => f.rule), ['passes-on-old-code', 'no-proof']);

  put('src/new.js', ''); put('test/a.test.js', "require('../src/new');\n" + testOf('true')); // fails on the old code only because the file isn't there
  git('add', '.'); git('commit', '-qm', 'no proof'); assert.deepStrictEqual(failFirst(base).findings.map((f) => f.rule), ['no-proof']);

  put('test/a.test.js', testOf("require('../src/a')() === 2"));
  git('commit', '-qam', 'real test');
  assert.deepStrictEqual(failFirst(base).findings, []);

  put('test/a.test.js', testOf('true')); put('tools/selftest-y.js', ''); git('add', '.'); git('commit', '-qm', 'the proof is an in-app test'); assert.deepStrictEqual(failFirst(base).findings.map((f) => f.rule), ['passes-on-old-code'], 'it is not run here, so nothing can be said against it');
  git('rm', '-q', 'tools/selftest-y.js'); put('test/a.test.js', testOf("require('../src/a')() === 2")); git('add', '.'); git('commit', '-qm', 'back');

  // One real test does not vouch for a weak one next to it; a renamed test counts; an open server doesn't hang the check.
  git('mv', 'test/a.test.js', 'test/renamed.test.js');
  put('test/renamed.test.js', testOf("require('../src/a')() === 2") + "require('http').createServer().listen(0);\n");
  put('test/weak.test.js', testOf('true'));
  git('add', '.'); git('commit', '-qm', 'two tests');
  assert.deepStrictEqual(failFirst(base).findings.map((f) => f.file), ['test/weak.test.js']);

  git('rm', '-q', 'test/weak.test.js', 'test/renamed.test.js');
  put('tools/selftest-x.js', '');
  git('add', '.'); git('commit', '-qm', 'an in-app self-test instead');
  assert.deepStrictEqual(failFirst(base).findings, []);
  assert.strictEqual(git('worktree', 'list').trim().split('\n').length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('qc mutation: a test that reads the text of the mutated file is left out, one that runs it is not', () => {
  const texts = [['test/a.test.js', "require('../src/main/net');"], ['test/b.test.js', "match(fs.readFileSync(path.join('src', 'main', 'net.js'), 'utf8'), /x/)"], ['test/c.test.js', "fs.readFileSync('other.js')"], ['test/d.test.js', "assert.match(src('main/net.js'), /x/);"]];
  assert.deepStrictEqual(readsSource(['src/main/net.js:1-150'], texts), ['b', 'd']);
  assert.deepStrictEqual(readsSource(['src/main/page.js'], [['test/p.test.js', "load('page.js', {});"], ['test/q.test.js', "require('../src/main/page.js');"]]), ['p'], 'a script loaded by its text');
});

test('in-app coverage: the lines V8 saw run, an inner range over the one around it', () => {
  const { linesRun } = require('../tools/in-app-coverage');
  const text = 'const a = 1;\nfunction f(x) {\n  if (x) {\n    one();\n  } else {\n    two();\n  }\n}\nfunction never() {\n  three();\n}\n';
  const range = (from, to, count) => ({ startOffset: text.indexOf(from), endOffset: text.indexOf(to) + to.length, count });
  const functions = [{ ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] }, { ranges: [range('function never', 'three();\n}', 0)] }, { ranges: [range('function f', 'two();\n  }\n}', 3), range('else {', 'two();\n  }', 0)] }];
  assert.deepStrictEqual(linesRun(text, functions), [1, 2, 3, 4]);
});

test('coverage counts what the app ran on top of the unit tests, also for a file no unit test loads', () => {
  const text = (f) => ({ 'src/main/a.js': 'x\ny\nz\nw', 'src/main/b.js': 'x\ny\nz\nw' })[f];
  const cov = withInApp(new Map([['src/main/a.js', new Map([[1, 1], [2, 0], [3, 0], [4, 0]])]]), { 'src/main/a.js': [2], 'src/main/b.js': [4] }, text);
  const r = coverageFindings(cov, ['src/main/a.js', 'src/main/b.js', 'src/main/c.js'], null, text);
  assert.deepStrictEqual(r.findings.map((f) => [f.file, f.rule]), [['src/main/b.js', 'low'], ['src/main/c.js', 'not-loaded']]);
  assert.match(r.findings[0].message, /run 25 %.*untested: 1-3\./);
});

test('qc --strict: what must not be merged ends with exit code 1, the rest and a normal run do not', (t) => {
  const { strict, blocks } = require('../tools/qc'); const was = process.argv; t.after(() => { process.argv = was; process.exitCode = undefined; }); t.mock.method(console, 'log', () => {});
  const code = (args, ...f) => { process.argv = ['node', 'qc.js', ...args]; process.exitCode = undefined; strict(f.map((x) => { const [check, rule] = x.split('/'); return { check, rule }; })); const c = process.exitCode; process.exitCode = undefined; return c; };
  for (const f of ['lint/no-eval', 'slop/placeholder', 'unused/files', 'unused/unresolved', 'unused/unlisted', 'repeat/unstable', 'repeat/empty', 'failfirst/no-proof', 'coverage/too-little', 'accessibility/color-contrast']) { assert.strictEqual(code(['--strict'], f), 1, f); assert.strictEqual(code([], f), undefined, f); }
  assert.strictEqual(code(['--strict'], 'duplicate/copy', 'slop/todo-without-issue', 'coverage/untested', 'screens/changed', 'mutation/survived', 'failfirst/passes-on-old-code'), undefined); assert.strictEqual(blocks({ check: 'coverage', rule: 'little' }), false);
});

test('qc repeat: a test that fails now and then, and a file without tests, are both found', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-rep-')); const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: root, encoding: 'utf8' });
  const put = (f, x) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), x); };
  git('init', '-q'); put('tools/qc.js', fs.readFileSync(path.join(__dirname, '..', 'tools', 'qc.js'), 'utf8')); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD').trim();
  put('test/empty.test.js', "'use strict';\n"); put('test/some.test.js', "const fs = require('fs'); let n = 0; try { n = +fs.readFileSync(__dirname + '/n'); } catch {} fs.writeFileSync(__dirname + '/n', String(n + 1)); require('node:test')('t', () => require('node:assert').ok(n !== 12));\n"); git('add', '.'); git('commit', '-qm', 'tests');
  const r = require(path.join(root, 'tools', 'qc.js')).repeat(base, 15); assert.deepStrictEqual(r.findings.map((f) => `${f.rule} ${f.file}`), ['empty test/empty.test.js', 'unstable test/some.test.js'], 'the 13th run: ten would have missed it'); fs.rmSync(root, { recursive: true, force: true });
});

test('mutation testing: what a test leaves in the temp folder goes with it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-tth-')); const old = path.join(dir, 'novadm-tt-killed'); fs.mkdirSync(old); fs.utimesSync(old, 1, 1);
  const out = execFileSync(process.execPath, ['-r', path.join(__dirname, '..', 'tools', 'test-temp.js'), '-e', "const d = require('os').tmpdir(); require('fs').writeFileSync(d + '/left', 'x'); console.log(d);"], { env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir }, encoding: 'utf8' });
  assert.match(out, /novadm-tt-/); assert.deepStrictEqual(fs.readdirSync(dir), []); fs.rmSync(dir, { recursive: true, force: true });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'stryker.config.json'), 'utf8')).tap.nodeArgs.slice(0, 2), ['-r', './tools/test-temp.js']);
});

test('mutation testing: a broken copy that fills memory stops itself instead of the PC (2026-12-23: 119 GB, the desktop was killed)', () => {
  const args = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'stryker.config.json'), 'utf8')).tap.nodeArgs.filter((a) => a.startsWith('--max-old-space-size='));
  assert.equal(args.length, 1, 'every test process has a memory limit'); assert.ok(Number(args[0].split('=')[1]) <= 2048);
  const r = require('child_process').spawnSync(process.execPath, [...args, '-e', 'const a = []; for (;;) a.push({ n: a.length });'], { timeout: 60000 });
  assert.notEqual(r.status, 0); assert.equal(r.signal === 'SIGTERM', false, 'it ended at its limit, not at the time limit');
});

test('mutation testing: a broken copy that fills memory outside the JavaScript heap is stopped too (it reached 32 GB)', () => {
  // At most 400 MB: the watch is set to 200 MB here, and the loop ends by itself after 400.
  const r = require('child_process').spawnSync(process.execPath, ['-r', path.join(__dirname, '..', 'tools', 'test-temp.js'), '-e', 'const keep = []; for (let i = 0; i < 400; i++) { keep.push(Buffer.alloc(1 << 20, 1)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } console.log("ran to the end");'], { timeout: 30000, encoding: 'utf8', env: { ...process.env, NOVADM_TEST_MEMORY_MB: '200' } });
  // Linux names the signal; Windows has none and gives an exit code.
  assert.equal(r.stdout, '', 'stopped by its memory watch'); assert.ok(r.signal === 'SIGKILL' || r.status !== 0); assert.equal(r.error, undefined, 'before the time limit');
});

test('mutation testing: the memory watch is one thread, and adds no memory to a test', () => {
  const out = execFileSync(process.execPath, ['-r', path.join(__dirname, '..', 'tools', 'test-temp.js'), '-e', "setTimeout(() => console.log(process.memoryUsage.rss()), 1500);"], { encoding: 'utf8' });
  assert.ok(Number(out) < 200 * 1024 * 1024, `${Math.round(out / 1048576)} MB`);
});
