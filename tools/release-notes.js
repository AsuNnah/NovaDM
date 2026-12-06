'use strict';
// Release notes for GitHub: a download table per system first (as RustDesk does), install lines, the changelog
// section folded, then the SHA-256 of each file.
// Usage: node tools/release-notes.js <version> <owner/repo> <dist dir>   (writes the notes to stdout)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function changelogSection(text, version) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

function releaseNotes({ version, repo, changelog, sha256 }) {
  const section = changelogSection(changelog, version);
  if (!section) throw new Error(`CHANGELOG.md has no text for ${version}`);
  const url = (f) => `https://github.com/${repo}/releases/download/v${version}/${f}`;
  const files = { setup: `NovaDM-Setup-${version}.exe`, portable: `NovaDM-Portable-${version}.exe`, deb: `NovaDM-${version}-amd64.deb` };
  const [summary, ...rest] = section.split(/\n(?=### )/);
  return [
    summary.trim(),
    '',
    '| Architecture | Windows | Linux (Ubuntu 24.04+) |',
    '|---|---|---|',
    `| x86-64 (64-bit) | [Installer](${url(files.setup)}) &nbsp; [Portable](${url(files.portable)}) | [.deb](${url(files.deb)}) |`,
    '',
    `- **Windows:** run the installer, or the portable file without installing. The files are not code-signed yet, so SmartScreen may warn on first run ("More info" → "Run anyway").`,
    `- **Linux:** \`sudo apt install ./${files.deb}\``,
    '- Installed copies update themselves.',
    '',
    '<details>',
    `<summary>What's new in ${version}</summary>`,
    '',
    rest.join('\n').trim(),
    '',
    '</details>',
    '',
    '| File | SHA-256 |',
    '|---|---|',
    ...Object.values(files).map((f) => `| ${f} | \`${sha256(f)}\` |`),
    '',
  ].join('\n');
}

if (require.main === module) {
  const [version, repo, dist] = process.argv.slice(2);
  const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex');
  process.stdout.write(releaseNotes({ version, repo, changelog: fs.readFileSync('CHANGELOG.md', 'utf8'), sha256 }));
}

module.exports = { releaseNotes, changelogSection };
