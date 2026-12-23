'use strict';
// Installs, updates and removes NovaDM the way a user does, and checks that nothing is lost or left behind.
//   node tools/check-install.js --old <last release's installer> --new <this build's installer> --asar <this build's app.asar> [--portable <exe>] [--out findings.json]
// It uses the real profile and the real install folder, so it only runs on a throwaway machine (GitHub Actions).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync } = require('child_process');

const WIN = process.platform === 'win32';
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await fn()) return true; await sleep(250); } return false; };

const PROFILE = WIN ? path.join(process.env.APPDATA || '', 'NovaDM') : path.join(os.homedir(), '.config', 'NovaDM');
const DIR = WIN ? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'NovaDM') : '/opt/NovaDM';
const EXE = path.join(DIR, WIN ? 'NovaDM.exe' : 'novadm');

const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5 * 60000 }); return { ok: r.status === 0, text: `${r.stdout || ''}${r.stderr || ''}`.trim(), status: r.status }; };
const install = (file) => (WIN ? run(file, ['/S', '/currentuser', `/D=${DIR}`]) : run('sudo', ['apt-get', 'install', '-y', '--reinstall', '--allow-downgrades', path.resolve(file)])); // --reinstall: the version may be the same

/** Starts the installed app, does `during`, closes it the normal way. Returns { stayed, closed }. */
async function session(exe, env, during) {
  const p = spawn(exe, [], { detached: !WIN, stdio: 'ignore', env: { ...process.env, ...env } });
  let exited = false;
  p.on('exit', () => { exited = true; });
  p.on('error', () => { exited = true; });
  await sleep(10000);
  const stayed = !exited;
  if (stayed) await during?.();
  if (WIN) run('taskkill', ['/PID', String(p.pid)]); else try { process.kill(p.pid, 'SIGTERM'); } catch {} // it may have ended
  const closed = await until(() => exited, 30000);
  if (!closed) { if (WIN) run('taskkill', ['/PID', String(p.pid), '/T', '/F']); else process.kill(-p.pid, 'SIGKILL'); }
  await sleep(1500);
  return { stayed, closed };
}

const readJson = (name) => { try { return JSON.parse(fs.readFileSync(path.join(PROFILE, name), 'utf8')); } catch { return null; } };

async function main() {
  if (process.env.GITHUB_ACTIONS !== 'true') { console.error('This changes the real install and profile: it runs only on GitHub Actions.'); process.exit(2); }
  const findings = [];
  const check = (ok, rule, message) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${rule}: ${message}`);
    if (!ok) findings.push({ check: 'install', rule, file: WIN ? 'build/installer.nsh' : 'package.json', line: 1, severity: 'medium', message: `${WIN ? 'Windows' : 'Linux'}: ${message}` });
  };

  // A site that signs you in with a cookie, and a file to download.
  const body = crypto.randomBytes(3 * 1024 * 1024);
  const cookies = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/file.bin') {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const a = m ? Number(m[1]) : 0; const b = m && m[2] ? Number(m[2]) : body.length - 1;
      res.writeHead(m ? 206 : 200, { 'content-length': b - a + 1, 'accept-ranges': 'bytes', etag: '"one"', ...(m ? { 'content-range': `bytes ${a}-${b}/${body.length}` } : {}) });
      return res.end(body.subarray(a, b + 1));
    }
    if (req.url === '/') { cookies.push(req.headers.cookie || ''); res.setHeader('set-cookie', 'session=kept; Max-Age=86400; Path=/'); }
    res.setHeader('content-type', 'text/html');
    return res.end('<title>Sign-in</title>ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}/`;

  // 1. The last release, used for a moment.
  let r = install(arg('--old'));
  check(r.ok && fs.existsSync(EXE), 'install-old', `the last release installs${r.ok ? '' : ` (${r.text.slice(-300)})`}`);
  let s = await session(EXE, { NOVADM_OPEN: site }, () => until(() => cookies.length, 20000));
  check(s.stayed && s.closed, 'start-old', 'the last release starts and closes');
  check(Boolean(readJson('settings.json') || fs.existsSync(PROFILE)), 'profile', `it keeps its profile in ${path.basename(PROFILE)}`);

  // 2. Settings, a bookmark-like list entry and an interrupted download that the update must not lose.
  const target = path.join(os.homedir(), 'novadm-update-test.bin');
  fs.writeFileSync(path.join(PROFILE, 'settings.json'), JSON.stringify({ ...readJson('settings.json'), theme: 'dark', connections: 7, autoResume: true }));
  const old = readJson('downloads.json') || { items: [] };
  old.items = [
    { id: 'kept', kind: 'http', name: 'finished.zip', savePath: path.join(os.homedir(), 'finished.zip'), sources: [`${site}finished.zip`], category: 'other', state: 'done', size: 10, received: 10, percent: 100, addedAt: Date.now() - 1000, completedAt: Date.now() },
    { id: 'cut', kind: 'http', name: path.basename(target), savePath: target, sources: [`${site}file.bin`], category: 'other', state: 'paused', wasRunning: true, size: body.length, received: 0, percent: 0, addedAt: Date.now(), resumable: true },
  ];
  fs.writeFileSync(path.join(PROFILE, 'downloads.json'), JSON.stringify(old));

  // 3. This build over it.
  r = install(arg('--new'));
  const sum = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return ''; } }; // missing: no match
  const inPlace = sum(path.join(DIR, 'resources', 'app.asar')) === sum(arg('--asar'));
  check(r.ok && inPlace, 'update', `this build installs over the last release${r.ok ? inPlace ? '' : ' (but the installed app is not this build)' : ` (${r.text.slice(-300)})`}`);
  const before = cookies.length;
  const whole = () => fs.existsSync(target) && fs.readFileSync(target).equals(body);
  s = await session(EXE, { NOVADM_OPEN: site }, async () => { await until(() => cookies.length > before, 20000); await until(whole, 40000); });
  check(s.stayed && s.closed, 'start-new', 'after the update NovaDM starts and closes');
  check(cookies.slice(before).some((c) => c.includes('session=kept')), 'keeps-sign-ins', 'a site is still signed in after the update');
  const set = readJson('settings.json') || {};
  check(set.theme === 'dark' && set.connections === 7, 'keeps-settings', 'settings survive the update');
  check((readJson('downloads.json')?.items || []).some((x) => x.id === 'kept' && x.state === 'done'), 'keeps-downloads', 'the download list survives the update');
  check(whole(), 'resumes-downloads', 'a download interrupted before the update finishes after it, byte for byte');

  // 4. Remove it: the user's data stays, everything the installer made goes.
  if (WIN) {
    const reg = (key) => run('reg', ['query', key, '/s']).text;
    run(path.join(DIR, 'Uninstall NovaDM.exe'), ['/S', '/currentuser']);
    check(await until(() => !fs.existsSync(EXE), 90000), 'uninstall', 'the uninstaller removes the program');
    await sleep(5000);
    const left = fs.existsSync(DIR) ? fs.readdirSync(DIR) : [];
    check(!left.length, 'uninstall-files', `no files stay in the program folder${left.length ? `: ${left.slice(0, 10).join(', ')}` : ''}`);
    const apps = reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall');
    check(!/NovaDM/.test(apps), 'uninstall-list', 'NovaDM is gone from the list of installed apps');
    check(!/NovaDM/i.test(reg('HKCU\\Software\\Classes\\novadm')), 'uninstall-links', 'novadm: links no longer point to it');
    check(!/NovaDM/i.test(reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run')), 'uninstall-autostart', 'it is not left in the programs started with Windows');
    const links = [path.join(os.homedir(), 'Desktop', 'NovaDM.lnk'), path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'NovaDM.lnk')].filter((f) => fs.existsSync(f));
    check(!links.length, 'uninstall-shortcuts', `no shortcuts stay${links.length ? `: ${links.map((f) => path.basename(path.dirname(f))).join(', ')}` : ''}`);
  } else {
    r = run('sudo', ['apt-get', 'purge', '-y', 'novadm']);
    check(r.ok, 'uninstall', `apt removes it${r.ok ? '' : ` (${r.text.slice(-300)})`}`);
    const left = [DIR, '/usr/bin/novadm', '/usr/share/applications/novadm.desktop', '/etc/apparmor.d/novadm', '/etc/alternatives/novadm'].filter((f) => { try { fs.lstatSync(f); return true; } catch { return false; } });
    check(!left.length, 'uninstall-files', `nothing the package installed stays${left.length ? `: ${left.join(', ')}` : ''}`);
  }
  check(fs.existsSync(path.join(PROFILE, 'settings.json')), 'keeps-user-data', 'removing the program keeps the user\'s own data');

  if (arg('--portable')) {
    const seen = cookies.length;
    s = await session(path.resolve(arg('--portable')), { NOVADM_OPEN: site, NOVADM_USERDATA: fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-portable-')) }, () => until(() => cookies.length > seen, 40000));
    check(s.stayed && cookies.length > seen, 'portable', 'the portable version starts and opens a page');
  }
  server.close();

  const text = `### Install, update, remove on ${WIN ? 'Windows' : 'Linux'}: ${findings.length ? `${findings.length} problem(s)` : 'all good'}\n${findings.map((f) => `- ${f.rule}: ${f.message}`).join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  for (const f of findings) console.log(`::warning title=QC install/${f.rule}::${f.message.replace(/\n/g, ' ')}`);
  if (process.argv.includes('--strict') && findings.length) process.exitCode = 1;
  if (arg('--out')) fs.writeFileSync(arg('--out'), JSON.stringify({ commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), group: 'release', checks: ['install'], findings }));
}

main().then(() => process.exit(), (e) => { console.error(e.stack || e); process.exit(1); });
