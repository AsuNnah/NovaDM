'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { problems } = require('../tools/check-update-files');

test('update files: the right ones pass; a changed installer, another version, another name or a missing file does not', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-upd-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f, s) => fs.writeFileSync(path.join(dir, f), s);
  const yml = (v, f, s) => `version: ${v}\nfiles:\n  - url: ${f}\n    sha512: ${crypto.createHash('sha512').update(s).digest('base64')}\n    size: 3\npath: ${f}\nsha512: ${crypto.createHash('sha512').update(s).digest('base64')}\n`;
  const exe = 'NovaDM-Setup-2.0.0.exe'; const deb = 'NovaDM-2.0.0-amd64.deb';
  const good = () => { put(exe, 'win'); put(`${exe}.blockmap`, ''); put(deb, 'deb'); put('latest.yml', yml('2.0.0', exe, 'win')); put('latest-linux.yml', yml('2.0.0', deb, 'deb')); };
  good(); assert.deepStrictEqual(problems('2.0.0', dir), []);
  put(exe, 'evil'); assert.match(problems('2.0.0', dir).join(), /^NovaDM-Setup.*SHA-512/); good();
  put('latest-linux.yml', yml('1.0.0', deb, 'deb')); assert.match(problems('2.0.0', dir).join(), /^latest-linux\.yml names version/); good();
  put('latest.yml', yml('2.0.0', 'x.exe', 'win')); assert.match(problems('2.0.0', dir).join(), /names the file "x\.exe"/); good();
  // The updater reads the list, not the lines under it.
  const right = yml('2.0.0', exe, 'win'); put('latest.yml', right.replace(/ {4}sha512: .*/, '    sha512: wrong')); assert.match(problems('2.0.0', dir).join(), /SHA-512/); put('latest.yml', right.replace('- url: ' + exe, '- url: other.exe')); assert.match(problems('2.0.0', dir).join(), /names the file "other\.exe"/);
  put('latest.yml', right.replace(/files:[\s\S]*(?=path:)/, '')); assert.match(problems('2.0.0', dir).join(), /no list of files/); good();
  fs.rmSync(path.join(dir, deb)); fs.rmSync(path.join(dir, `${exe}.blockmap`)); assert.equal(problems('2.0.0', dir).length, 2); good();
  for (const f of ['NovaDM-Portable-2.0.0.exe', 'NovaDM-2.0.0-sbom.cdx.json']) put(f, ''); assert.deepStrictEqual(problems('2.0.0', dir), []); put('NovaDM-Portable-1.0.0.exe', ''); assert.deepStrictEqual(problems('2.0.0', dir), ['NovaDM-Portable-1.0.0.exe does not belong to this release']);
});
