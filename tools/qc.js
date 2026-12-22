'use strict';
// Quality checks for GitHub workflows. Report only: always exits 0 unless a check itself can't run.
//   node tools/qc.js code [--base <git ref>] [--out findings.json]
// With --base (a pull request): only findings on lines the change adds, as warnings on the PR.
// Without: every finding, for tools/qc-issues.js to file as issues.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

// Findings that can make the app misbehave; the rest is clutter that costs reading time.
const MEDIUM = new Set(['no-undef', 'no-self-compare', 'no-dupe-else-if', 'no-constant-binary-expression', 'no-constant-condition',
  'no-useless-assignment', 'preserve-caught-error', 'no-unreachable', 'no-unreachable-loop', 'no-fallthrough', 'eqeqeq',
  'placeholder', 'test-without-assert', 'ipc-missing', 'event-unsent', 'unlisted', 'unresolved']);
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

function knip() {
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
  const report = path.join(dir, 'jscpd-report.json');
  if (!fs.existsSync(report)) throw new Error(`jscpd did not run: ${(r.stderr || r.stdout).slice(0, 500)}`);
  const dups = JSON.parse(fs.readFileSync(report, 'utf8')).duplicates || [];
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

async function main() {
  if (process.argv[2] !== 'code') { console.error('usage: node tools/qc.js code [--base <ref>] [--out file]'); process.exit(2); }
  const base = arg('--base');
  if (base) process.env.QC_CHANGED = '1'; // new code also gets the rules old code was never held to
  const js = git('ls-files', '--', '*.js').split('\n').filter(Boolean);
  const all = [...await lint(js), ...knip(), ...unused(), ...duplicates(git('ls-files', '--', '*.js', '*.css', '*.html').split('\n').filter(Boolean))];
  const shown = base ? all.filter((f) => touches(f, changedLines(base))) : all;
  for (const f of shown) console.log(annotation(f));
  const text = summary(shown, base ? 'Code checks on the lines this change adds' : 'Code checks on the whole repository');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
  else console.log(text);
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: git('rev-parse', 'HEAD').trim(), findings: shown }, null, 1));
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });

module.exports = { changedLines, touches, annotation };
