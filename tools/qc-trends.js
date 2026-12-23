'use strict';
// Speed and memory of main against the last release, and tests that pass only sometimes. Report only.
//   node tools/qc-trends.js measure --old <tag> [--rounds 6] [--history file.json] [--out findings.json]
//     Both versions run the same benchmarks in turn on this machine, so a slow machine slows both. The first round only
//     warms up. A number more than 10 % worse two runs in a row (the history file) is a finding.
//   node tools/qc-trends.js flaky <folder with nightly reports> [--out findings.json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { git, arg, annotation } = require('./qc');

const root = path.join(__dirname, '..');
/** The middle one, or the mean of the middle two. */
const median = (a) => { const s = a.filter((x) => typeof x === 'number').sort((x, y) => x - y); const m = s.length / 2; return s.length ? (s[Math.floor(m)] + s[Math.ceil(m) - 1]) / 2 : null; };

// What each number is, where a change of it starts, and the smallest difference worth a word.
const HTTP = 'src/main/download/http.js';
const NUMBERS = {
  'capped-100m.ms': ['100 MB, each connection capped', HTTP, 100], 'latency-100m.ms': ['100 MB from a far server', HTTP, 100],
  'slowconn-32m.ms': ['one connection in three slow', HTTP, 150], 'maxconns-50m.ms': ['server allows 2 connections', HTTP, 150],
  'drops-50m.ms': ['connections that drop', HTTP, 100], 'fast-256m.ms': ['256 MB from a fast server', HTTP, 100], 'small-256k.ms': ['a small file', HTTP, 10],
  'drops-50m.extraPercent': ['bytes fetched twice when connections drop (%)', HTTP, 2],
  'process.cpuMs': ['processor time of the downloads (ms)', HTTP, 1500], 'process.peakMB': ['peak memory of the downloads (MB)', HTTP, 20],
  'uiperf.panelOpenMs.median': ['opening the menu (ms)', 'src/ui/panel.js', 20], 'uiperf.uiMemoryMB': ['memory of the toolbar and panels (MB)', 'src/ui/chrome.js', 10],
  'biglist.numbers.openMs': ['opening 1,000 downloads (ms)', 'src/ui/downloads.js', 150], 'biglist.numbers.updateBlockMs': ['longest freeze while 1,000 downloads update (ms)', 'src/ui/downloads.js', 30],
};
const pick = (o, dotted) => dotted.split('.').reduce((x, k) => (x == null ? null : x[k]), o);
// "capped-100m.ms": the scenario's name has no dot, so splitting is safe.

function bench(dir) {
  const out = path.join(os.tmpdir(), `novadm-bench-${process.pid}.json`);
  spawnSync(process.execPath, ['tools/bench-http.js', '1', 'fast-256m,capped-100m,latency-100m,slowconn-32m,maxconns-50m,drops-50m,small-256k'], { cwd: dir, stdio: 'ignore', timeout: 10 * 60000, env: { ...process.env, OUT: out } });
  try { return JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return {}; } finally { fs.rmSync(out, { force: true }); } // no file: the run failed
}

function inApp(dir, name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-trend-'));
  spawnSync('xvfb-run', ['-a', process.execPath, path.join(dir, 'node_modules', 'electron', 'cli.js'), '.', '--no-sandbox'], { cwd: dir, stdio: 'ignore', timeout: 3 * 60000,
    env: { ...process.env, TMPDIR: tmp, NOVADM_SELFTEST: `tools/selftest-${name}.js`, NOVADM_USERDATA: path.join(tmp, 'u') } });
  try { return JSON.parse(fs.readFileSync(path.join(tmp, `novadm-selftest-${name}.json`), 'utf8')); } catch { return {}; } finally { fs.rmSync(tmp, { recursive: true, force: true }); } // as above
}

const round = (dir) => ({ ...bench(dir), uiperf: inApp(dir, 'uiperf'), biglist: inApp(dir, 'biglist') });

/** { name: [old, now] } medians of the rounds, without numbers either side lacks. */
/** The numbers a version gave no answer for. */
const notMeasured = (rounds) => Object.keys(NUMBERS).filter((k) => median(rounds.map((r) => pick(r, k))) === null);

function medians(oldRounds, newRounds) {
  const out = {};
  for (const k of Object.keys(NUMBERS)) {
    const a = median(oldRounds.map((r) => pick(r, k))); const b = median(newRounds.map((r) => pick(r, k)));
    if (a !== null && b !== null) out[k] = [a, b];
  }
  return out;
}

/** The lockfile's packages, without NovaDM's own entry (its version differs in every release). */
const packagesOf = (dir) => JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).packages, '': 0 });

const worse = (k, [a, b]) => b > a * 1.1 && b - a >= NUMBERS[k][2];

/** Findings: worse in the newest entry and in the one before it, both against the same release. */
function trendFindings(history) {
  const [prev, last] = history.slice(-2);
  if (!last || prev.old !== last.old) return [];
  return Object.entries(last.numbers).filter(([k, v]) => worse(k, v) && prev.numbers[k] && worse(k, prev.numbers[k])).map(([k, [a, b]]) => ({
    check: 'trend', rule: k, file: NUMBERS[k][1], line: 1, severity: 'medium',
    message: `${NUMBERS[k][0]}: ${a} in ${last.old}, ${b} on main (+${a ? Math.round((b / a - 1) * 100) : 100} %), also the run before.`,
  }));
}

/** Findings for nightly reports [{ os, tests: [{ name, state }] }], oldest first: tests that needed a second try or failed twice or more, also lately. */
function flakyFindings(reports) {
  const by = new Map();
  const recent = new Set(reports.slice(-14)); // about the last week, two systems a night
  for (const r of reports) {
    for (const t of r.tests) {
      const k = `${t.name}|${r.os}`;
      const c = by.get(k) || by.set(k, { runs: 0, flaky: 0, failed: 0 }).get(k);
      if (t.state === 'skipped') continue;
      c.runs++;
      if (c[t.state] !== undefined) { c[t.state]++; if (recent.has(r)) c.lately = true; }
    }
  }
  return [...by].filter(([, c]) => c.lately && c.flaky + c.failed >= 2 && c.failed < c.runs).map(([k, c]) => {
    const [name, system] = k.split('|');
    return { check: 'flaky', rule: 'unstable', file: `tools/selftest-${name}.js`, line: 1, severity: 'low', message: `${system}: of the last ${c.runs} nights, ${c.flaky} needed a second try and ${c.failed} failed.` };
  });
}

function finish(findings, text, checks) {
  for (const f of findings) console.log(annotation(f));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`); else console.log(text);
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), group: 'speed', checks, findings }));
}

function measure() {
  const tag = arg('--old');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-old-'));
  const old = path.join(dir, 'app');
  git('worktree', 'add', '--detach', old, tag);
  const oldRounds = []; const newRounds = [];
  try {
    // The old version with its own Electron and packages: with today's, a slower one of those would never show.
    if (packagesOf(old) === packagesOf(root)) fs.symlinkSync(path.join(root, 'node_modules'), path.join(old, 'node_modules'), 'junction');
    else for (const args of [['npm', 'ci'], [process.execPath, 'node_modules/electron/install.js']]) execFileSync(args[0], args.slice(1), { cwd: old, stdio: 'inherit' });
    fs.cpSync(path.join(root, 'tools'), path.join(old, 'tools'), { recursive: true }); // the same benchmarks for both
    execFileSync(process.execPath, ['tools/build-ui-preload.js'], { cwd: old, stdio: 'ignore' });
    // An even number: each version goes first equally often. With three, the new one ran second twice, and the second place is slower.
    const rounds = 2 * Math.ceil(Number(arg('--rounds', 6)) / 2);
    for (let i = 0; i <= rounds; i++) {
      const [a, b] = i % 2 ? [round(old), round(root)] : [round(root), round(old)].reverse();
      if (i) { oldRounds.push(a); newRounds.push(b); }
      console.log(`round ${i}${i ? '' : ' (warm-up, not counted)'} done`);
    }
  } finally {
    git('worktree', 'remove', '--force', old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const numbers = medians(oldRounds, newRounds);
  const missing = Object.keys(NUMBERS).filter((k) => !numbers[k]); const broken = notMeasured(newRounds); // a new benchmark the last release can't run is no error
  let history = [];
  const file = arg('--history');
  try { history = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} // the first run has none
  history = [...history, { at: new Date().toISOString().slice(0, 16), commit: git('rev-parse', '--short', 'HEAD').trim(), old: tag, numbers }].slice(-90);
  if (file) fs.writeFileSync(file, JSON.stringify(history, null, 1));
  const rows = Object.entries(numbers).map(([k, [a, b]]) => `| ${NUMBERS[k][0]} | ${a} | ${b} | ${a ? `${b >= a ? '+' : ''}${Math.round((b / a - 1) * 100)} %` : ''}${worse(k, [a, b]) ? ' ⚠' : ''} |`);
  if (!file) for (const [k, v] of Object.entries(numbers)) if (worse(k, v)) console.log(`::warning title=QC speed::${NUMBERS[k][0]}: ${v[0]} in ${tag}, ${v[1]} here. One look on a busy machine can be chance: look again if the change could do this.`);
  finish(trendFindings(history), `### main against ${tag}\n\n| | ${tag} | main | |\n|---|---|---|---|\n${rows.join('\n')}\n${missing.length ? `\nNot measured (a benchmark gave no answer): ${missing.join(', ')}\n` : ''}`, !missing.length && history.at(-2)?.old === tag && Object.keys(NUMBERS).every((k) => history.at(-2).numbers[k]) ? ['trend'] : []); // only a complete second look may close an issue
  if (broken.length) { console.log(`::error::Not measured, a benchmark gave no answer: ${broken.join(', ')}`); process.exit(1); } // a missing number is a broken check, not a good result
}

if (require.main === module) {
  if (process.argv[2] === 'measure' && arg('--old')) measure();
  else if (process.argv[2] === 'flaky') {
    // One folder a night, named after its run (the numbers grow).
    const nights = fs.readdirSync(process.argv[3]).sort((a, b) => Number(a) - Number(b));
    const reportsOf = (night) => fs.readdirSync(path.join(process.argv[3], night), { recursive: true }).filter((f) => path.basename(f) === 'results.json').map((f) => JSON.parse(fs.readFileSync(path.join(process.argv[3], night, f), 'utf8')));
    const reports = nights.flatMap(reportsOf);
    // Weekly runs leave no report, so one of the last three must have some.
    if (!nights.slice(-3).flatMap(reportsOf).length) { console.error('the newest nightly runs have no report to read'); process.exit(1); }
    if (reports.length < 10) { console.log(`only ${reports.length} nightly reports yet: too few to judge`); process.exit(0); }
    finish(flakyFindings(reports), `### Unstable tests: ${reports.length} nightly reports read\n`, ['flaky']);
  } else { console.error('usage: node tools/qc-trends.js measure --old <tag> | flaky <folder>'); process.exit(2); }
}

module.exports = { medians, notMeasured, trendFindings, flakyFindings };
