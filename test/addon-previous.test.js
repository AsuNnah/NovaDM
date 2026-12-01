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

test('yt-dlp on a direct video link (no codec fields) still offers it', () => {
  const { choicesFrom } = require('../src/main/ytdlp');
  // What yt-dlp's generic extractor prints for an address that is the video file itself.
  const info = { title: 'clip', webpage_url: 'http://127.0.0.1:1/clip.mp4', formats: [{ format_id: 'mp4', url: 'http://127.0.0.1:1/clip.mp4', ext: 'mp4', protocol: 'http', vcodec: null, acodec: null }] };
  assert.strictEqual(choicesFrom(info).choices.length, 1);
  assert.strictEqual(choicesFrom({ title: 'clip', url: info.formats[0].url, ext: 'mp4', protocol: 'http' }).choices.length, 1, 'no formats list: the info itself is the one format');
  // Known codecs still count as before: a sound-only format is not offered as a full video.
  const audio = choicesFrom({ title: 'a', formats: [{ url: 'http://x/a.m4a', ext: 'm4a', protocol: 'https', vcodec: 'none', acodec: 'mp4a.40.2' }] }).choices;
  assert.ok(audio.every((c) => !/^\d+p|Best/.test(c.label)), JSON.stringify(audio.map((c) => c.label)));
});

test('go back leaves no half-deleted folder behind', () => {
  const fs2 = require('fs'); const p2 = require('path'); const os2 = require('os');
  const root = fs2.mkdtempSync(p2.join(os2.tmpdir(), 'novadm-prev2-'));
  const dir = p2.join(root, 'ffmpeg');
  fs2.mkdirSync(p2.join(dir, 'bin'), { recursive: true }); fs2.writeFileSync(p2.join(dir, 'bin', 'ffmpeg.exe'), 'old');
  keepPrevious(dir, '9.0');
  fs2.mkdirSync(p2.join(dir, 'bin'), { recursive: true }); fs2.writeFileSync(p2.join(dir, 'bin', 'ffmpeg.exe'), 'new');
  restorePrevious(dir);
  assert.strictEqual(fs2.readFileSync(p2.join(dir, 'bin', 'ffmpeg.exe'), 'utf8'), 'old');
  assert.deepStrictEqual(fs2.readdirSync(root), ['ffmpeg'], 'no .old or .previous left');
  fs2.rmSync(root, { recursive: true, force: true });
});

test('FFmpeg: a version read that failed once (a slow first start) is asked again, not remembered', { skip: process.platform === 'win32' && 'uses a shell script as the stand-in FFmpeg; on Windows selftest-addons checks it with the real one' }, async () => {
  const fs2 = require('fs'); const p2 = require('path'); const os2 = require('os');
  const { FFmpeg } = require('../src/main/ffmpeg');
  const root = fs2.mkdtempSync(p2.join(os2.tmpdir(), 'novadm-ffv-'));
  const exe = p2.join(root, 'ffmpeg');
  // Fails the first time (like a start that timed out), answers after that.
  fs2.writeFileSync(exe, `#!/bin/sh\nif [ ! -e "${root}/started" ]; then touch "${root}/started"; exit 1; fi\necho "ffmpeg version n9.0.2-24-gfd5d616c29-20261009 Copyright"\n`, { mode: 0o755 });
  const ff = new FFmpeg({ settings: { get: (k) => (k === 'ffmpegPath' ? exe : undefined) }, userDataDir: root });
  assert.strictEqual((await ff.status()).installed, false);
  const st = await ff.status();
  assert.deepStrictEqual([st.installed, st.version], [true, 'n9.0.2-24-gfd5d616c29-20261009']);
  fs2.rmSync(root, { recursive: true, force: true });
});
