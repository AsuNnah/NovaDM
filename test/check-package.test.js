'use strict';
// tools/check-package.js counts what no user needs, once per file, and never a licence text.
const test = require('node:test');
const assert = require('node:assert');
const { unneeded } = require('../tools/check-package');

test('check-package: tests, maps, types and docs are counted; code and licences are not', () => {
  const got = unneeded([['src/main/main.js', 9], ['node_modules/a/test/a.map', 1], ['node_modules/a/index.js.map', 2], ['node_modules/a/index.d.ts', 4],
    ['node_modules/a/README.md', 8], ['node_modules/a/docs/LICENSE.md', 16], ['node_modules/a/LICENSE', 32], ['tools/x.js', 64], ['node_modules/latest/index.js', 128]]);
  assert.deepStrictEqual(got.map((u) => [u.kind, u.files.length, u.bytes]), [['tests', 1, 1], ['source maps', 1, 2], ['type files and sources', 1, 4],
    ['docs and examples', 1, 8], ["NovaDM's own tools", 1, 64]]);
});
