'use strict';
// Files the findings of tools/qc.js (code checks, test checks) as GitHub issues a coding agent can fix. Runs only in GitHub workflows on main
// (nightly or by hand), never on a pull request or on a developer's machine.
//   node tools/qc-issues.js <findings.json> [--dry-run]
// One issue per check and file; clean-up and test findings (BY_KIND) get one per check, which lists its files. A finding still there updates its issue; one gone closes it; at most MAX new issues per
// run, the rest listed in one summary issue. Every text passes check-private.js findings() before it is sent: in CI that
// means user folders and e-mail addresses (the owner's own patterns file is git-ignored, so code on main passed it locally).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { findings: privateHits } = require('./check-private');

const MAX = 20;
const CAUGHT = 80; // % of the small breaks a file's tests must catch: below it the file is listed as weakly tested (the owner's decision of 2026-12-23)
const ROWS = 150; // GitHub takes 65,536 characters in an issue
const ROOM = 40000; // for the rows of an issue that lists many files
const BY_KIND = new Set(['lint', 'unused', 'duplicate', 'slop', 'coverage', 'mutation']);
const KIND = { lint: 'Lint findings', unused: 'Unused code', duplicate: 'Copied code', slop: 'Unfinished code',
  'blocker-badlists': 'Bad filter lists:', 'blocker-lists': 'A filter list is broken:', 'blocker-decisions': 'Wrong blocking decisions:', 'blocker-speed': 'Slow ad blocker:',
  'downloads-content': 'Wrong content saved as a download:', 'downloads-sizes': 'Cut downloads:', 'downloads-versions': 'Mixed versions of a file:',
  'downloads-compression': 'Compressed downloads:', 'downloads-disk': 'Disk trouble during a download:', 'downloads-kills': 'Resuming after a crash:', 'downloads-limits': 'Speed limits:',
  fuzz: 'Broken input is not handled:', trend: 'Slower or bigger than the last release:', flaky: 'Unstable test', install: 'Install, update or uninstall problems', package: 'Files the app does not need', accessibility: 'Accessibility problems', screens: 'Broken screens', wording: 'Unclear wording', coverage: 'Untested code', mutation: 'Tests that miss broken code' };
const FIX = {
  lint: 'Fix each line as its rule describes (https://eslint.org/docs/latest/rules/ followed by the rule name): rename a '
    + 'shadowing name, delete a value that is never used, use `console.warn`/`console.error` for logs that must stay.',
  unused: 'Delete what nothing uses; an export used only inside its file leaves `module.exports`. If it is used in a way the '
    + 'check can\'t see (a name built at run time), add it to the exceptions in `knip.json` or `tools/check-unused.js` with '
    + 'a one-line reason.',
  duplicate: 'Keep one copy: move it to a helper both places use. If the two must change separately, say why in a '
    + 'one-line comment above one of them.',
  slop: 'Delete commented-out code (git keeps it), turn a TODO into an issue or do it, give an empty `catch` a one-line '
    + 'reason, and give each test an assert on the result the user sees.',
  blocker: 'Run `node tools/qc-blocker.js` again (it uses today\'s lists). A list that is broken at its source: wait a day, then '
    + 'replace it or leave it out. A list answer that is not a list, or far smaller than the one in use, must never replace it.',
  downloads: 'Run the group again with `node tools/qc-downloads.js --group <name>` (the server for each case is in that file). A '
    + 'download may end only as the exact file or with a clear error, and an unfinished file that can still be resumed is '
    + 'never thrown away for an answer that is not the file.',
  fuzz: 'Run the command at the end of the finding, make the parser answer that input with a clear error (or a safe '
    + 'result) at the place where the value is first read, and add the input to `test/` as a normal test. For "took … ms": '
    + 'the time grows much faster than the input, usually a regular expression that backtracks.',
  trend: 'Find the change since the last release that did it (`git log <last tag>..main -- <file>`, then the same benchmark '
    + 'on the commits between), and undo the cost or say in the changelog why it is worth it.',
  flaky: 'Find out why it depends on timing: replace fixed waits with waiting for the thing itself, and check the app isn\'t '
    + 'the one that is sometimes slow or wrong. More retries are not a fix.',
  install: 'Reproduce it with the steps in `tools/check-install.js` on a throwaway machine (every pull request '
    + 'runs them), then fix `build/installer.nsh` or the `build` part of `package.json`.',
  package: 'Leave the files out with a `!` pattern under `build.files` in `package.json`, then check that the built app '
    + 'still starts and `npm run dist` passes. Keep licence texts.',
  accessibility: 'Give the control the name, size, colours or keyboard access its rule asks for (rule names: '
    + 'https://dequeuniversity.com/rules/axe/4.14/ followed by the name; the last ones are NovaDM\'s own, tools/ui-audit.js). '
    + 'Check both themes, and that Windows screen readers and the mouse still work as before.',
  screens: 'Open the screen the way `tools/compare-screens.js` does and fix the error, or that script if the screen moved.',
  wording: 'Rewrite the sentence in plain words: what happened, and what the user can do.',
  coverage: 'Add a unit test in `test/` that runs these lines and checks their result. Code that only runs inside Electron '
    + 'needs a small seam (pass the Electron object in) or an in-app self-test in `tools/selftest-*.js`.',
  mutation: `Listed are the files whose tests catch less than ${CAUGHT} % of such breaks; above that a file is good enough. Each line names a small change to the code that every test still passes. Add or sharpen a test so it fails `
    + 'for that change (an assert on the exact value, the edge case or the error), or delete the code if it does nothing.',
};
// What each group of checks runs: its label and how to rerun it locally.
const GROUP = {
  blocker: { label: 'qc:blocker', name: 'ad-blocker checks', run: 'node tools/qc-blocker.js' },
  downloads: { label: 'qc:downloads', name: 'download checks', run: 'node tools/qc-downloads.js' },
  hostile: { label: 'qc:hostile', name: 'hostile-input checks', run: 'node tools/qc-fuzz.js' },
  speed: { label: 'qc:speed', name: 'nightly trends', run: 'node tools/qc-trends.js measure --old <last tag>' },
  release: { label: 'qc:release', name: 'release checks', run: 'node tools/check-package.js <app.asar>' }, // the install test: FIX.install
  ui: { label: 'qc:ui', name: 'UI checks', run: 'node tools/qc.js ui' },
  code: { label: 'qc:code', name: 'code checks', run: 'node tools/qc.js code' },
  tests: { label: 'qc:tests', name: 'test checks', run: 'node tools/qc.js tests (coverage) or node tools/qc.js mutation --files <file>' },
};
const marker = (key) => `<!-- qc-key: ${key} -->`;
const keyOf = (body) => (/<!-- qc-key: (.+?) -->/.exec(body || '') || [])[1];
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** One issue for all files of a kind. missing: files this run could not check to the end, so nobody reads them as fixed. */
function kindIssue(check, list, { repo, commit, group, missing = [] }) {
  const files = new Map();
  for (const f of list) files.set(f.file, (files.get(f.file) || 0) + 1);
  list.sort((a, b) => files.get(b.file) - files.get(a.file) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const rows = []; let size = 0;
  for (const f of list) {
    const message = privateHits(f.message).length ? '(left out: it has personal data)' : cell(f.message).slice(0, 220);
    const row = `| [${f.file} L${f.line}](https://github.com/${repo}/blob/${commit}/${f.file}#L${f.line}) | ${cell(f.rule)} | ${message} |`;
    if ((size += row.length + 1) > ROOM) break;
    rows.push(row);
  }
  const body = [
    marker(check),
    `The ${GROUP[group].name} found ${list.length} problem(s) of this kind in ${files.size} file(s) at commit ${commit.slice(0, 7)}.`,
    '',
    `**Files:** ${[...files].sort((a, b) => b[1] - a[1]).map(([f, n]) => `\`${f}\` (${n})`).join(', ')}`,
    ...(missing.length ? ['', `**Not checked to the end this time**, so not listed and not known to be fixed: ${missing.map((f) => `\`${f}\``).join(', ')}`] : []),
    '',
    '| Where | Rule | Problem |',
    '|---|---|---|',
    ...rows,
    ...(list.length > rows.length ? ['', `… and ${list.length - rows.length} more; the command below lists them all.`] : []),
    '',
    `**Suggested fix:** ${FIX[check]}`,
    '',
    `**How to check:** \`npm ci\`, then \`${GROUP[group].run}\` lists every finding.`,
    '',
    '**Done when:** the checks report nothing of this kind. Every run on main updates this list, and closes the issue when it is empty.',
    '',
    'Fix a few files at a time, as normal NovaDM changes with a test that fails first wherever behaviour changes.',
  ].join('\n');
  return { key: check, title: `${KIND[check]} (${files.size} file${files.size === 1 ? '' : 's'})`, body, severity: list.some((f) => f.severity === 'medium') ? 'medium' : 'low', count: list.length };
}

/** Groups findings into issues: { key, title, body, severity, count }. */
function issuesFor(findings, { repo, commit, group = 'code', missing = [] }) {
  const groups = new Map();
  for (const f of findings) {
    const key = BY_KIND.has(f.check) ? f.check : f.check === 'fuzz' ? `fuzz-${f.rule}:${f.file}` : `${f.check}:${f.file}`; // one per parser: two can share a file
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return [...groups].map(([key, list]) => {
    if (BY_KIND.has(key)) return kindIssue(key, list, { repo, commit, group, missing });
    const { check, file } = list[0];
    list.sort((a, b) => a.line - b.line);
    const link = (f) => `[${f.file === file ? '' : f.file}L${f.line}](https://github.com/${repo}/blob/${commit}/${f.file}#L${f.line})`;
    const severity = list.some((f) => f.severity === 'medium') ? 'medium' : 'low';
    const body = [
      marker(key),
      `The ${GROUP[group].name} found ${list.length} problem(s) in \`${file}\` at commit ${commit.slice(0, 7)}.`,
      '',
      '| Line | Rule | Problem |',
      '|---|---|---|',
      ...list.slice(0, ROWS).map((f) => `| ${link(f)} | ${cell(f.rule)} | ${cell(f.message).slice(0, group === 'hostile' ? 500 : 220)} |`),
      ...(list.length > ROWS ? ['', `… and ${list.length - ROWS} more; the command below lists them all.`] : []),
      '',
      `**Suggested fix:** ${FIX[check] || FIX[check.split('-')[0]]}`,
      '',
      `**How to check:** \`npm ci\`, then \`${GROUP[group].run}\` lists every finding; this file's are the ones above.`,
      '',
      group === 'hostile' ? '**Done when:** that input is handled and is a test in `test/`. Close this issue by hand: the input is random, so a run that finds nothing proves nothing.'
        : `**Done when:** the checks report nothing for \`${file}\`. The next run on main then closes this issue.`,
      '',
      'Fix it as a normal NovaDM change: its own pull request, and a test that fails first wherever behaviour changes.',
    ].join('\n');
    return { key, title: `${KIND[check]}${check === 'fuzz' ? ` ${list[0].rule}` : ''} in ${file}`, body, severity, count: list.length };
  });
}

// The commit changes every night: leave it (and the links' commit) out when deciding whether an issue needs an edit.
const plain = (s) => s.replace(/at commit \w+\./, '').replace(/\/blob\/\w+\//g, '/blob//');
const same = (a, b) => plain(a) === plain(b);

/** What to do on GitHub, given the wanted issues and the open ones: { create, update, close, summary }. */
// ours(key): whether this run checked what the issue is about, so it may close it (the coverage run doesn't close
// mutation issues; a mutation job that failed doesn't close its file's issues). all: also the ones held back for
// personal data, which aren't fixed.
function plan(wanted, open, max = MAX, all = wanted, ours = () => true, summaryKey = 'summary') {
  const byKey = new Map(open.filter((i) => keyOf(i.body)).map((i) => [keyOf(i.body), i]));
  const fresh = wanted.filter((w) => !byKey.has(w.key))
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'medium' ? -1 : 1));
  // A fuzz issue keeps the input it was opened with: another night finds another one.
  const update = wanted.filter((w) => byKey.has(w.key) && !w.key.startsWith('fuzz-') && !same(byKey.get(w.key).body, w.body)).map((w) => ({ ...w, number: byKey.get(w.key).number }));
  const keys = new Set(all.map((w) => w.key));
  const close = open.filter((i) => keyOf(i.body) && !keyOf(i.body).startsWith('summary') && ours(keyOf(i.body)) && !keys.has(keyOf(i.body)));
  const waiting = fresh.slice(max);
  const summary = {
    number: byKey.get(summaryKey)?.number,
    body: waiting.length ? [marker(summaryKey), `${waiting.length} more problem group(s) wait for an issue (at most ${max} new issues a night):`, '',
      ...waiting.map((w) => `- ${w.title} (${w.count}, ${w.severity})`)].join('\n') : null,
  };
  return { create: fresh.slice(0, max), update, close, summary };
}

/** Which open issues a run may close: those of its checks, for the files it checked to the end. */
function closable({ checks = null, files = null, missing = [] }) {
  return (key) => {
    const [check, ...rest] = key.split(':'); const file = rest.join(':');
    if (checks && !checks.includes(check)) return false;
    if (BY_KIND.has(check)) return !!file || !missing.length; // with a file: from when each file had its own issue
    return !files || files.includes(file) || (files.length > 0 && !fs.existsSync(path.join(__dirname, '..', file))); // a deleted file's issue is done
  };
}

/** Files whose every piece ("file:1-150") reported: a piece that failed or timed out must not close the file's issues. */
function complete(done, expected) {
  const fileOf = (piece) => piece.replace(/:\d+-\d+$/, '');
  const missing = new Set(expected.filter((x) => !done.includes(x)).map(fileOf));
  return [...new Set(expected.map(fileOf))].filter((f) => !missing.has(f));
}

/** Files whose tests catch less than CAUGHT % of the small breaks, all pieces of a file ({ file: [caught, all] }) added up. */
function weak(scores) {
  const sum = new Map();
  for (const s of scores) for (const [f, [caught, all]] of Object.entries(s)) { const t = sum.get(f) || [0, 0]; sum.set(f, [t[0] + caught, t[1] + all]); }
  return [...sum].filter(([, [caught, all]]) => caught * 100 < CAUGHT * all).map(([f]) => f);
}

/** Reads one findings file, or with --merge every findings.json under a folder (one per weekly mutation job). */
function load(argv) {
  if (argv[2] !== '--merge') return JSON.parse(fs.readFileSync(argv[2], 'utf8'));
  const parts = fs.readdirSync(argv[3], { recursive: true }).filter((f) => path.basename(f) === 'findings.json')
    .map((f) => JSON.parse(fs.readFileSync(path.join(argv[3], f), 'utf8')));
  if (!parts.length) throw new Error('no findings to merge');
  if (!parts[0].checks.includes('mutation')) {
    // One part per system: with one missing, nothing may be closed.
    const expect = Number(argv[argv.indexOf('--expect') + 1]) || 1;
    return { ...parts[0], checks: [...new Set(parts.flatMap((p) => p.checks))], files: parts.length < expect ? [] : null, findings: parts.flatMap((p) => p.findings) };
  }
  const expected = require('./qc').shards();
  const files = complete(parts.flatMap((p) => p.files), expected);
  const missing = [...new Set(expected.map((x) => x.replace(/:\d+-\d+$/, '')))].filter((f) => !files.includes(f));
  const low = weak(parts.map((p) => p.scores || {}));
  // A file with a missing piece is named, not listed: its list would be short.
  return { ...parts[0], files, missing, findings: parts.flatMap((p) => p.findings).filter((f) => files.includes(f.file) && low.includes(f.file)) };
}

function main() {
  const dry = process.argv.includes('--dry-run');
  if (!process.argv[2]) { console.error('usage: node tools/qc-issues.js (<findings.json> | --merge <folder> [--expect <parts>]) [--dry-run]'); process.exit(2); }
  const { commit, findings, group = 'code', checks = null, files = null, missing = [] } = load(process.argv);
  const ours = closable({ checks, files, missing });
  const { label, name } = GROUP[group];
  // The first code run named its summary issue 'summary': keep that key so it isn't left open.
  const summaryKey = group === 'code' ? 'summary' : `summary:${(checks || []).join('+')}`;
  const repo = process.env.GITHUB_REPOSITORY || 'owner/repo';
  const all = issuesFor(findings, { repo, commit, group, missing });
  const wanted = all.filter((w) => {
    const hits = privateHits(w.title + '\n' + w.body);
    if (hits.length) console.log(`::warning::left out an issue whose text has personal data (${w.key.split(':')[0]})`);
    return !hits.length;
  });
  if (dry) {
    const p = plan(wanted, []);
    console.log(`would open ${p.create.length}, list ${wanted.length - p.create.length} in the summary issue`);
    for (const w of p.create) console.log(`  [${w.severity}] ${w.title} (${w.count})`);
    return;
  }
  const gh = (args, input) => execFileSync('gh', [...args, '--repo', repo], { encoding: 'utf8', input });
  for (const [l, color, text] of [[label, '5319e7', `Found by the nightly ${name}`], ['qc:severity-medium', 'd93f0b', 'Can make the app misbehave'],
    ['qc:severity-low', 'c5def5', 'Clutter: costs reading time']]) gh(['label', 'create', l, '--color', color, '--description', text, '--force']);
  const open = JSON.parse(gh(['issue', 'list', '--label', label, '--state', 'open', '--limit', '1000', '--json', 'number,body']));
  const p = plan(wanted, open, MAX, all, ours, summaryKey);
  const number = new Map(open.map((i) => [keyOf(i.body), i.number]));
  for (const w of p.create) number.set(w.key, gh(['issue', 'create', '--title', w.title, '--label', `${label},qc:severity-${w.severity}`, '--body-file', '-'], w.body).trim().split('/').pop());
  for (const w of p.update) {
    const other = w.severity === 'medium' ? 'low' : 'medium';
    gh(['issue', 'edit', String(w.number), '--title', w.title, '--add-label', `qc:severity-${w.severity}`, '--remove-label', `qc:severity-${other}`, '--body-file', '-'], w.body);
  }
  for (const i of p.close) {
    const [check, file] = keyOf(i.body).split(':');
    const now = BY_KIND.has(check) && file && all.some((w) => w.key === check); // moved, not fixed
    if (now && !number.has(check)) continue;
    gh(['issue', 'close', String(i.number), '--comment', now ? `Not lost: clean-up and test findings now have one issue per kind instead of one per file. What is still open for this file is listed in #${number.get(check)}.`
      : `No longer found by the ${name} at commit ${commit.slice(0, 7)}.`]);
  }
  if (p.summary.body && p.summary.number) gh(['issue', 'edit', String(p.summary.number), '--body-file', '-'], p.summary.body);
  else if (p.summary.body) gh(['issue', 'create', '--title', `${name[0].toUpperCase() + name.slice(1)} (${(checks || [group]).join(', ')}): more problems waiting for an issue`, '--label', label, '--body-file', '-'], p.summary.body);
  else if (p.summary.number) gh(['issue', 'close', String(p.summary.number), '--comment', 'Every problem now has its own issue.']);
  console.log(`issues: ${p.create.length} opened, ${p.update.length} updated, ${p.close.length} closed`);
}

if (require.main === module) main();

module.exports = { issuesFor, plan, keyOf, complete, closable, weak };
