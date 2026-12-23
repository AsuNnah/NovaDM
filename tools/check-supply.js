'use strict';
// Marks a poisoned change leaves, looked for in what a pull request adds; the diff is read as text, nothing of it runs.
// It finds careless and common tricks, it is no proof against a determined attacker.
//   node tools/check-supply.js [--strict] --base <ref> --head <ref>     --strict: exit 1 for what must not be merged (STOP)
const { execFileSync } = require('child_process');

// Characters that make text read differently from what it is: all invisible format characters (direction switches, joiners,
// soft hyphens, tags) and the blank Hangul letters. The joiner inside an emoji is part of the picture.
const HIDDEN = /[\p{Cf}\u3164\u115F\u1160\uFFA0]/u;
const EMOJI = /[\p{Extended_Pictographic}\uFE0F\p{Emoji_Modifier}]\u200D(?=\p{Extended_Pictographic})/gu;
/** One word with Latin letters and look-alikes from another alphabet: `p\u0430ssword`. The signs of units (micro, ohm) are none. */
const mixed = (text) => (text.replace(/[\u03BC\u03A9]/g, '').match(/[\p{L}\p{M}\p{N}_$]+/gu) || []).find((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w));
const DECODES = /\b(atob|fromCharCode)\b|['"](base64|hex)['"]/; const RUNS = /\b(eval|Function)\s*\(/;
const STOP = new Set(['hidden-characters', 'look-alike', 'decoded-code', 'piped-download', 'unpinned-action', 'pull-request-target', 'other-registry', 'changed-hash', 'hidden-code']);

/** Findings for one added line; `before`: the added line above it. */
function scanLine(file, line, text, before = '') {
  if (line === 1) text = text.replace(/^\uFEFF/, ''); // the mark some editors put at the start of a file
  const out = [];
  const add = (rule, message) => out.push({ check: 'supply', rule, file, line, message, severity: 'medium' });
  const code = /\.(c?js|mjs|ts|json|ya?ml|sh|html|cmd|ps1|nsh)$/.test(file) && file !== 'package-lock.json';
  if ((code || /\.(md|css|txt)$/.test(file)) && HIDDEN.test(text.replace(EMOJI, ''))) add('hidden-characters', 'Invisible or direction-changing characters: the line may run differently from how it reads.');
  if (code && mixed(text)) add('look-alike', `"${mixed(text)}" mixes Latin letters with look-alikes from another alphabet.`);
  if (code && /\S\s{100,}\S/.test(text)) add('far-right-code', 'Code pushed far to the right, out of sight of a reviewer.');
  if (code && text.length > 3000) add('very-long-line', `A line of ${text.length} characters: nobody can review it.`);
  if (/\.(c?js|mjs|sh|cmd|ps1|nsh|ya?ml)$/.test(file)) {
    if (/\b(eval|Function)\s*\(.*(atob|base64|fromCharCode|['"]hex['"])|(atob|fromCharCode|base64|['"]hex['"]).*\b(eval|Function)\s*\(/.test(text)
      || (DECODES.test(before) && RUNS.test(text))) add('decoded-code', 'Runs code it first decodes.');
    if (/\b(fetch|request|https?\.get)\s*\(.*process\.env\b(?!\.)/.test(text)) add('sends-environment', 'Sends all environment variables: they can hold keys.');
    if (/(curl|wget|iwr|Invoke-WebRequest)[^|;]*\|\s*(sudo\s+)?(ba|z)?sh\b|\b(ba|z)?sh\s+<\(\s*(curl|wget)|\b(curl|wget)\b[^|;&]*(&&|;)\s*(sudo\s+)?(ba|z)?sh\s|\biex\b.*(iwr|DownloadString)/i.test(text)) add('piped-download', 'Runs a downloaded script without checking it.');
  }
  if (/^\.github\/(workflows|actions)\//.test(file)) {
    const uses = /^\s*(?:-\s+)?\{?\s*["']?uses["']?:\s*["']?([^\s#"'},]+)/.exec(text);
    if (uses && !uses[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(uses[1])) add('unpinned-action', `\`${uses[1]}\` is not pinned to a commit.`);
    if (/^[^#]*\bpull_request_target\b/.test(text)) add('pull-request-target', 'pull_request_target gives a stranger\'s pull request the repository\'s rights.');
    if (/\$\{\{[^}]*\bsecrets\b(?!\.GITHUB_TOKEN)|\bsecrets:\s*inherit/.test(text)) add('new-secret', 'A workflow uses a repository secret.');
  }
  if (file === 'package.json' && /"(pre|post)?install"\s*:|"prepare"\s*:/.test(text)) add('install-script', 'A script that runs by itself at npm install was added or changed.');
  if (file === 'package-lock.json' && /"hasInstallScript": true/.test(text)) add('install-script', 'A new package runs its own script when it is installed.');
  if (file === 'package-lock.json' && /"resolved": "(?!https:\/\/registry\.npmjs\.org\/)/.test(text)) add('other-registry', 'A package comes from somewhere other than the npm registry.');
  if (/(^|\/)\.npmrc$/.test(file) && /registry\s*=/.test(text)) add('other-registry', 'Packages would come from somewhere other than the npm registry.');
  if (/^\.vscode\/|\.code-workspace$/.test(file) && /folderOpen/.test(text)) add('editor-task', 'An editor task that runs when the folder is opened.');
  return out;
}

/** Findings for `git diff -U0` text. */
function scanDiff(diff) {
  const out = [];
  let file = null; let n = 0; let prev = ''; let above = '';
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ') && prev.startsWith('--- ')) file = l === '+++ /dev/null' ? null : l.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, '$1').slice(2); // git quotes special names
    else if (/^@@ /.test(l)) { n = Number(/\+(\d+)/.exec(l)[1]); above = ''; } else if (l.startsWith('+') && file) { out.push(...scanLine(file, n++, l.slice(1), above)); above = l.slice(1); }
    const bin = /^Binary files .* and b\/(.+) differ$/.exec(l);
    if (bin && /\.(c?js|mjs|ts|json|ya?ml|sh|html|css|cmd|ps1|nsh)$/.test(bin[1])) out.push({ check: 'supply', rule: 'hidden-code', file: bin[1], line: 1, message: 'Git shows this script as binary (see .gitattributes): nobody can read what it adds.', severity: 'medium' });
    else if (bin && !/\.(png|ico|svg|woff2|jpg|webp)$/.test(bin[1])) out.push({ check: 'supply', rule: 'binary', file: bin[1], line: 1, message: 'A binary file nobody can read in the review.', severity: 'medium' });
    prev = l;
  }
  return out;
}

/** Packages whose version stayed the same while what is downloaded for it changed, in two package-lock.json texts. */
function changedHashes(before, after) {
  const packages = (t) => JSON.parse(t).packages || {}; const old = packages(before);
  return Object.entries(packages(after)).filter(([k, p]) => k && old[k] && old[k].version === p.version && (old[k].integrity !== p.integrity || old[k].resolved !== p.resolved)).map(([k, p]) => ({
    check: 'supply', rule: 'changed-hash', file: 'package-lock.json', line: 1, severity: 'medium', message: `${k.replace(/^.*node_modules\//, '')} ${p.version}: same version, other content or address. A published version never changes.` }));
}

if (require.main === module) {
  const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
  const { annotation, strict } = require('./qc');
  const lock = (ref) => execFileSync('git', ['show', `${ref}:package-lock.json`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const base = execFileSync('git', ['merge-base', arg('--base'), arg('--head')], { encoding: 'utf8' }).trim();
  const found = scanDiff(execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', `${arg('--base')}...${arg('--head')}`], { encoding: 'utf8', maxBuffer: 1 << 29 }));
  found.push(...changedHashes(lock(base), lock(arg('--head'))));
  for (const f of found) console.log(annotation(f));
  console.log(found.length ? `${found.length} thing(s) to look at before merging` : 'nothing suspicious in what this change adds');
  strict(found, (f) => STOP.has(f.rule));
}

module.exports = { scanDiff, changedHashes };
