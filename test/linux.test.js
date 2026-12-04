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

test('L02: Linux updates install only on "Restart to update" (the .deb asks for a password), Windows also on close', () => {
  const Module = require('module');
  const load = Module._load;
  const fake = { on() {}, checkForUpdates: async () => null };
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { isPackaged: true } };
    if (req === 'electron-updater') return { autoUpdater: fake };
    return load.call(this, req, ...rest);
  };
  const plat = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    delete require.cache[require.resolve('../src/main/updater')];
    const { createUpdater } = require('../src/main/updater');
    for (const [os, onQuit] of [['linux', false], ['win32', true]]) {
      Object.defineProperty(process, 'platform', { value: os });
      createUpdater({ onState() {} });
      assert.strictEqual(fake.autoInstallOnAppQuit, onQuit, os);
      assert.strictEqual(fake.autoDownload, true);
    }
  } finally {
    Module._load = load;
    Object.defineProperty(process, 'platform', plat);
  }
});
