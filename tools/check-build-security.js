'use strict';
// Checks the built app (dist/win-unpacked/NovaDM.exe) against ways other programs could misuse it.
// Run after `npm run dist`:  node tools/check-build-security.js
// Linux: after installing the .deb,  node tools/check-build-security.js --exe /opt/NovaDM/novadm
// Each check starts NovaDM with a throwaway profile and asks it to write a marker file in a way
// that must not work; the marker must never appear.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

const WIN = process.platform === 'win32';
const exeArg = process.argv.indexOf('--exe');
const EXE = exeArg > 0 ? path.resolve(process.argv[exeArg + 1]) : WIN ? path.join(__dirname, '..', 'dist', 'win-unpacked', 'NovaDM.exe') : '/opt/NovaDM/novadm';
// Stop NovaDM and its helpers: Windows by process tree, Linux by process group (it is started detached).
function stop(p, force = true) {
  if (WIN) { try { execFileSync('taskkill', ['/PID', String(p.pid), ...(force ? ['/T', '/F'] : [])], { stdio: 'ignore' }); } catch {} return; }
  // A normal close signals NovaDM itself (it then closes its helpers after saving); the group only when forced.
  try { if (force) process.kill(-p.pid, 'SIGKILL'); else process.kill(p.pid, 'SIGTERM'); } catch {}
}
const run = (exe, args, opts) => spawn(exe, args, { ...opts, detached: !WIN });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-buildcheck-'));
const marker = path.join(work, 'marker.txt');
const script = path.join(work, 'script.js');
fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); module.exports = () => {};`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });

async function start(exe, args, env, ms = 7000) {
  try { fs.rmSync(marker, { force: true }); } catch {}
  const p = run(exe, args, { env: { ...process.env, NOVADM_USERDATA: fs.mkdtempSync(path.join(work, 'p-')), ...env }, stdio: 'ignore' });
  let exited = null;
  p.on('exit', (code) => { exited = code; });
  await sleep(ms);
  const inspect = await portOpen(9339);
  stop(p);
  await sleep(500);
  return { ran: fs.existsSync(marker), inspect, exited };
}

async function uiLoads(exe) {
  const profile = fs.mkdtempSync(path.join(work, 'u-'));
  let log = '';
  const p = run(exe, [], { env: { ...process.env, NOVADM_USERDATA: profile, ELECTRON_ENABLE_LOGGING: '1' } });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { log += d; });
  let exited = false;
  p.on('exit', () => { exited = true; });
  await sleep(9000);
  const alive = !exited;
  stop(p);
  const failed = (log.match(/Failed to load URL: \S*src\/ui\/\S+/g) || []).map((l) => l.replace(/.*src\/ui\//, ''));
  return { ok: alive && !failed.length, detail: failed.length ? `not loaded: ${failed.join(', ')}` : alive ? 'all loaded' : 'NovaDM exited' };
}

async function cookieOnDisk(exe, args) {
  const SECRET = 'secret-session-' + Date.now();
  let asked = false;
  const server = require('http').createServer((req, res) => { asked = true; res.setHeader('set-cookie', `session=${SECRET}; Max-Age=3600; Path=/`); res.end('<title>ok</title>ok'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(work, 'c-'));
  const p = run(exe, args, { env: { ...process.env, NOVADM_USERDATA: profile, NOVADM_OPEN: `http://127.0.0.1:${server.address().port}/` }, stdio: 'ignore' });
  let exited = false;
  p.on('exit', () => { exited = true; });
  for (let i = 0; i < 240 && !asked && !exited; i++) await sleep(250); // a slow build machine needs longer to start
  await sleep(3000);
  stop(p, false); // a normal close: cookies are flushed
  for (let i = 0; i < 120 && !exited; i++) await sleep(250);
  if (!exited) stop(p);
  server.close();
  // Windows keeps it in Network/, Linux in the partition folder itself.
  const file = ['Network', ''].map((d) => path.join(profile, 'Partitions', 'browser', d, 'Cookies')).find((f) => fs.existsSync(f));
  if (!file) return { found: false };
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT value, encrypted_value FROM cookies WHERE name = 'session'").get();
  db.close();
  const raw = fs.readFileSync(file).includes(Buffer.from(SECRET));
  // Linux: v11 is the keyring's key; v10 is Chromium's fixed, public key used when there is no keyring (no protection).
  const prefix = row ? Buffer.from(row.encrypted_value).subarray(0, 3).toString() : '';
  return { found: !!row, plain: !!row && (row.value === SECRET || raw), encrypted: !!row && row.encrypted_value.length > 0 && (WIN || prefix === 'v11'), encryptedBytes: row ? row.encrypted_value.length : 0, prefix };
}

(async () => {
  const results = [];
  const check = (name, ok, detail = '') => results.push({ name, ok, detail });

  const wire = await getCurrentFuseWire(EXE);
  const want = { RunAsNode: false, EnableCookieEncryption: true, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false, EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true, GrantFileProtocolExtraPrivileges: false }; // off since 1.8.0: NovaDM's pages are on app:// (SEC-108)
  for (const [k, on] of Object.entries(want)) check(`fuse ${k} ${on ? 'on' : 'off'}`, (wire[FuseV1Options[k]] === 49) === on);

  let r = await start(EXE, [script], { ELECTRON_RUN_AS_NODE: '1' });
  check('can not be used as a Node.js runner (ELECTRON_RUN_AS_NODE)', !r.ran);
  r = await start(EXE, [], { NODE_OPTIONS: `--require "${script}"` });
  check('NODE_OPTIONS can not load code into it', !r.ran);
  r = await start(EXE, ['--inspect=9339'], {});
  check('no debugger port with --inspect', !r.inspect);
  r = await start(EXE, [], { NOVADM_SELFTEST: script });
  check('test hook NOVADM_SELFTEST is off in the built app', !r.ran);

  // NovaDM's own pages (toolbar, panels, new tab) load from the package. A security fuse once
  // stopped them loading in the installed app while every check above still passed.
  const ui = await uiLoads(EXE);
  check("NovaDM's own pages load (toolbar, panels, new tab)", ui.ok, ui.detail);

  // A copy whose app code was changed must refuse to start. Electron checks this on Windows (and macOS) only; on Linux
  // the installed app's files belong to root, so a program running as the user can't change them.
  if (!WIN) {
    const asarFile = path.join(path.dirname(EXE), 'resources', 'app.asar');
    let writable = true;
    try { fs.accessSync(asarFile, fs.constants.W_OK); } catch { writable = false; }
    check('app code can not be changed by the user (Linux: root-owned files; Electron has no asar integrity on Linux)', !writable && fs.statSync(asarFile).uid === 0, `owner uid ${fs.statSync(asarFile).uid}`);
  } else {
  const copy = path.join(work, 'tampered');
  fs.cpSync(path.dirname(EXE), copy, { recursive: true });
  const asar = path.join(copy, 'resources', 'app.asar');
  const b = fs.readFileSync(asar);
  // A byte of the entry file, which every start reads: Electron checks a file's hash only when that file is read, so a
  // byte at a fixed place (it was 60 %) can land in a file read later and the check proves nothing (PR #305).
  const asarLib = require('@electron/asar');
  const entry = asarLib.statFile(asar, path.normalize(JSON.parse(asarLib.extractFile(asar, 'package.json').toString()).main)); // the library splits at the system's separator
  const i = 8 + asarLib.getRawHeader(asar).headerSize + Number(entry.offset) + Math.floor(entry.size / 2);
  b[i] ^= 0x20;
  fs.writeFileSync(asar, b);
  r = await start(path.join(copy, 'NovaDM.exe'), [], {}, 6000);
  check('a changed app.asar does not run', r.exited !== null, `exit code ${r.exited}`);
  }

  // Sign-in cookies are encrypted on disk: a page sets one, NovaDM closes normally, and the cookie
  // file is read directly (as malware or a copied backup could).
  const c = await cookieOnDisk(EXE, []);
  check('cookies are stored encrypted', c.found && !c.plain && c.encrypted, c.found ? `plain text: ${c.plain}, encrypted bytes: ${c.encryptedBytes}${WIN ? '' : `, key ${c.prefix} (v11: the keyring)`}` : 'cookie not written');
  if (process.argv.includes('--control')) {
    // Plain Electron (no fuses) for comparison: the same cookie lands in plain text.
    const d = await cookieOnDisk(path.join(__dirname, '..', 'node_modules', 'electron', 'dist', WIN ? 'electron.exe' : 'electron'), [path.join(__dirname, '..')]);
    console.log(`control, plain Electron: cookie in plain text = ${d.plain}`);
  }

  try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  let failed = 0;
  for (const x of results) { console.log(`${x.ok ? 'ok  ' : 'FAIL'}  ${x.name}${x.detail ? ` (${x.detail})` : ''}`); if (!x.ok) failed++; }
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();
