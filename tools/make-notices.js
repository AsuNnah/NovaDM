'use strict';
// Writes THIRD-PARTY-NOTICES.txt: every npm package that ships in NovaDM, with its licence text. Run it after a change
// of the dependencies:  node tools/make-notices.js   (test/notices.test.js says when it is needed)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const MIT = (who) => `MIT License\n\nCopyright (c) ${who}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/** The folders of the packages that ship: in the lock file, not only for development, and installed. */
function shipped() {
  const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  return Object.keys(packages).filter((k) => k && !packages[k].dev && fs.existsSync(path.join(root, k, 'package.json')));
}

function notices() {
  const byText = new Map(); // packages with the same licence text share it
  for (const dir of shipped()) {
    const p = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    const kind = typeof p.license === 'string' ? p.license : (p.license && p.license.type) || (p.licenses || []).map((l) => l.type).join(' or ');
    const files = fs.readdirSync(path.join(root, dir)).filter((f) => /^(licen[sc]e|copying|notice)/i.test(f)).sort();
    const author = String((p.author && p.author.name) || p.author || 'the authors').replace(/\s*<.*/, '');
    let text = files.map((f) => fs.readFileSync(path.join(root, dir, f), 'utf8').replace(/\r/g, '').trim()).join('\n\n');
    if (!text) text = kind === 'MIT' ? `(The package has no licence file; it names this licence.)\n\n${MIT(author)}` : `(The package has no licence file; it names the licence ${kind}: https://spdx.org/licenses/${kind}.html)`;
    if (!byText.has(text)) byText.set(text, new Set());
    byText.get(text).add(`${p.name} (${kind})`);
  }
  const line = '='.repeat(80);
  return `NovaDM: notices for the software of others\n\nNovaDM itself is under the GNU General Public License, version 3 or later (LICENSE). It contains the packages below,\neach under its own licence. Electron and Chromium: LICENSES.chromium.html in the program's folder. The interface font on\nLinux is a renamed subset of Selawik (Microsoft), under the SIL Open Font License: src/ui/fonts/LICENSE-selawik.txt.\n\nNot part of NovaDM, downloaded from their makers while it runs, under their own licences: the filter lists of EasyList\n(https://easylist.to/), uBlock Origin, OISD and malware-filter; the add-ons yt-dlp, FFmpeg and aria2.\n`
    + [...byText].map(([text, names]) => `\n${line}\n${[...names].sort().join('\n')}\n${line}\n\n${text}\n`).sort().join('');
}

module.exports = { shipped, notices };
if (require.main === module) fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), notices());
