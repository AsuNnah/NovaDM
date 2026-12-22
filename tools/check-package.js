'use strict';
// What the built app carries that no user needs: tests, source maps, type files, docs of its packages.
//   node tools/check-package.js <app.asar> [--out findings.json]
const fs = require('fs');
const { execFileSync } = require('child_process');

const KINDS = [
  ['tests', /(^|\/)(tests?|__tests__|spec|fixtures?|coverage)\//],
  ['source maps', /\.map$/],
  ['type files and sources', /\.(d\.)?[cm]?tsx?$|\.flow$/],
  ['docs and examples', /(^|\/)(docs?|examples?|\.github)\/|\.(md|markdown)$/i],
  ['NovaDM\'s own tools', /^(tools|test|docs|groundwork)\//],
];
// Licence texts must stay with the code they cover.
const KEEP = /(^|\/)(licen[cs]e|copying|notice)[^/]*$/i;

/** [{ kind, files, bytes }] for [name, size] pairs, each file counted once. */
function unneeded(entries) {
  const out = new Map();
  for (const [name, size] of entries) {
    const kind = !KEEP.test(name) && KINDS.find(([, re]) => re.test(name))?.[0];
    if (!kind) continue;
    if (!out.has(kind)) out.set(kind, { kind, files: [], bytes: 0 });
    out.get(kind).files.push(name); out.get(kind).bytes += size;
  }
  return [...out.values()];
}

if (require.main === module) {
  const asar = require('@electron/asar');
  const { annotation } = require('./qc');
  const archive = process.argv[2];
  const names = asar.listPackage(archive, { isPack: false }).map((f) => f.replace(/^[\\/]/, ''));
  const entries = names.map((n) => [n, asar.statFile(archive, n)]).filter(([, s]) => !('files' in s) && !('link' in s)).map(([n, s]) => [n.split('\\').join('/'), s.size]);
  const findings = unneeded(entries).map((u) => ({ check: 'package', rule: 'unneeded', file: 'package.json', line: 1, severity: 'low',
    message: `The app carries ${u.kind} no user needs: ${u.files.length} files, ${(u.bytes / 1024 / 1024).toFixed(2)} MB, for example ${u.files.slice(0, 3).join(', ')}.` }));
  for (const f of findings) console.log(annotation(f));
  console.log(`${entries.length} files in the app, ${(entries.reduce((s, [, n]) => s + n, 0) / 1024 / 1024).toFixed(1)} MB`);
  const out = process.argv.indexOf('--out');
  if (out > 0) fs.writeFileSync(process.argv[out + 1], JSON.stringify({ commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), group: 'release', checks: ['package'], findings }));
}

module.exports = { unneeded };
