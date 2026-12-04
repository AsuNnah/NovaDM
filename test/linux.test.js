'use strict';
// 1.9.0 NovaDM on Linux.
const test = require('node:test');
const assert = require('node:assert');
const pkg = require('../package.json');

test('L01: the Linux .deb: sandbox from the package, link types, aria2 and bsdtar from Ubuntu, Windows unchanged', () => {
  const { linux, deb } = pkg.build;
  assert.deepStrictEqual(linux.target, ['deb']);
  assert.strictEqual(pkg.desktopName, 'novadm.desktop', 'window and menu entry match; protocol handlers use it');
  assert.ok(deb.depends.includes('aria2') && deb.depends.includes('libarchive-tools'));
  assert.ok(!deb.recommends, 'ClamAV is never pulled in by default');
  const schemes = linux.protocols.flatMap((p) => p.schemes);
  assert.deepStrictEqual(schemes.sort(), ['http', 'https', 'magnet']);
  assert.doesNotMatch(JSON.stringify(pkg.build.protocols), /magnet|http/, 'Windows: magnet stays an opt-in setting');
  assert.doesNotMatch(linux.maintainer, /@(?!users\.noreply\.github\.com)/, 'only the public no-reply address');
});
