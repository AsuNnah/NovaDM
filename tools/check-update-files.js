'use strict';
// What installed copies trust when they update: latest.yml (Windows) and latest-linux.yml (.deb) must name this version and
// the SHA-512 of the very file next to them. Used by auto-release.yml right before publishing.
//   node tools/check-update-files.js <version> <folder>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** What is wrong with the release files in dir ([] when nothing). */
function problems(version, dir) {
  const out = [];
  for (const [yml, file] of [['latest.yml', `NovaDM-Setup-${version}.exe`], ['latest-linux.yml', `NovaDM-${version}-amd64.deb`]]) {
    if (!fs.existsSync(path.join(dir, yml)) || !fs.existsSync(path.join(dir, file))) { out.push(`${yml} or ${file} is missing`); continue; }
    const text = fs.readFileSync(path.join(dir, yml), 'utf8');
    const said = (key) => ((new RegExp(`^${key}: (.+)$`, 'm').exec(text) || [])[1] || '').trim();
    if (said('version') !== version) out.push(`${yml} names version "${said('version')}"`);
    if (said('path') !== file) out.push(`${yml} names the file "${said('path')}"`);
    if (said('sha512') !== crypto.createHash('sha512').update(fs.readFileSync(path.join(dir, file))).digest('base64')) out.push(`${file}: its SHA-512 is not the one in ${yml}`);
  }
  const setup = `NovaDM-Setup-${version}.exe`;
  if (!fs.existsSync(path.join(dir, `${setup}.blockmap`))) out.push('the blockmap is missing');
  const ours = ['latest.yml', 'latest-linux.yml', setup, `${setup}.blockmap`, `NovaDM-${version}-amd64.deb`, `NovaDM-Portable-${version}.exe`, `NovaDM-${version}-sbom.cdx.json`];
  for (const f of fs.readdirSync(dir)) if (!ours.includes(f)) out.push(`${f} does not belong to this release`); // everything in dir is published
  return out;
}

if (require.main === module) {
  const found = problems(process.argv[2], process.argv[3]);
  for (const p of found) console.error(`::error::${p}`);
  if (!found.length) console.log(`The update files and the installers match for ${process.argv[2]}`);
  process.exit(found.length ? 1 : 0);
}
module.exports = { problems };
