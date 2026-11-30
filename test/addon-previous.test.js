'use strict';
// TD-012: an add-on update keeps the copy it replaces, and "Go back" puts it back.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { keepPrevious, restorePrevious, previousVersion } = require('../src/main/util');
const { addonHandlers } = require('../src/main/addons-ipc');

test('an update keeps the replaced copy with its version; go back restores it; remove deletes both', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-prev-'));
  const dir = path.join(root, 'yt-dlp');
  keepPrevious(dir, '1.0'); // nothing installed yet: nothing to keep
  assert.strictEqual(previousVersion(dir), null);

  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'yt-dlp.exe'), 'old');
  keepPrevious(dir, '2026.10.31');
  assert.ok(!fs.existsSync(dir), 'the old copy moved out of the way');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'yt-dlp.exe'), 'new');
  assert.strictEqual(previousVersion(dir), '2026.10.31');

  // A second update keeps only the copy it replaced.
  keepPrevious(dir, '2026.11.20');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'yt-dlp.exe'), 'newer');
  assert.strictEqual(previousVersion(dir), '2026.11.20');

  // Through the Settings actions: status names the kept version, go back restores it.
  const mgr = { dir, status: async () => (fs.existsSync(dir) ? { installed: true, version: fs.readFileSync(path.join(dir, 'yt-dlp.exe'), 'utf8') } : { installed: false }), uninstall() { fs.rmSync(dir, { recursive: true, force: true }); } };
  const settings = { set() {} };
  const h = addonHandlers(() => ({ ytdlp: mgr, settings }), null);
  assert.deepStrictEqual(await h['ytdlp.status'](), { installed: true, version: 'newer', previous: '2026.11.20' });
  assert.deepStrictEqual(await h['ytdlp.restore'](), { installed: true, version: 'new', previous: null });
  assert.ok(!fs.existsSync(path.join(dir, 'previous.json')), 'the restored copy carries no leftover note');

  keepPrevious(dir, 'new');
  fs.mkdirSync(dir);
  assert.deepStrictEqual(await h['ytdlp.uninstall'](), { installed: false, previous: null });
  assert.ok(!fs.existsSync(dir) && previousVersion(dir) === null, 'remove deletes the kept copy too');
  assert.throws(() => restorePrevious(dir), /No earlier copy/);
  fs.rmSync(root, { recursive: true, force: true });
});
