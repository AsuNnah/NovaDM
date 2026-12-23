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
  assert.deepStrictEqual(schemes.sort(), ['http', 'https'], 'magnet: only when the user turns it on (review)');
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

test('L03: yt-dlp and FFmpeg: the release file for this system, under the name the system runs', () => {
  const { ASSET, shaFromList } = require('../src/main/ytdlp');
  const { pickBuild } = require('../src/main/ffmpeg');
  const { exeName } = require('../src/main/util');
  assert.strictEqual(ASSET('win32'), 'yt-dlp.exe');
  assert.strictEqual(ASSET('linux'), 'yt-dlp_linux');
  const sums = `${'a'.repeat(64)}  yt-dlp.exe\n${'b'.repeat(64)}  yt-dlp_linux\n${'c'.repeat(64)}  yt-dlp_linux_aarch64`;
  assert.strictEqual(shaFromList(sums, ASSET('linux')), 'b'.repeat(64), 'the Linux file\'s own checksum');
  const ff = ['ffmpeg-master-latest-linux64-lgpl-shared.tar.xz', 'ffmpeg-n9.1-latest-linux64-lgpl-shared-9.1.tar.xz', 'ffmpeg-n9.1-latest-linux64-gpl-shared-9.1.tar.xz',
    'ffmpeg-n10.0-latest-linux64-lgpl-shared-10.0.tar.xz', 'ffmpeg-n9.1-latest-win64-lgpl-shared-9.1.zip', 'ffmpeg-n9.1-latest-linuxarm64-lgpl-shared-9.1.tar.xz']
    .map((n, i) => `${String(i).repeat(64)}  ${n}`).join('\n');
  assert.strictEqual(pickBuild(ff, 9, 'linux').name, 'ffmpeg-n9.1-latest-linux64-lgpl-shared-9.1.tar.xz', 'tested major, LGPL, x86-64');
  assert.strictEqual(pickBuild(ff, Infinity, 'linux').name, 'ffmpeg-n10.0-latest-linux64-lgpl-shared-10.0.tar.xz', '"Update anyway"');
  assert.strictEqual(pickBuild(ff, 9, 'win32').name, 'ffmpeg-n9.1-latest-win64-lgpl-shared-9.1.zip', 'Windows unchanged');
  assert.strictEqual(exeName('ffmpeg', 'linux'), 'ffmpeg');
  assert.strictEqual(exeName('ffmpeg', 'win32'), 'ffmpeg.exe');
});

test('L06: archives unpack with bsdtar on Linux (zip and tar.xz, as Windows tar.exe does)', (t) => {
  const { execFileSync } = require('child_process');
  const { tarPath } = require('../src/main/util');
  assert.match(tarPath('win32'), /System32.tar\.exe$/);
  assert.strictEqual(tarPath('linux'), 'bsdtar');
  if (process.platform === 'win32') return;
  try { execFileSync('bsdtar', ['--version']); } catch { return t.skip('bsdtar is not installed (libarchive-tools, a dependency of the .deb)'); }
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { extractArchive } = require('../src/main/download/postprocess');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-l06-'));
  fs.mkdirSync(path.join(dir, 'src')); fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'hello');
  const made = [['a.zip', ['-a', '-cf']], ['a.tar.xz', ['-a', '-cf']]];
  return (async () => {
    for (const [name, args] of made) {
      execFileSync('bsdtar', [...args, path.join(dir, name), '-C', path.join(dir, 'src'), 'a.txt']);
      const r = await extractArchive(path.join(dir, name));
      assert.ok(r.ok, `${name}: ${r.error}`);
      assert.strictEqual(fs.readFileSync(path.join(r.folder, 'a.txt'), 'utf8'), 'hello', name);
    }
  })();
});

test('L04: aria2 on Linux is the system\'s /usr/bin/aria2c (a .deb dependency): nothing to download', async () => {
  if (process.platform === 'win32') return;
  const fs = require('fs');
  const { Aria2, SYSTEM_ARIA2 } = require('../src/main/torrent/aria2');
  const a = new Aria2({ settings: { get: () => '' }, userDataDir: '/nonexistent' });
  await assert.rejects(a.install(), /sudo apt install aria2/, 'no Windows zip on Linux');
  const exists = fs.existsSync;
  fs.existsSync = (p) => (p === SYSTEM_ARIA2 ? false : exists(p));
  try {
    assert.strictEqual(a.exe(), '');
    assert.deepStrictEqual(await a.status(), { installed: false, running: false, installing: false, systemOnly: true });
    fs.existsSync = (p) => (p === SYSTEM_ARIA2 ? true : exists(p));
    assert.strictEqual(a.exe(), SYSTEM_ARIA2, 'found without any setting');
  } finally { fs.existsSync = exists; }
  const mine = new Aria2({ settings: { get: (k) => (k === 'aria2Path' ? __filename : '') }, userDataDir: '/nonexistent' });
  assert.strictEqual(mine.exe(), __filename, '"Use my own" still wins');
});

test('L05: "Use my own…" accepts a Linux program (no .exe filter off Windows)', async () => {
  const { addonHandlers } = require('../src/main/addons-ipc');
  const asked = [];
  const dialog = { showOpenDialog: async (_w, o) => { asked.push(o); return { canceled: true, filePaths: [] }; } };
  const mgr = { status: () => ({}), dir: '/nonexistent' };
  const h = addonHandlers(() => ({ ytdlp: mgr, ffmpeg: mgr, aria2: mgr, settings: { set() {} }, win: null }), dialog);
  await h['ffmpeg.choose']();
  if (process.platform === 'win32') assert.deepStrictEqual(asked[0].filters[0].extensions, ['exe']);
  else { assert.deepStrictEqual(asked[0].filters, []); assert.strictEqual(asked[0].title, 'Choose ffmpeg'); }
});

test('L07: Linux "Start when you sign in" (XDG autostart) and shut down / sleep (systemctl)', () => {
  if (process.platform !== 'linux') return;
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const Module = require('module');
  const load = Module._load;
  const ran = [];
  let noGnome = false;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: {}, Tray: class {}, Menu: {}, nativeImage: {}, powerSaveBlocker: {} };
    if (req === 'child_process') return { ...load.call(this, req, ...rest), execFile: (cmd, args, cb) => { ran.push([cmd, ...args].join(' ')); if (cb) cb(cmd === 'gnome-session-quit' && noGnome ? new Error('ENOENT') : null); } };
    return load.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/main/background')];
    const { linuxAutostart, powerAction } = require('../src/main/background');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-l07-')), 'autostart');
    linuxAutostart(true, { dir, exe: '/opt/NovaDM/novadm' });
    const entry = fs.readFileSync(path.join(dir, 'novadm.desktop'), 'utf8');
    assert.match(entry, /^Exec="\/opt\/NovaDM\/novadm" --hidden$/m, 'starts in the tray');
    linuxAutostart(false, { dir, exe: '/opt/NovaDM/novadm' });
    assert.strictEqual(fs.existsSync(path.join(dir, 'novadm.desktop')), false, 'off: the entry is gone');
    powerAction('shutdown'); powerAction('sleep');
    assert.deepStrictEqual(ran, ['gnome-session-quit --power-off --no-prompt', 'systemctl suspend'], 'through the session: unsaved work can stop it');
    ran.length = 0; noGnome = true;
    powerAction('shutdown');
    assert.deepStrictEqual(ran, ['gnome-session-quit --power-off --no-prompt', 'systemctl poweroff'], 'no GNOME session: logind');
  } finally {
    Module._load = load;
    delete require.cache[require.resolve('../src/main/background')];
  }
});

test('L08: downloads are scanned with ClamAV on Linux: clean, threat, the daemon not running, not installed', async () => {
  if (process.platform === 'win32') return;
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { parseClamOutput, scanWithClamAV } = require('../src/main/download/postprocess');
  assert.deepStrictEqual(parseClamOutput(1, '/home/u/Downloads/x.zip: Win.Test.EICAR_HDB-1 FOUND\n'), { result: 'threat', detail: 'Win.Test.EICAR_HDB-1' });
  assert.deepStrictEqual(parseClamOutput(0, '/f: OK'), { result: 'clean', detail: '' });
  // Fake scanners: the daemon can't be reached, clamscan finds the test signature.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-l08-'));
  const fake = (name, body) => { const p = path.join(dir, name); fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return p; };
  const daemon = fake('clamdscan', 'echo "ERROR: Could not connect to clamd" >&2; exit 2');
  const scan = fake('clamscan', 'case "$*" in *eicar*) echo "$2: Eicar-Signature FOUND"; exit 1;; *) echo "$2: OK"; exit 0;; esac');
  assert.deepStrictEqual(await scanWithClamAV(path.join(dir, 'eicar.com'), 10000, [daemon, scan]), { result: 'threat', detail: 'Eicar-Signature' }, 'clamscan when the daemon is down');
  assert.strictEqual((await scanWithClamAV(path.join(dir, 'fine.txt'), 10000, [daemon, scan])).result, 'clean');
  assert.deepStrictEqual(await scanWithClamAV('/x', 1000, [path.join(dir, 'none')]), { result: 'unavailable', detail: 'ClamAV is not installed' });
});

test('L09: every Windows-only text in Settings has Linux words (data-linux) or is hidden on Linux', () => {
  const fs = require('fs'); const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'settings.html'), 'utf8');
  const hiddenRows = [...html.matchAll(/<div class="set" data-windows-only>.*<\/div>/g)].map((m) => m[0]).join('\n');
  const missing = [];
  for (const m of html.matchAll(/<(b|span|option)\b([^>]*)>([^<]*\b(Windows|Defender|SmartScreen|aria2c\.exe)\b[^<]*)</g)) {
    if (/data-linux="/.test(m[2]) || hiddenRows.includes(m[0])) continue;
    missing.push(m[3].slice(0, 60));
  }
  assert.deepStrictEqual(missing, []);
  for (const m of html.matchAll(/data-linux="([^"]*)"/g)) assert.doesNotMatch(m[1], /Windows|Defender|\.exe\b/, m[1]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'settings.js'), 'utf8'), /async function init\(\) \{\n {2}forThisSystem\(\);/, 'swapped before anything renders');
});

test('L10: the release builds, installs and checks the .deb, and publishes it with the Windows files', () => {
  const fs = require('fs'); const path = require('path');
  const wf = (f) => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', f), 'utf8');
  const rel = wf('auto-release.yml');
  const job = (name) => new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z]+:\\n|$)`).exec(rel)[1];
  assert.match(job('publish'), /needs: \[plan, linux, windows\]/, 'no release without a good Linux build');
  // What may write a release runs no code from packages; what builds may only read, and only after the gate (audit of 2026-12-23).
  assert.doesNotMatch(job('publish'), /\bnpm\b|npx/);
  for (const name of ['linux', 'windows']) { assert.match(job(name), /needs: \[plan, gate, test\]/); assert.doesNotMatch(job(name), /: write|GH_TOKEN/); }
  // Semgrep's alerts have no security level, only "error"; and a job of the pull request's own can be called "Result", so the workflow itself is asked.
  assert.match(job('gate'), /for name in analyze semgrep "osv-scanner \/ osv-scan"[\s\S]*code-scanning\/alerts[\s\S]*rule\.severity == "error"[\s\S]*workflows\/pull-request\.yml\/runs\?head_sha=/); assert.match(job('publish'), /pattern: '\{linux,windows\}'/);
  assert.match(job('publish'), /gh attestation verify .* \|\| exit 1/, 'in a loop only the last result counts');
  const linux = job('linux');
  for (const step of [/npm run dist:linux/, /check-private\.js --build dist\/linux-unpacked/, /apt-get install -y "\.\/dist\/NovaDM-\$VERSION-amd64\.deb"/, /check-build-security\.js --exe \/opt\/NovaDM\/novadm/, /gnome-keyring-daemon --unlock/])
    assert.match(linux, step);
  assert.match(linux, /dist\/latest-linux\.yml/); assert.match(job('publish'), /check-update-files\.js[\s\S]*gh release create "v\$VERSION" dist\/\*/, 'uploaded to the release (installed copies update from latest-linux.yml)');
  assert.match(wf('ci.yml'), /test-linux:\n {4}runs-on: ubuntu-24\.04[\s\S]*libarchive-tools[\s\S]*npm test/);
});

test('review: Linux shells never run after a download; magnet handler can be turned off; ClamAV limits; update errors shown', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { runProgram } = require('../src/main/hooks');
  const rec = { savePath: '/tmp/x;id;.zip', name: 'x;id;.zip' };
  for (const sh of ['/bin/sh', '/usr/bin/dash', '/usr/bin/zsh', '/usr/bin/env', '/usr/bin/python3', '/usr/bin/perl']) {
    const r = await runProgram(sh, '-c "unzip {file}"', rec, () => { throw new Error('must not start'); });
    assert.strictEqual(r.ok, false, sh);
  }
  const { dropMimeDefault } = require('../src/main/util');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-mime-')), 'mimeapps.list');
  fs.writeFileSync(f, '[Default Applications]\nx-scheme-handler/magnet=novadm.desktop\ntext/html=firefox.desktop\n[Added Associations]\nx-scheme-handler/magnet=transmission.desktop;novadm.desktop;\n');
  assert.strictEqual(dropMimeDefault(f, 'x-scheme-handler/magnet', 'novadm.desktop'), true);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '[Default Applications]\ntext/html=firefox.desktop\n[Added Associations]\nx-scheme-handler/magnet=transmission.desktop;\n');
  assert.strictEqual(dropMimeDefault(f, 'x-scheme-handler/magnet', 'novadm.desktop'), false, 'nothing left to drop');
  const { parseClamOutput } = require('../src/main/download/postprocess');
  assert.deepStrictEqual(parseClamOutput(1, '/d/big.run: Heuristics.Limits.Exceeded.MaxFileSize FOUND'), { result: 'error', detail: 'Too large for ClamAV to scan' }, 'not "clean", not a threat');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'download', 'postprocess.js'), 'utf8'), /\['-r', '--alert-exceeds-max'\]/, 'clamscan goes into a torrent\'s folders');
  assert.ok(!require('../package.json').build.linux.protocols.some((p) => p.schemes.includes('magnet')), 'magnet only when the setting is on');
});

test('review: a failed install after "Restart to update" (cancelled password) is shown, and stays ready to retry', () => {
  const Module = require('module');
  const load = Module._load;
  const handlers = {};
  const fake = { on: (e, f) => { handlers[e] = f; }, checkForUpdates: async () => null };
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { app: { isPackaged: true } };
    if (req === 'electron-updater') return { autoUpdater: fake };
    return load.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/main/updater')];
    const states = [];
    require('../src/main/updater').createUpdater({ onState: (s) => states.push(s) });
    handlers['update-downloaded']({ version: '9.9.9' });
    handlers.error(new Error('Request dismissed'));
    assert.deepStrictEqual(states.at(-1), { version: '9.9.9', phase: 'ready', error: 'Request dismissed' });
  } finally { Module._load = load; delete require.cache[require.resolve('../src/main/updater')]; }
});
