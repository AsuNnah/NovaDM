'use strict';
// After a download finishes:
//  - Mark of the Web: the file gets a Zone.Identifier stream (ZoneId=3, "from the internet"), like
//    browsers write, so Windows SmartScreen and Office Protected View check it before it runs.
//  - Virus scan with Microsoft Defender's command-line scanner (MpCmdRun.exe), when installed.
//  - Videos saved as fragments (HLS, DASH, joined tracks) become a normal MP4 with FFmpeg, if it is
//    installed: players start at once and jump without delay (makeFaststart).
// Only Windows and NTFS support these; elsewhere they are skipped quietly.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function markOfTheWeb(file, { url = '', referrer = '', incognito = false } = {}) {
  if (process.platform !== 'win32') return false;
  const lines = ['[ZoneTransfer]', 'ZoneId=3'];
  // Private tabs: say "from the internet" without recording where (as Chromium does).
  if (incognito) lines.push('HostUrl=about:internet');
  else {
    if (/^https?:/i.test(referrer)) lines.push('ReferrerUrl=' + referrer);
    if (/^https?:/i.test(url)) lines.push('HostUrl=' + url);
  }
  try {
    fs.writeFileSync(file + ':Zone.Identifier', lines.join('\r\n') + '\r\n');
    return true;
  } catch {
    return false; // FAT/exFAT drives have no alternate data streams
  }
}

/** Every file under dir gets the mark (files unpacked from a downloaded archive, as Windows Explorer does). */
function markTree(dir, opts) {
  let n = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += markTree(p, opts);
    else if (e.isFile() && markOfTheWeb(p, opts)) n++;
  }
  return n;
}

function readMarkOfTheWeb(file) {
  try { return fs.readFileSync(file + ':Zone.Identifier', 'utf8'); } catch { return ''; }
}

const versionKey = (name) => name.split(/[.-]/).map((x) => String(Number(x) || 0).padStart(8, '0')).join('.');

/** Path of Defender's MpCmdRun.exe (newest platform version first), or ''. */
function findDefender() {
  if (process.platform !== 'win32') return '';
  const cands = [];
  try {
    const plat = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows Defender', 'Platform');
    const dirs = fs.readdirSync(plat).sort((a, b) => (versionKey(a) < versionKey(b) ? 1 : -1));
    for (const d of dirs) cands.push(path.join(plat, d, 'MpCmdRun.exe'));
  } catch {}
  cands.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe'));
  return cands.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || '';
}

/**
 * Read MpCmdRun's output. Its exit code is 2 both for "threat found" and for "scan failed", so the
 * text decides. Returns { result: 'clean' | 'threat' | 'error', detail }.
 */
function parseScanOutput(out) {
  const text = String(out || '');
  if (/found no threats/i.test(text)) return { result: 'clean', detail: '' };
  const m = /found\s+(\d+)\s+threats?/i.exec(text);
  if (m && Number(m[1]) > 0) {
    const name = /Threat\s*:\s*(.+)/i.exec(text);
    return { result: 'threat', detail: name ? name[1].trim() : `${m[1]} threat(s)` };
  }
  const fail = /\[Failed\][^\r\n]*|Failed with hr\s*=\s*\S+/i.exec(text);
  return { result: 'error', detail: fail ? fail[0].trim() : 'The scan did not finish' };
}

let defenderPath = null;
let running = { at: 0, ok: true };
/** Is Defender's service running? (With another antivirus active it is stopped, and MpCmdRun then only fails.) Cached for a minute. */
function defenderRunning() {
  if (Date.now() - running.at < 60000) return Promise.resolve(running.ok);
  return new Promise((resolve) => {
    execFile('sc.exe', ['query', 'WinDefend'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      running = { at: Date.now(), ok: err ? true : /STATE\s*:\s*\d+\s+RUNNING/i.test(String(stdout)) }; // a failed query: try the scan anyway
      resolve(running.ok);
    });
  });
}

/** ClamAV's scanners, fastest first: clamdscan (the clamav-daemon package) and clamscan (loads its database on each scan). */
const CLAMAV = ['/usr/bin/clamdscan', '/usr/bin/clamscan'];
/** ClamAV's answer: exit 0 clean, 1 a threat ("<file>: <name> FOUND"), anything else did not finish. */
function parseClamOutput(code, out) {
  if (code === 0) return { result: 'clean', detail: '' };
  if (code === 1) {
    const m = /:\s*(.+?)\s+FOUND\s*$/m.exec(String(out || ''));
    // --alert-exceeds-max: a file over ClamAV's size limits was not (fully) scanned; that is not a clean result either.
    if (m && /^Heuristics\.Limits\.Exceeded/.test(m[1])) return { result: 'error', detail: 'Too large for ClamAV to scan' };
    return { result: 'threat', detail: m ? m[1] : 'threat' };
  }
  const last = String(out || '').trim().split(/\r?\n/).pop();
  return { result: 'error', detail: last || 'The scan did not finish' };
}
/** Linux: scan with ClamAV when it is installed. The daemon is tried first; when it isn't running, clamscan. */
async function scanWithClamAV(file, timeoutMs, scanners = CLAMAV) {
  const found = scanners.filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!found.length) return { result: 'unavailable', detail: 'ClamAV is not installed' };
  let r = null;
  for (const exe of found) {
    // --fdpass: the daemon runs as its own user and could not open files in the user's folders by name.
    // clamscan: -r for a torrent's folder, and files over its size limits reported instead of passed as clean.
    const args = [...(/clamdscan$/.test(exe) ? ['--fdpass'] : ['-r', '--alert-exceeds-max']), '--no-summary', file];
    r = await new Promise((resolve) => execFile(exe, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      const parsed = parseClamOutput(code, `${stdout || ''}\n${stderr || ''}`);
      if (parsed.result === 'error' && err && err.killed) parsed.detail = 'The scan took too long';
      resolve(parsed);
    }));
    if (r.result !== 'error') return r;
  }
  return r;
}

/** Scan one file. Resolves { result: 'clean'|'threat'|'error'|'unavailable', detail }. */
async function scanFile(file, { timeoutMs = 5 * 60 * 1000 } = {}) {
  if (process.platform === 'linux') return scanWithClamAV(file, timeoutMs);
  if (defenderPath === null) defenderPath = findDefender();
  if (!defenderPath) return { result: 'unavailable', detail: 'Microsoft Defender is not available' };
  if (!(await defenderRunning())) return { result: 'unavailable', detail: 'Microsoft Defender is turned off (another antivirus is in charge)' };
  return new Promise((resolve) => {
    execFile(defenderPath, ['-Scan', '-ScanType', '3', '-File', file], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const parsed = parseScanOutput(`${stdout || ''}\n${stderr || ''}`);
      if (parsed.result === 'error' && err && err.killed) parsed.detail = 'The scan took too long';
      resolve(parsed);
    });
  });
}

/** Should this download be scanned? setting: 'programs' (programs + archives) | 'all' | 'off'. */
function wantsScan(setting, category) {
  if (setting === 'all') return true;
  if (setting === 'off') return false;
  return category === 'programs' || category === 'archives';
}

// Not plain .gz/.bz2/.xz: tar.exe only reads those when there is a tar inside.
const ARCHIVE_EXT = /\.(zip|7z|rar|tar|tgz|tbz2|txz|tar\.gz|tar\.bz2|tar\.xz|tar\.zst|cab|iso)$/i;

function isArchive(file) { return ARCHIVE_EXT.test(file || ''); }

/**
 * Unpack an archive into a new folder next to it (named after it), with libarchive (Windows' own tar.exe, Linux's bsdtar)
 * (libarchive: zip, tar.*, 7z, rar, cab, iso, as far as the Windows version supports them). It
 * refuses entries with absolute paths or ".." on its own. Resolves { ok, folder, error }.
 */
function extractArchive(file, { tarPath } = {}) {
  const dir = path.dirname(file);
  const base = path.basename(file).replace(ARCHIVE_EXT, '') || 'extracted';
  let dest = path.join(dir, base);
  for (let i = 1; fs.existsSync(dest); i++) dest = path.join(dir, `${base} (${i})`);
  fs.mkdirSync(dest, { recursive: true });
  const tar = tarPath || require('../util').tarPath();
  return new Promise((resolve) => {
    // An archive with a password: tar would ask for it and wait. With one that can't be right it says so at once.
    execFile(tar, ['--passphrase', 'none', '-xf', file, '-C', dest], { windowsHide: true, timeout: 30 * 60 * 1000 }, (err, _out, errOut) => {
      if (err) {
        try { fs.rmSync(dest, { recursive: true, force: true }); } catch {} // made for this unpacking only; what came out is half and unmarked
        if (/incorrect passphrase/i.test(errOut)) return resolve({ ok: false, folder: '', error: 'it has a password, open it with a program that asks for it' });
        return resolve({ ok: false, folder: '', error: String(errOut || err.message).trim().split(/\r?\n/)[0].trim() || 'Could not unpack this archive' });
      }
      resolve({ ok: true, folder: dest });
    });
  });
}

/** A fragmented MP4 (moof boxes, or mvex in the moov): what video downloads save before makeFaststart. */
function isFragmentedMp4(file) {
  const { readBoxes, child } = require('../media/mp4');
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(Math.min(1 << 20, fs.fstatSync(fd).size));
    fs.readSync(fd, head, 0, head.length, 0);
    const boxes = readBoxes(head);
    const moov = boxes.find((b) => b.type === 'moov');
    return boxes.some((b) => b.type === 'moof') || !!(moov && child(head, moov, 'mvex'));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Rewrite a fragmented MP4 as a normal one with its index first (FFmpeg -c copy -movflags +faststart;
 * nothing is re-encoded). The original is replaced only when FFmpeg succeeded and the result is
 * about as big; otherwise it stays as it is. { ok, size } or { ok: false, error }.
 */
async function makeFaststart(file, ffmpeg, { retries = 10, waitMs = 1000 } = {}) {
  const tmp = file + '.faststart.part';
  try {
    await ffmpeg.run(['-i', file, '-map', '0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', tmp]);
    const before = fs.statSync(file).size;
    const after = fs.statSync(tmp).size;
    if (after < before * 0.9) throw new Error(`FFmpeg's file is too small (${after} of ${before} bytes)`);
    // A player may still have the video open: try again for a while before giving up.
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); break; } catch (e) {
        if (i >= retries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    return { ok: true, size: after };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return { ok: false, error: String(e && e.message || e) };
  }
}

module.exports = { markOfTheWeb, markTree, readMarkOfTheWeb, parseScanOutput, parseClamOutput, scanWithClamAV, scanFile, wantsScan, isArchive, extractArchive, isFragmentedMp4, makeFaststart };
