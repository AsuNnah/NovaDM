'use strict';
// Quality checks for GitHub workflows. Exits 0 with findings (they are reported), 1 when the check itself can't run, and with
// --strict (pull requests) also 1 for the findings that must not be merged: see blocks().
// With --base (a pull request): only findings on lines the change adds, as warnings on the PR.
// Without: every finding, for tools/qc-issues.js to file as issues. Commands: see USAGE below.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
const arg = (name, otherwise) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : otherwise; };

// Findings that can make the app misbehave; the rest is clutter that costs reading time.
const MEDIUM = new Set(['no-undef', 'no-self-compare', 'no-dupe-else-if', 'no-constant-binary-expression', 'no-constant-condition',
  'no-useless-assignment', 'preserve-caught-error', 'no-unreachable', 'no-unreachable-loop', 'no-fallthrough', 'eqeqeq',
  'placeholder', 'test-without-assert', 'keyboard-unreachable', 'focus-not-visible', 'color-contrast', 'broken', 'ipc-missing', 'event-unsent', 'unlisted', 'unresolved']);
const finding = (check, rule, file, line, message, extra = {}) =>
  ({ check, rule, file, line: line || 1, message, severity: MEDIUM.has(rule) ? 'medium' : 'low', ...extra });

async function lint(files) {
  const { ESLint } = require('eslint');
  const results = await new ESLint({ cwd: root, warnIgnored: false }).lintFiles(files);
  return results.flatMap((r) => r.messages.map((m) => {
    const slop = m.ruleId?.startsWith('slop/');
    return finding(slop ? 'slop' : 'lint', slop ? m.ruleId.slice(5) : m.ruleId || 'parse-error',
      path.relative(root, r.filePath).split(path.sep).join('/'), m.line, m.message); // git's names use /
  }));
}

/** Findings a pull request may not be merged with. The rest (copied code, an open to-do, a changed picture) stays a warning. */
const blocks = (f) => f.check === 'lint' || f.check === 'repeat' || f.check === 'accessibility'
  || ['slop/placeholder', 'unused/files', 'unused/file', 'unused/unresolved', 'unused/unlisted', 'failfirst/no-test', 'failfirst/no-proof', 'coverage/too-little', 'screens/broken'].includes(`${f.check}/${f.rule}`);
/** With --strict: exit code 1 when one of the findings blocks (exitCode, so that everything is still printed). */
function strict(findings, bad = blocks) {
  const stop = process.argv.includes('--strict') ? findings.filter(bad) : [];
  if (!stop.length) return;
  console.log(`::error::Not to be merged like this: ${stop.length} finding(s), ${data([...new Set(stop.map((f) => `${f.check}/${f.rule}`))].join(', '))}`);
  process.exitCode = 1;
}

/** An export used as a member (`const net = require('./net'); net.probe(…)`), which Knip doesn't count for CommonJS. */
function usedAsMember(file, name, texts) {
  const load = `require\\(['"]\\.[^'"]*/${path.basename(file, '.js')}(?:\\.js)?['"]\\)`; // a relative path: 'net' alone is Node's own
  return Object.entries(texts).some(([f, t]) => f !== file && (new RegExp(`${load}\\.${name}\\b`).test(t)
    || [...t.matchAll(new RegExp(`(\\w+) = ${load}`, 'g'))].some((m) => new RegExp(`(?<![\\w.])${m[1]}\\.${name}\\b`).test(t))));
}

function knip() {
  const texts = Object.fromEntries(git('ls-files', '--', 'src/*.js', 'src/**/*.js', 'test/*.js', 'tools/*.js').split('\n').filter(Boolean).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]));
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules', 'knip', 'bin', 'knip.js'), '--reporter', 'json', '--no-progress'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (!r.stdout.trim().startsWith('{')) throw new Error(`knip did not run: ${(r.stderr || r.stdout).slice(0, 500)}`);
  const out = [];
  const what = { files: 'File is never imported', dependencies: 'Dependency is never used', devDependencies: 'Dev dependency is never used',
    unlisted: 'Package is used but not listed in package.json', unresolved: 'Import can\'t be resolved', exports: 'Export is never imported',
    types: 'Type is never imported', duplicates: 'Exported twice', binaries: 'Program is used but not installed' };
  for (const issue of JSON.parse(r.stdout).issues) {
    for (const [kind, label] of Object.entries(what)) {
      for (const x of Object.values(issue[kind] || {})) {
        const name = x.name || (Array.isArray(x) ? x.map((y) => y.name).join(', ') : String(x));
        if (kind === 'exports' && usedAsMember(issue.file, name, texts)) continue;
        out.push(finding('unused', kind === 'exports' || kind === 'types' ? 'export' : kind, issue.file, x.line, `${label}: \`${name}\``, { name }));
      }
    }
  }
  return out;
}

function duplicates(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-cpd-'));
  const r = spawnSync(process.execPath, [require.resolve('jscpd/run-jscpd.js'), '--min-lines', '10', '--min-tokens', '70',
    '-r', 'json,silent', '-o', dir, ...files], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  const found = path.join(dir, 'jscpd-report.json');
  if (!fs.existsSync(found)) throw new Error(`jscpd did not run: ${(r.stderr || r.stdout).slice(0, 500)}`);
  const dups = JSON.parse(fs.readFileSync(found, 'utf8')).duplicates || [];
  fs.rmSync(dir, { recursive: true, force: true });
  return dups.map((d) => finding('duplicate', 'copy', d.firstFile.name, d.firstFile.start,
    `${d.lines} lines copied: same as \`${d.secondFile.name}:${d.secondFile.start}-${d.secondFile.end}\``,
    { end: d.firstFile.end, other: { file: d.secondFile.name, line: d.secondFile.start, end: d.secondFile.end } }));
}

function unused() {
  return require('./check-unused').find(root).map((x) => finding('unused', x.rule, x.file, x.line, x.message, { name: x.name }));
}

/** file -> Set of line numbers the change adds, from `git diff base...HEAD`. */
function changedLines(base) {
  const out = new Map();
  let file = null;
  let prev = '';
  for (const l of git('-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', `${base}...HEAD`).split('\n')) {
    const header = l.startsWith('+++ ') && prev.startsWith('--- '); // an added line "++ x" also starts with "+++ "
    prev = l;
    if (header) {
      // git adds a tab after a name with a space, and quotes a name with special characters.
      const name = l.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, '$1');
      file = name === '/dev/null' ? null : name.slice(2);
      if (file) out.set(file, out.get(file) || new Set());
      continue;
    }
    const h = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h && file) for (let i = 0; i < Number(h[2] ?? 1); i++) out.get(file).add(Number(h[1]) + i);
  }
  return out;
}

function touches(f, changed) {
  const lines = (file, a, b) => { const s = changed.get(file); if (!s) return false; for (let i = a; i <= (b || a); i++) if (s.has(i)) return true; return false; };
  return lines(f.file, f.line, f.end) || (f.other && lines(f.other.file, f.other.line, f.other.end));
}

// GitHub's escaping for workflow commands: the message, and stricter for property values (file, title).
const data = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = (s) => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
const annotation = (f) => `::warning file=${prop(f.file)},line=${f.line},title=${prop(`QC ${f.check}/${f.rule}`)}::${data(f.message)}`;

function summary(findings, title) {
  const by = {};
  for (const f of findings) by[`${f.check}/${f.rule}`] = (by[`${f.check}/${f.rule}`] || 0) + 1;
  const rows = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| ${k} | ${n} |`);
  return `### ${title}: ${findings.length} finding(s)\n\n` + (rows.length ? `| Check | Count |\n|---|---|\n${rows.join('\n')}\n` : 'Nothing found.\n');
}

// ---- tests: coverage of src/main by the unit tests ----

/** lcov text -> Map(file -> Map(line -> hit count)). */
function parseLcov(text) {
  const out = new Map();
  let lines = null;
  for (const l of text.split('\n')) {
    if (l.startsWith('SF:')) { lines = new Map(); out.set(path.relative(root, path.resolve(root, l.slice(3))).split(path.sep).join('/'), lines); }
    else if (l.startsWith('DA:') && lines) { const [n, c] = l.slice(3).split(','); lines.set(Number(n), Number(c)); }
  }
  return out;
}

// Node skips `node --test` without a word when it is started from inside a test run.
const testEnv = () => { const { NODE_TEST_CONTEXT: _, ...env } = process.env; return env; };

function coverage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-cov-'));
  const lcov = path.join(dir, 'lcov.info');
  // Test failures are the CI test job's to report; coverage is read whatever they are.
  spawnSync(process.execPath, ['--test', '--test-timeout=120000', '--test-force-exit', '--experimental-test-coverage', '--test-coverage-include=src/main/**',
    '--test-reporter=lcov', `--test-reporter-destination=${lcov}`, ...git('ls-files', '--', 'test/*.test.js').split('\n').filter(Boolean)],
  { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'ignore', 'inherit'], env: testEnv() });
  if (!fs.existsSync(lcov)) throw new Error('the unit tests wrote no coverage');
  const cov = parseLcov(fs.readFileSync(lcov, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  return cov;
}

/** Ranges of consecutive numbers: [3,4,5,9] -> [[3,5],[9,9]]. */
const ranges = (nums) => nums.sort((a, b) => a - b).reduce((r, n) => {
  const last = r[r.length - 1];
  if (last && n === last[1] + 1) last[1] = n; else r.push([n, n]);
  return r;
}, []);

const isCode = (line) => line === undefined || !/^\s*($|\/\/|\/\*|\*)/.test(line); // Node's lcov lists comments and blank lines too
const readSrc = (file) => { try { return fs.readFileSync(path.join(root, file), 'utf8'); } catch { return null; } }; // null: a made-up file in the tests

/** Adds the lines the in-app self-tests ran ({ file: [lines] }, run-selftests.js --coverage) to what the unit tests ran. */
function withInApp(cov, inApp, text = readSrc) {
  for (const [file, ran] of Object.entries(inApp)) {
    if (!cov.has(file)) cov.set(file, new Map((text(file) ?? '').split('\n').map((_l, i) => [i + 1, 0])));
    for (const n of ran) cov.get(file).set(n, 1);
  }
  return cov;
}

/** Coverage findings. With `changed`, only changed lines, plus how many of them unit tests run. */
function coverageFindings(cov, files, changed, text = readSrc) {
  const out = [];
  let hit = 0;
  let all = 0;
  let unmeasured = 0; // changed lines in files no unit test loads
  for (const file of files) {
    const want = changed ? changed.get(file) : null;
    if (changed && !want?.size) continue; // not changed, or only lines taken out
    const src = (text(file) ?? '').split('\n');
    if (src.length === 1) src.pop();
    const lines = cov.get(file);
    if (!lines) {
      if (want) unmeasured += [...want].filter((n) => isCode(src[n - 1])).length;
      out.push(finding('coverage', 'not-loaded', file, want ? Math.min(...want) : 1,
        'No test that was counted loads this file.'));
      continue;
    }
    const counted = [...lines].filter(([n]) => (!want || want.has(n)) && isCode(src[n - 1]));
    const missed = counted.filter(([, c]) => c === 0).map(([n]) => n);
    hit += counted.length - missed.length;
    all += counted.length;
    if (changed) {
      for (const [a, b] of ranges(missed)) out.push(finding('coverage', 'untested', file, a, `Line${a === b ? ` ${a} is` : `s ${a}-${b} are`} run by no unit test.`, { end: b }));
    } else if (counted.length && missed.length / counted.length > 0.5) {
      const pct = Math.round(100 * (1 - missed.length / counted.length));
      out.push(finding('coverage', 'low', file, missed[0], `The tests run ${pct} % of this file's lines; untested: ${ranges(missed).map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ')}.`));
    }
  }
  return { findings: out, hit, all, unmeasured };
}

// ---- failfirst: a fix's new tests must fail on the code before the fix ----

// --no-renames: a test that is renamed and extended is a changed test.
const changedTests = (base, pattern = /^test\/.*\.test\.js$/) => git('diff', '--name-only', '--no-renames', '--diff-filter=AM', `${base}...HEAD`).split('\n').filter((f) => pattern.test(f));
/** Runs one test file and returns { ok, ran, log }. Force-exit: a test that fails before it closes its server would hang. */
/** What failed in a TAP report: each test's name, error and compared values. */
function failedTests(tap) {
  return tap.split(/^ *not ok \d+ - /m).slice(1).map((part) => {
    const [name, ...rest] = part.split(/^ *(?:stack: |\.\.\.)/m)[0].split('\n');
    return [name, ...rest.map((l) => l.trim()).filter((l) => /^(error|expected|actual): /.test(l))].join(', ').slice(0, 300);
  });
}

function runTest(file, cwd) {
  const r = spawnSync(process.execPath, ['--test', '--test-timeout=120000', '--test-force-exit', '--test-reporter=tap', file], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, env: testEnv() });
  return { ok: r.status === 0, ran: /^# tests [1-9]/m.test(r.stdout),
    empty: r.status === 0 && (r.stdout.match(/^# Subtest: .*/gm) || []).every((l) => l.endsWith(path.basename(file))) /* Node counts a file without tests as one test */, proof: /^\s*code: '?ERR_ASSERTION/m.test(r.stdout), log: (r.stderr || r.stdout).slice(0, 500), failed: failedTests(r.stdout) };
}

function failFirst(base) {
  const tests = changedTests(base); const inApp = changedTests(base, /^tools\/selftest-.*\.js$/);
  if (!tests.length) {
    return inApp.length ? { findings: [], text: `Only in-app self-tests changed (${inApp.join(', ')}): they are not run on the old code here.` }
      : { findings: [finding('failfirst', 'no-test', 'package.json', 1, 'This fix adds or changes no test: add one that fails without the fix.')], text: 'No new or changed test.' };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-old-'));
  const old = path.join(dir, 'old');
  git('worktree', 'add', '--detach', old, git('merge-base', base, 'HEAD').trim());
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(old, 'node_modules'), 'junction');
    // The change's whole test folder, so helpers and fixtures it added come along; the app code stays old.
    fs.cpSync(path.join(root, 'test'), path.join(old, 'test'), { recursive: true });
    const weak = []; let proof = false; // a check that failed; a file that isn't there on the old code proves nothing
    for (const t of tests) {
      const r = runTest(t, old);
      proof ||= r.proof;
      if (!r.ran) throw new Error(`no test ran in ${t} on the old code: ${r.log}`);
      if (r.ok) weak.push(t);
    }
    return { findings: [...weak.map((t) => finding('failfirst', 'passes-on-old-code', t, 1, 'This test also passes on the code before the fix, so it doesn\'t prove the fix. Fine if it covers something else; otherwise make it check what was broken.')),
      ...(proof || inApp.length ? [] /* the proof may be the in-app test, which isn't run here */ : [finding('failfirst', 'no-proof', tests[0], 1, 'No changed test fails on the code before the fix because of something it checks (an assertion). A missing file or function alone proves nothing.')])],
      text: tests.map((t) => `- \`${t}\`: ${weak.includes(t) ? 'also passes' : 'fails, as it should,'} on the code before the change`).join('\n') };
  } finally {
    git('worktree', 'remove', '--force', old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- repeat: a test that passes only sometimes is found before the merge, not on a busy runner weeks later ----

// Ten good runs still leave a test that fails one time in four unseen; sixty leave one in twenty. So a test runs up to sixty times.
function repeat(base, quick = 60) {
  const tests = changedTests(base);
  const failed = new Map(); const empty = []; const times = new Map();
  for (const t of tests) {
    let runs = 0; const t0 = Date.now();
    while (runs < Math.min(10, quick) || (runs < quick && Date.now() - t0 < 30000)) { // a slow one ten times
      const r = runTest(t, root); runs++;
      if (r.empty) { empty.push(t); break; }
      if (!r.ok) failed.set(t, [...(failed.get(t) || []), r.failed.join('; ') || r.log]);
    }
    times.set(t, runs);
  }
  return { findings: [...empty.map((t) => finding('repeat', 'empty', t, 1, 'This test file runs no test.')),
    ...[...failed].map(([t, n]) => finding('repeat', 'unstable', t, 1, `Failed ${n.length} of ${times.get(t)} runs in a row on the same code. ${[...new Set(n)].join(' | ')}`))],
    text: tests.length ? `${tests.length} new or changed test file(s): ${[...times].map(([t, n]) => `\`${t}\` ${n}×`).join(', ')}.` : 'No new or changed test.' };
}

// ---- mutation: small breaks in the code that every test still passes (Stryker) ----

// Where a mistake costs most: the download engines, the network code, ad blocking and the page guard.
const MUTATE = ['src/main/download/*.js', 'src/main/transport.js', 'src/main/net.js', 'src/main/netguard.js', 'src/main/media/hls.js',
  'src/main/media/dash.js', 'src/main/adblock.js', 'src/main/popup.js', 'src/main/shields.js'];
const mutateFiles = () => git('ls-files', '--', ...MUTATE).split('\n').filter(Boolean);

// A mutant takes about a minute of work (the engine tests wait on real network delays), so a whole engine file would
// pass GitHub's 6 hours: the weekly run gives each job this many lines.
const SHARD = 150;
/** Every file in pieces: ['src/main/net.js:1-150', …]. */
const shards = (files = mutateFiles(), size = SHARD) => files.flatMap((f) => {
  const n = fs.readFileSync(path.join(root, f), 'utf8').split('\n').length;
  return Array.from({ length: Math.ceil(n / size) }, (_, i) => `${f}:${i * size + 1}-${Math.min(n, (i + 1) * size)}`);
});

/** Tests that read the text of a file to be mutated: Stryker rewrites that text, so they fail or 'catch' everything. */
function readsSource(mutate, texts = git('ls-files', '--', 'test/*.test.js').split('\n').filter(Boolean).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')])) {
  const names = mutate.map((f) => path.basename(f.replace(/:\d+-\d+$/, '')));
  return texts.filter(([, text]) => text.split('\n').some((l) => /readFileSync|\b(src|read|load)\(/.test(l) && names.some((n) => l.includes(n)))).map(([f]) => path.basename(f, '.test.js'));
}

function mutation(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-mut-'));
  const result = path.join(dir, 'mutation.json');
  const config = path.join(dir, 'stryker.json');
  const own = JSON.parse(fs.readFileSync(path.join(root, 'stryker.config.json'), 'utf8'));
  const temp = path.join(dir, 't'); fs.mkdirSync(temp); // the tests run thousands of times and leave folders: 79 GB on 2026-12-23; gone with dir
  const skip = ['check-*', 'qc', 'qc-*', ...readsSource(mutate)]; // tests of these tools say nothing about the app
  fs.writeFileSync(config, JSON.stringify({ ...own, tap: { ...own.tap, testFiles: [`test/!(${skip.join('|')}).test.js`] },
    mutate, jsonReporter: { fileName: result }, tempDirName: path.join(dir, 'sandbox') }));
  let r;
  // A test that depends on timing can fail once in the first run on a busy machine, which ends Stryker.
  for (let i = 0; i < 3 && !fs.existsSync(result); i++) {
    r = spawnSync(process.execPath, [path.join(root, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'), 'run', config],
      { cwd: root, stdio: 'inherit', env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp } });
  }
  if (!fs.existsSync(result)) throw new Error(`stryker did not finish (exit ${r.status})`);
  const out = [];
  let killed = 0;
  let total = 0;
  const scores = {}; // file: [caught, all]: the weekly run adds up the pieces of a file
  for (const [file, f] of Object.entries(JSON.parse(fs.readFileSync(result, 'utf8')).files)) {
    const name = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
    const score = scores[name] = [0, 0];
    for (const m of f.mutants) {
      if (['Ignored', 'CompileError', 'RuntimeError'].includes(m.status)) continue;
      total++; score[1]++;
      if (['Killed', 'Timeout'].includes(m.status)) { killed++; score[0]++; continue; }
      const what = m.replacement !== undefined ? `\`${String(m.replacement).split('\n')[0].slice(0, 80)}\`` : 'a change';
      out.push(finding('mutation', m.status === 'NoCoverage' ? 'no-test' : 'survived', name,
        m.location.start.line, `${m.mutatorName}: replacing this with ${what} breaks nothing any test checks.`, { end: m.location.end.line }));
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { findings: out, killed, total, scores };
}

// ---- ui: every screen in both themes, drawn from the base branch and from the change on the same machine ----

function screens(dir, out, ref) {
  const user = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ui-'));
  const electron = [path.join(root, 'node_modules', 'electron', 'cli.js'), '.', '--no-sandbox'];
  const cmd = process.platform === 'linux' ? ['xvfb-run', '-a', '-s', '-screen 0 1400x1300x24', process.execPath, ...electron] : [process.execPath, ...electron];
  spawnSync(cmd[0], cmd.slice(1), { cwd: dir, timeout: 15 * 60000, stdio: 'ignore', env: { ...testEnv(), NOVADM_SELFTEST: 'tools/compare-ui.js',
    NOVADM_USERDATA: user, NOVADM_COMPARE_OUT: out, NOVADM_COMPARE_AUDIT: '1', ...(ref ? { NOVADM_COMPARE_REF: ref } : {}) } });
  fs.rmSync(user, { recursive: true, force: true });
  const file = path.join(out, 'result.json');
  if (!fs.existsSync(file)) throw new Error('the app wrote no screens');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Unchanged code redraws up to one pixel of an icon's edge differently.
const looksChanged = (r) => r.diff > 3;

/** Findings from compare-ui.js results; `before` (the base branch's) takes out what was already there. */
function uiFindings(now, before) {
  const broken = new Set((before || []).filter((r) => r.error).map((r) => r.screen));
  // A place without what only says its position (the third row, tab 7): a problem that moved is not a new one.
  const place = (w) => w.replace(/:nth-child\(\d+\)/g, '').replace(/\[data-id="[^"]*"\]/g, '');
  /** key -> { problem, on: screens, most: how many of it on one screen }. */
  const collect = (rows) => {
    const by = new Map();
    for (const r of rows) {
      const here = new Map();
      for (const p of r.problems || []) {
        const key = `${p.rule}|${p.file}|${place(p.where)}`;
        here.set(key, (here.get(key) || 0) + 1);
        if (!by.has(key)) by.set(key, { ...p, on: new Set(), most: 0 });
        by.get(key).on.add(r.screen.replace(/^(light|dark)-/, ''));
      }
      for (const [key, n] of here) by.get(key).most = Math.max(by.get(key).most, n);
    }
    return by;
  };
  const old = collect(before || []);
  const out = [...collect(now.filter((r) => !broken.has(r.screen)))].filter(([k, p]) => p.most > (old.get(k)?.most || 0))
    .map(([, p]) => finding('accessibility', p.rule, p.file, 1, `\`${p.where}\`${p.most > 1 ? ` and ${p.most - 1} more like it` : ''}: ${p.message} (screens: ${[...p.on].slice(0, 6).join(', ')}${p.on.size > 6 ? ', …' : ''})`));
  for (const r of now) if (r.error && !broken.has(r.screen)) out.push(finding('screens', 'broken', 'tools/compare-screens.js', 1, `Screen ${r.screen || ''} did not open: ${r.error.split('\n')[0]}`));
  const changed = now.filter(looksChanged);
  if (changed.length) out.push(finding('screens', 'changed', 'src/ui/theme.css', 1, `${changed.length} picture(s) look different: ${changed.map((r) => `${r.screen} (${r.percent || '<0.01'} %)`).join(', ')}. Meant? The run's "screens" file shows before, after and the difference.`));
  return out;
}

/** { findings, text, whole }; whole: every screen opened, so what wasn't found is gone. */
function ui(base, out) {
  const now = path.join(out, 'after');
  for (const d of ['before', 'after']) fs.rmSync(path.join(out, d), { recursive: true, force: true }); // never an earlier run's result
  if (!base) {
    const rows = screens(root, now);
    return { findings: uiFindings(rows), text: `${rows.length} screens.`, whole: !rows.some((r) => r.error) };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-base-'));
  const old = path.join(dir, 'app');
  git('worktree', 'add', '--detach', old, git('merge-base', base, 'HEAD').trim());
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(old, 'node_modules'), 'junction');
    fs.cpSync(path.join(root, 'tools'), path.join(old, 'tools'), { recursive: true }); // the same checks on both
    execFileSync(process.execPath, ['tools/build-ui-preload.js'], { cwd: old, stdio: 'ignore' });
    const before = screens(old, path.join(out, 'before'));
    const after = screens(root, now, path.join(out, 'before'));
    // Only the pictures of what changed are worth keeping.
    for (const r of after) if (!looksChanged(r)) fs.rmSync(path.join(now, `${r.screen}-diff.png`), { force: true });
    const compared = after.filter((r) => r.diff !== undefined);
    const missed = after.filter((r) => r.diff === undefined).map((r) => r.screen || 'all');
    return { findings: uiFindings(after, before), text: `${compared.length} pictures compared, ${compared.filter(looksChanged).length} different.${missed.length ? ` Not compared (did not open before or after): ${missed.join(', ')}.` : ''}` };
  } finally {
    git('worktree', 'remove', '--force', old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- text: wording of the UI and of the newest changelog section ----

const WORDING = [
  [/\b(seamless(ly)?|effortless(ly)?|leverag(e|es|ing)|utili[sz](e|es|ing)|robust|cutting-edge|state-of-the-art|game-?changer|supercharge|unleash|elevate your|dive into|delve)\b/i, 'Say it plainly: this word tells the user nothing.'],
  [/\b(please note|it is important to note|in order to|at this point in time)\b/i, 'Leave this phrase out: the sentence says the same without it.'],
  [/\b\d{1,2}(:\d\d)? ?(AM|PM|a\.m\.|p\.m\.)(?![a-z])/, 'NovaDM shows 24-hour times.'],
  [/\b(oops|whoops|uh-oh)\b/i, 'Say what went wrong and what to do.'],
];

/** Wording findings in [file, content] pairs; in scripts only quoted text counts. */
function wording(files) {
  const out = [];
  const blank = (c) => c.replace(/[^\n]/g, ' ');
  for (const [file, body] of files) {
    (file.endsWith('.html') ? body.replace(/<!--[\s\S]*?-->/g, blank) : body).split('\n').forEach((line, i) => {
      const said = file.endsWith('.js') ? (line.replace(/\/\/ .*$/, '').match(/'(\\.|[^'\\])*'|"(\\.|[^"\\])*"|`(\\.|[^`\\])*`/g) || []).join(' ') : line;
      for (const [re, why] of WORDING) { const m = re.exec(said); if (m) out.push(finding('wording', 'plain-words', file, i + 1, `"${m[0]}": ${why}`)); }
    });
  }
  return out;
}

function wordingNow() {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const files = git('ls-files', '--', 'src/ui/*.html', 'src/ui/*.js', 'src/main/*.js').split('\n').filter(Boolean).map((f) => [f, read(f)]);
  // The changelog up to the second released version: older entries stay as they were published.
  const log = read('CHANGELOG.md').split('\n');
  const second = log.map((l, i) => [l, i]).filter(([l]) => /^## \[\d/.test(l))[1]?.[1];
  return wording([...files, ['CHANGELOG.md', log.slice(0, second).join('\n')]]);
}

function report(shown, title, extra, out, meta = {}) {
  for (const f of shown) console.log(annotation(f));
  const text = summary(shown, title) + (extra ? `\n${extra}\n` : '');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
  else console.log(text);
  if (out) fs.writeFileSync(out, JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), ...meta, findings: shown }, null, 1));
  strict(shown);
}

const USAGE = `usage: node tools/qc.js code [--base <ref>] [--out file]
       node tools/qc.js tests [--base <ref>] [--in-app file] [--out file]   coverage of src/main by the unit tests, and by the app's (run-selftests.js --coverage)
       node tools/qc.js failfirst --base <ref>                 a fix's new tests fail on the old code
       node tools/qc.js repeat --base <ref>                    new and changed tests pass 10 times in a row, quick ones 60 times
       node tools/qc.js mutation (--base <ref> | --files <file[:from-to],...>) [--out file]
       node tools/qc.js ui [--base <ref>] [--out file] [--pictures folder]   screens, accessibility, wording
       node tools/qc.js shards                                 the weekly mutation jobs, as JSON`;

async function main() {
  const cmd = process.argv[2];
  const base = arg('--base');
  const out = arg('--out');
  const changed = base ? changedLines(base) : null;
  if (cmd === 'code') {
    if (base) process.env.QC_CHANGED = '1'; // new code also gets the rules old code was never held to
    const js = git('ls-files', '--', '*.js').split('\n').filter(Boolean);
    const all = [...await lint(js), ...knip(), ...unused(), ...duplicates(git('ls-files', '--', '*.js', '*.css', '*.html').split('\n').filter(Boolean))];
    const shown = base ? all.filter((f) => touches(f, changed)) : all;
    report(shown, base ? 'Code checks on the lines this change adds' : 'Code checks on the whole repository', '',
      out, { group: 'code', checks: ['lint', 'unused', 'duplicate', 'slop'] });
  } else if (cmd === 'tests') {
    const files = git('ls-files', '--', 'src/main/*.js', 'src/main/**/*.js').split('\n').filter(Boolean);
    const inApp = arg('--in-app');
    const r = coverageFindings(withInApp(coverage(), inApp ? JSON.parse(fs.readFileSync(inApp, 'utf8')) : {}), files, changed);
    const total = r.all + r.unmeasured;
    const pct = total ? Math.round((100 * r.hit) / total) : 100;
    const line = base ? (total ? `Changed lines run by ${inApp ? 'the unit tests or in the app' : 'unit tests'}: ${r.hit} of ${total} (${pct} %; the aim is 80 %).${r.unmeasured ? ` ${r.unmeasured} of them are in files no test loads.` : ''}` : 'No changed line of src/main to measure.') : `${inApp ? 'Unit and in-app' : 'Unit'} tests run ${pct} % of the lines of the files they load.`;
    if (base && pct < 80) r.findings.push(finding('coverage', total < 10 ? 'little' : 'too-little', 'src/main', 1, line)); // a few lines: one missed is already 20 %
    report(r.findings, base ? 'Coverage of the lines this change adds' : 'Coverage of src/main', line, out, { group: 'tests', checks: ['coverage'] });
  } else if (cmd === 'failfirst' && base) {
    const r = failFirst(base);
    report(r.findings, 'A fix\'s tests on the code before the fix', r.text);
  } else if (cmd === 'repeat' && base) {
    const r = repeat(base);
    report(r.findings, 'New and changed tests, run again and again', r.text);
  } else if (cmd === 'ui') {
    const r = ui(base, path.resolve(arg('--pictures') || path.join(os.tmpdir(), 'novadm-screens')));
    const words = wordingNow().filter((f) => !base || touches(f, changed));
    report([...r.findings, ...words], base ? 'Screens and wording this change alters' : 'Accessibility and wording of the UI', r.text, out, { group: 'ui', checks: [...(r.whole ? ['accessibility'] : []), 'screens', 'wording'] }); // a screen that didn't open hides its problems
  } else if (cmd === 'shards') {
    console.log(JSON.stringify(shards()));
  } else if (cmd === 'mutation' && (base || arg('--files'))) {
    let mutate = (arg('--files') || '').split(',').filter(Boolean);
    if (base) {
      const inScope = mutateFiles().filter((f) => changed.has(f));
      mutate = inScope.flatMap((f) => ranges([...changed.get(f)]).map(([a, b]) => `${f}:${a}-${b}`));
      if (!mutate.length) return report([], 'Mutation testing of the changed lines', 'The change touches none of the files mutation testing covers.');
    }
    const r = mutation(mutate);
    report(r.findings, base ? 'Mutation testing of the changed lines' : `Mutation testing of ${mutate.join(', ')}`,
      r.total ? `Tests caught ${r.killed} of ${r.total} small breaks (${Math.round((100 * r.killed) / r.total)} %).` : 'Nothing here to break: no mutation was possible in these lines.', out, { group: 'tests', checks: ['mutation'], scores: r.scores, files: mutate });
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });

module.exports = { blocks, strict, git, arg, changedLines, touches, annotation, parseLcov, withInApp, coverageFindings, ranges, failFirst, repeat, shards, readsSource, usedAsMember, failedTests, uiFindings, wording };
