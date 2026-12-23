'use strict';
// Run the in-app self-tests, each in its own app with an empty profile:
//   node tools/run-selftests.js [--jobs 4] [--out folder] [--coverage file] [name ...]
// --coverage: which lines of src/main the tests ran, for `node tools/qc.js tests --in-app <file>`.
// A test that fails runs once more: passing then makes it "flaky", which is reported, never hidden.
// Writes summary.md and the logs of failed runs to --out. Exit code 1 when a test failed both times.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const TIMEOUT_MS = 300000;
const NOT_TESTS = ['playstart', 'ram', 'uiperf']; // measurements, no pass or fail
// Tests of a restart: the app runs twice on one profile, with this variable set to 1, then 2.
const TWICE = { v1: 'NOVADM_V1_PHASE', v12: 'NOVADM_V1_PHASE', keepsignin: 'KEEP_PHASE', adblock: 'ADBLOCK_PHASE' };

/** '' when the test's result file says it passed, else what went wrong. A crash may leave a file without `ok`. */
function problem(r) {
  if (!r) return 'no result (the app crashed, hung or never started)';
  const bad = Object.entries(r.checks || {}).filter(([, v]) => !v).map(([k]) => k);
  if (bad.length) return `failed checks: ${bad.join(', ')}`;
  const err = r.fatal || r.error;
  if (err) return String(err).split('\n')[0];
  return r.ok === true || r.pass === true || (r.ok === undefined && r.pass === undefined && r.checks) ? '' : 'the result is not ok';
}

/** The report is public: no home folder (user name), no e-mail address. */
const scrub = (text, home = os.homedir()) => text.split(home).join('~').replace(/[\w.%+-]+@[\w-]+(\.[\w-]+)+/g, '<e-mail>');

function summary(results, system) {
  const failed = results.filter((r) => r.state === 'failed');
  const flaky = results.filter((r) => r.state === 'flaky');
  const skipped = results.filter((r) => r.state === 'skipped');
  const list = (rs) => rs.map((r) => `- \`${r.name}\`: ${r.why.slice(0, 300)}`).join('\n');
  return scrub(`### ${system}: ${results.length - failed.length - flaky.length - skipped.length} of ${results.length} passed\n`
    + (failed.length ? `\n**Failed twice (${failed.length})**\n${list(failed)}\n` : '')
    + (flaky.length ? `\n**Flaky: failed, then passed (${flaky.length})**\n${list(flaky)}\n` : '')
    + (skipped.length ? `\n**Skipped (${skipped.length})**\n${list(skipped)}\n` : ''));
}

function killTree(child) {
  try { if (WIN) execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); else process.kill(-child.pid, 'SIGKILL'); } catch {}
}

/** One app start; resolves with its output and what it wrote to its result file. */
function start(name, display, dir, env) {
  return new Promise((resolve) => {
    const tmp = path.join(dir, 't'); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp);
    const electron = require('electron');
    const hook = env.NOVADM_COVERAGE ? ['-r', './tools/in-app-coverage.js'] : [];
    const args = WIN ? [electron, ...hook, '.'] : ['xvfb-run', '-n', String(display), electron, ...hook, '.', '--no-sandbox']; // Ubuntu 24.04 blocks the sandbox of an app that isn't installed
    const child = spawn(args[0], args.slice(1), {
      cwd: root, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, NOVADM_SELFTEST: path.join('tools', `selftest-${name}.js`), NOVADM_USERDATA: path.join(dir, 'u') },
    });
    let log = ''; const add = (d) => { log = (log + d).slice(-200000); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { add(`\nstopped after ${TIMEOUT_MS / 1000} s\n`); killTree(child); }, TIMEOUT_MS);
    let ended = false;
    const done = () => {
      if (ended) return; ended = true;
      clearTimeout(timer); killTree(child);
      let result = null; let text = '';
      try {
        text = fs.readFileSync(path.join(tmp, fs.readdirSync(tmp).find((f) => /^novadm-selftest.*\.json$/.test(f))), 'utf8');
        result = JSON.parse(text);
      } catch {}
      resolve({ result, log: `${log}\n--- result ---\n${text}\n` });
    };
    child.on('error', (e) => { add(String(e)); done(); });
    child.on('exit', done);
  });
}

async function runOnce(name, display, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-st-'));
  let log = ''; let why = ''; let skipped = '';
  for (const phase of TWICE[name] ? ['1', '2'] : ['']) {
    const r = await start(name, display, dir, { ...env, ...(name === 'updater' ? { NOVADM_TEST_AUTOUPDATE: '1' } : {}), ...(phase ? { [TWICE[name]]: phase } : {}) });
    log += r.log; skipped = (r.result && r.result.skipped) || '';
    why = skipped ? '' : problem(r.result);
    if (why) { if (phase) why = `start ${phase}: ${why}`; break; }
  }
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {} // Windows may still hold a file
  return { why, skipped, log };
}

/** Two throwaway certificates for the tests of https pages. */
function certificates() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-tls-'));
  for (const n of ['', '2']) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', path.join(dir, `key${n}.pem`), '-out', path.join(dir, `cert${n}.pem`)], { stdio: 'ignore' });
  return dir;
}

async function main() {
  const args = process.argv.slice(2); const opt = (name, def) => { const i = args.indexOf(name); return i < 0 ? def : args.splice(i, 2)[1]; };
  const jobs = Number(opt('--jobs', 4)); const out = path.resolve(opt('--out', path.join(os.tmpdir(), 'novadm-selftests')));
  const coverage = opt('--coverage', '');
  const all = fs.readdirSync(__dirname).map((f) => /^selftest-(.+)\.js$/.exec(f)).filter(Boolean).map((m) => m[1]).filter((n) => !NOT_TESTS.includes(n));
  const names = args.length ? args : all;
  fs.mkdirSync(out, { recursive: true });
  const results = []; const queue = [...names];
  const tls = certificates();
  const env = { NOVADM_TLS_DIR: tls, ...(coverage ? { NOVADM_COVERAGE: fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-cov-')) } : {}) };
  const runTest = async (name, display) => {
    const first = await runOnce(name, display, env);
    if (!first.why) return { name, state: first.skipped ? 'skipped' : 'ok', why: first.skipped };
    fs.writeFileSync(path.join(out, `${name}.log`), scrub(first.log));
    const second = await runOnce(name, display, env);
    if (second.why) fs.writeFileSync(path.join(out, `${name}-2.log`), scrub(second.log));
    return { name, state: second.why ? 'failed' : 'flaky', why: first.why };
  };
  await Promise.all(Array.from({ length: jobs }, async (_, i) => {
    while (queue.length) { const r = await runTest(queue.shift(), 300 + i); results.push(r); console.log(scrub(`${r.state.padEnd(7)} ${r.name} ${r.why}`)); }
  }));
  fs.rmSync(tls, { recursive: true, force: true });
  if (coverage) { fs.writeFileSync(coverage, JSON.stringify(require('./in-app-coverage').merge(env.NOVADM_COVERAGE))); fs.rmSync(env.NOVADM_COVERAGE, { recursive: true, force: true }); }
  const text = summary(results, WIN ? 'Windows' : 'Linux');
  fs.writeFileSync(path.join(out, 'summary.md'), text);
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ os: WIN ? 'Windows' : 'Linux', tests: results.map(({ name, state }) => ({ name, state })) })); // tools/qc-trends.js counts them
  if (results.some((r) => ['failed', 'flaky'].includes(r.state))) fs.writeFileSync(path.join(out, 'report-issue'), '');
  console.log(`\n${text}`);
  process.exit(results.some((r) => r.state === 'failed') ? 1 : 0);
}

if (require.main === module) main();
module.exports = { problem, scrub, summary };
