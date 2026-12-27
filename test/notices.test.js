'use strict';
// 1.11.1: every package that ships in NovaDM is in THIRD-PARTY-NOTICES.txt, and the file ships with it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { shipped } = require('../tools/make-notices');

const root = path.join(__dirname, '..');
test('THIRD-PARTY-NOTICES.txt names every shipped package (else: node tools/make-notices.js)', () => {
  const text = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
  const names = shipped().map((d) => JSON.parse(fs.readFileSync(path.join(root, d, 'package.json'), 'utf8')).name);
  assert.ok(names.length > 30);
  assert.deepEqual(names.filter((n) => !text.includes(`\n${n} (`)), []);
  const { extraFiles } = require('../package.json').build;
  for (const f of ['THIRD-PARTY-NOTICES.txt', 'PRIVACY.md']) assert.ok(extraFiles.some((x) => x.from === f), `${f} is packed`);
});
