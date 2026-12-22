'use strict';
// Marks a poisoned change leaves, looked for in what a pull request adds. The workflow and this file come from the base
// branch (qc-supply.yml) and the pull request is only read as git data, so it can't switch off the scan that judges it.
//   node tools/check-supply.js --base <ref> --head <ref>
const { execFileSync } = require('child_process');

// Characters that make code read differently from how it runs: direction switches and invisible letters.
const HIDDEN = /[\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF\u{E0000}-\u{E007F}]/u;

/** Findings for one added line. */
function scanLine(file, line, text) {
  const out = [];
  const add = (rule, message) => out.push({ check: 'supply', rule, file, line, message, severity: 'medium' });
  const code = /\.(c?js|mjs|ts|json|ya?ml|sh|html|cmd|ps1|nsh)$/.test(file) && file !== 'package-lock.json';
  if (code && HIDDEN.test(text)) add('hidden-characters', 'Invisible or direction-changing characters: the line may run differently from how it reads.');
  if (code && /\S\s{100,}\S/.test(text)) add('far-right-code', 'Code pushed far to the right, out of sight of a reviewer.');
  if (code && text.length > 3000) add('very-long-line', `A line of ${text.length} characters: nobody can review it.`);
  if (/\.(c?js|mjs|sh|cmd|ps1|nsh|ya?ml)$/.test(file)) {
    if (/\b(eval|Function)\s*\(.*(atob|base64|fromCharCode)|(atob|fromCharCode|base64).*\b(eval|Function)\s*\(/.test(text)) add('decoded-code', 'Runs code it first decodes.');
    if (/(curl|wget|iwr|Invoke-WebRequest)[^|;]*\|\s*(ba|z)?sh\b|\biex\b.*(iwr|DownloadString)/i.test(text)) add('piped-download', 'Runs a downloaded script without checking it.');
  }
  if (/^\.github\/workflows\//.test(file)) {
    const uses = /^\s*(?:- )?uses:\s*([^\s#]+)/.exec(text);
    if (uses && !uses[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(uses[1])) add('unpinned-action', `\`${uses[1]}\` is not pinned to a commit.`);
    if (/^\s*(- )?pull_request_target\b/.test(text) || /\bon:.*pull_request_target/.test(text)) add('pull-request-target', 'pull_request_target gives a stranger\'s pull request the repository\'s rights.');
    if (/\$\{\{[^}]*\bsecrets\b(?!\.GITHUB_TOKEN)|\bsecrets:\s*inherit/.test(text)) add('new-secret', 'A workflow uses a repository secret.');
  }
  if (file === 'package.json' && /"(pre|post)?install"\s*:|"prepare"\s*:/.test(text)) add('install-script', 'A script that runs by itself at npm install was added or changed.');
  if (file === 'package-lock.json' && /"hasInstallScript": true/.test(text)) add('install-script', 'A new package runs its own script when it is installed.');
  if (file === 'package-lock.json' && /"resolved": "(?!https:\/\/registry\.npmjs\.org\/)/.test(text)) add('other-registry', 'A package comes from somewhere other than the npm registry.');
  if (/^\.vscode\/|\.code-workspace$/.test(file) && /folderOpen/.test(text)) add('editor-task', 'An editor task that runs when the folder is opened.');
  return out;
}

/** Findings for `git diff -U0` text. */
function scanDiff(diff) {
  const out = [];
  let file = null; let n = 0; let prev = '';
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ') && prev.startsWith('--- ')) file = l === '+++ /dev/null' ? null : l.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, '$1').slice(2); // git quotes special names
    else if (/^@@ /.test(l)) n = Number(/\+(\d+)/.exec(l)[1]);
    else if (l.startsWith('+') && file) out.push(...scanLine(file, n++, l.slice(1)));
    const bin = /^Binary files .* and b\/(.+) differ$/.exec(l);
    if (bin && !/\.(png|ico|svg|woff2|jpg|webp)$/.test(bin[1])) out.push({ check: 'supply', rule: 'binary', file: bin[1], line: 1, message: 'A binary file nobody can read in the review.', severity: 'medium' });
    prev = l;
  }
  return out;
}

if (require.main === module) {
  const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
  const { annotation } = require('./qc');
  const found = scanDiff(execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', `${arg('--base')}...${arg('--head')}`], { encoding: 'utf8', maxBuffer: 1 << 29 }));
  for (const f of found) console.log(annotation(f));
  console.log(found.length ? `${found.length} thing(s) to look at before merging` : 'nothing suspicious in what this change adds');
}

module.exports = { scanDiff };
