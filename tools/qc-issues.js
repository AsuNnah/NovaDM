'use strict';
// Files the findings of tools/qc.js as GitHub issues a coding agent can fix. Runs only in GitHub workflows on main
// (nightly or by hand), never on a pull request or on a developer's machine.
//   node tools/qc-issues.js <findings.json> [--dry-run]
// One issue per check and file. A finding still there updates its issue; one gone closes it; at most MAX new issues per
// run, the rest listed in one summary issue. Every text passes check-private.js findings() before it is sent: in CI that
// means user folders and e-mail addresses (the owner's own patterns file is git-ignored, so code on main passed it locally).
const fs = require('fs');
const { execFileSync } = require('child_process');
const { findings: privateHits } = require('./check-private');

const MAX = 20;
const LABEL = 'qc:code';
const KIND = { lint: 'Lint findings', unused: 'Unused code', duplicate: 'Copied code', slop: 'Unfinished code' };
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
};
const marker = (key) => `<!-- qc-key: ${key} -->`;
const keyOf = (body) => (/<!-- qc-key: (.+?) -->/.exec(body || '') || [])[1];
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Groups findings into issues: { key, title, body, severity, count }. */
function issuesFor(findings, { repo, commit }) {
  const groups = new Map();
  for (const f of findings) {
    const key = `${f.check}:${f.file}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return [...groups].map(([key, list]) => {
    const { check, file } = list[0];
    list.sort((a, b) => a.line - b.line);
    const link = (f) => `[${f.file === file ? '' : f.file}L${f.line}](https://github.com/${repo}/blob/${commit}/${f.file}#L${f.line})`;
    const severity = list.some((f) => f.severity === 'medium') ? 'medium' : 'low';
    const body = [
      marker(key),
      `The nightly code checks (\`tools/qc.js code\`) found ${list.length} problem(s) in \`${file}\` at commit ${commit.slice(0, 7)}.`,
      '',
      '| Line | Rule | Problem |',
      '|---|---|---|',
      ...list.map((f) => `| ${link(f)} | ${cell(f.rule)} | ${cell(f.message)} |`),
      '',
      `**Suggested fix:** ${FIX[check]}`,
      '',
      '**How to check:** `npm ci`, then `node tools/qc.js code` lists every finding; this file\'s are the ones above.',
      '',
      `**Done when:** the checks report nothing for \`${file}\`. The next nightly run then closes this issue.`,
      '',
      'Fix it as a normal NovaDM change: its own pull request, and a test that fails first wherever behaviour changes.',
    ].join('\n');
    return { key, title: `${KIND[check]} in ${file}`, body, severity, count: list.length };
  });
}

// The commit changes every night: leave it (and the links' commit) out when deciding whether an issue needs an edit.
const plain = (s) => s.replace(/at commit \w+\./, '').replace(/\/blob\/\w+\//g, '/blob//');
const same = (a, b) => plain(a) === plain(b);

/** What to do on GitHub, given the wanted issues and the open ones: { create, update, close, summary }. */
function plan(wanted, open, max = MAX, all = wanted) { // all: also the ones held back, which aren't fixed
  const byKey = new Map(open.filter((i) => keyOf(i.body)).map((i) => [keyOf(i.body), i]));
  const fresh = wanted.filter((w) => !byKey.has(w.key))
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'medium' ? -1 : 1));
  const update = wanted.filter((w) => byKey.has(w.key) && !same(byKey.get(w.key).body, w.body)).map((w) => ({ ...w, number: byKey.get(w.key).number }));
  const keys = new Set(all.map((w) => w.key));
  const close = open.filter((i) => keyOf(i.body) && keyOf(i.body) !== 'summary' && !keys.has(keyOf(i.body)));
  const waiting = fresh.slice(max);
  const summary = {
    number: byKey.get('summary')?.number,
    body: waiting.length ? [marker('summary'), `${waiting.length} more problem group(s) wait for an issue (at most ${max} new issues a night):`, '',
      ...waiting.map((w) => `- ${w.title} (${w.count}, ${w.severity})`)].join('\n') : null,
  };
  return { create: fresh.slice(0, max), update, close, summary };
}

function main() {
  const file = process.argv[2];
  const dry = process.argv.includes('--dry-run');
  if (!file) { console.error('usage: node tools/qc-issues.js <findings.json> [--dry-run]'); process.exit(2); }
  const { commit, findings } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const repo = process.env.GITHUB_REPOSITORY || 'owner/repo';
  const all = issuesFor(findings, { repo, commit });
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
  for (const [name, color, text] of [[LABEL, '5319e7', 'Found by the nightly code checks'], ['qc:severity-medium', 'd93f0b', 'Can make the app misbehave'],
    ['qc:severity-low', 'c5def5', 'Clutter: costs reading time']]) gh(['label', 'create', name, '--color', color, '--description', text, '--force']);
  const open = JSON.parse(gh(['issue', 'list', '--label', LABEL, '--state', 'open', '--limit', '1000', '--json', 'number,body']));
  const p = plan(wanted, open, MAX, all);
  for (const w of p.create) gh(['issue', 'create', '--title', w.title, '--label', `${LABEL},qc:severity-${w.severity}`, '--body-file', '-'], w.body);
  for (const w of p.update) {
    const other = w.severity === 'medium' ? 'low' : 'medium';
    gh(['issue', 'edit', String(w.number), '--title', w.title, '--add-label', `qc:severity-${w.severity}`, '--remove-label', `qc:severity-${other}`, '--body-file', '-'], w.body);
  }
  for (const i of p.close) gh(['issue', 'close', String(i.number), '--comment', `No longer found by the code checks at commit ${commit.slice(0, 7)}.`]);
  if (p.summary.body && p.summary.number) gh(['issue', 'edit', String(p.summary.number), '--body-file', '-'], p.summary.body);
  else if (p.summary.body) gh(['issue', 'create', '--title', 'Code checks: more problems waiting for an issue', '--label', LABEL, '--body-file', '-'], p.summary.body);
  else if (p.summary.number) gh(['issue', 'close', String(p.summary.number), '--comment', 'Every problem now has its own issue.']);
  console.log(`issues: ${p.create.length} opened, ${p.update.length} updated, ${p.close.length} closed`);
}

if (require.main === module) main();

module.exports = { issuesFor, plan, keyOf };
