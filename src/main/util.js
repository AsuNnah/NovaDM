'use strict';
const { getDomain } = require('tldts-experimental');
const path = require('path');
const fs = require('fs');

const CATEGORIES = {
  video: ['mp4', 'mkv', 'webm', 'avi', 'mov', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'm2ts', 'ogv'],
  music: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma', 'alac', 'aiff'],
  images: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'tif', 'tiff', 'ico'],
  documents: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'odt', 'ods', 'odp', 'epub', 'csv', 'md', 'srt', 'vtt'],
  archives: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst', 'iso', 'cab'],
  // Everything a double-click can run is a program, so the default virus scan covers it.
  programs: ['exe', 'msi', 'msix', 'appx', 'apk', 'xapk', 'bat', 'cmd', 'dmg', 'deb', 'rpm', 'appimage',
    'scr', 'com', 'pif', 'cpl', 'msp', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'hta', 'jar', 'lnk', 'reg',
    'sh', 'run', 'bin', 'desktop'],
};
const CATEGORY_LABELS = {
  video: 'Video', music: 'Music', images: 'Images', documents: 'Documents',
  archives: 'Archives', programs: 'Programs', other: 'Other',
};

const MIME_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/quicktime': 'mov',
  'video/x-msvideo': 'avi', 'video/x-flv': 'flv', 'video/mp2t': 'ts', 'video/3gpp': '3gp', 'video/ogg': 'ogv',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
  'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/webm': 'weba',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/x-zip-compressed': 'zip',
  'application/x-rar-compressed': 'rar', 'application/vnd.rar': 'rar', 'application/x-7z-compressed': '7z',
  'application/gzip': 'gz', 'application/x-msdownload': 'exe', 'application/x-msi': 'msi',
  'application/vnd.android.package-archive': 'apk', 'text/vtt': 'vtt', 'application/x-subrip': 'srt',
  'application/msword': 'doc', 'text/plain': 'txt', 'text/csv': 'csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function categoryOf(name, mime) {
  const ext = extOf(name);
  for (const [cat, list] of Object.entries(CATEGORIES)) if (list.includes(ext)) return cat;
  if (mime) {
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'music';
    if (mime.startsWith('image/')) return 'images';
  }
  return 'other';
}

// Windows device names, tested on the part before the first dot: `aux.tar.gz` is the AUX device too (AU-23).
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
// Text-direction overrides and invisible characters would let `invoice<RLO>gpj.exe` look like `invoiceexe.jpg`.
// (Not U+200C / U+200D: Persian and emoji need them.)
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
function sanitizeFilename(name, fallback = 'download') {
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  let n = String(name || '').replace(INVISIBLE, '').replace(/[\u0000-\u001f<>:"/\\|?*\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/[. ]+$/, '');
  if (!n) n = fallback;
  const ext = extOf(n);
  if (RESERVED.test(n.split('.')[0].replace(/[ .]+$/, ''))) n = '_' + n;
  // Short enough for a Windows path, and for a Linux file name: 255 bytes with ".part.meta.tmp" and " (12)" added,
  // where one Japanese or Thai character takes 3.
  const tail = ext ? '.' + ext : '';
  const base = [...n.slice(0, n.length - tail.length)]; // whole characters
  let length = base.join('').length; let bytes = Buffer.byteLength(base.join(''));
  while (length > 175 - tail.length || bytes > 230 - tail.length) { const c = base.pop(); length -= c.length; bytes -= Buffer.byteLength(c); }
  return base.join('').replace(/[. ]+$/, '') + tail;
}

function filenameFromDisposition(cd) {
  if (!cd) return '';
  let m = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(cd);
  if (m) {
    const raw = m[2].trim().replace(/^"|"$/g, '');
    const charset = m[1].trim().toLowerCase();
    if (charset && !/^utf-?8$/.test(charset)) {
      // filename*=iso-8859-1''caf%E9.txt: the bytes are in that charset, not UTF-8.
      try { return new TextDecoder(charset).decode(Buffer.from(raw.replace(/%([0-9a-f]{2})/gi, (_x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')); } catch {}
    }
    try { return decodeURIComponent(raw); } catch {}
  }
  m = /filename\s*=\s*"([^"]*)"/i.exec(cd) || /filename\s*=\s*([^;]+)/i.exec(cd);
  if (m) {
    const raw = m[1].trim();
    try { return decodeURIComponent(escape(raw)); } catch { return raw; } // fix UTF-8 sent as latin1
  }
  return '';
}

function filenameFromUrl(u) {
  try {
    const url = new URL(u);
    let last = url.pathname.split('/').filter(Boolean).pop() || '';
    try { last = decodeURIComponent(last); } catch {}
    return last || url.hostname;
  } catch {
    return '';
  }
}

function ensureExt(name, mime) {
  if (extOf(name)) return name;
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  const ext = MIME_EXT[base];
  return ext ? `${name}.${ext}` : name;
}

/** Moves a finished file into place, next to a file that got the same name meanwhile. Returns where it is. */
function moveInPlace(from, to) {
  const dest = fs.existsSync(to) ? uniquePath(to) : to;
  fs.renameSync(from, dest);
  return dest;
}

function uniquePath(p, reserved = new Set()) {
  if (!fs.existsSync(p) && !fs.existsSync(p + '.part') && !reserved.has(p.toLowerCase())) return p;
  const dir = path.dirname(p);
  const ext = path.extname(p);
  const base = path.basename(p, ext);
  for (let i = 1; i < 10000; i++) {
    const cand = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(cand) && !fs.existsSync(cand + '.part') && !reserved.has(cand.toLowerCase())) return cand;
  }
  return path.join(dir, `${base} ${Date.now()}${ext}`);
}


function hostOf(u) {
  try { return new URL(u).hostname.toLowerCase(); } catch { return ''; }
}

// Site key (SEC-106): the registrable domain from the Public Suffix List, with its private part, so each name on a
// shared host (alice.github.io) is its own site. IP addresses, localhost and a bare suffix are their own site.
function siteOf(u) {
  const host = hostOf(u);
  if (!host) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[') || host === 'localhost') return host;
  return getDomain(host, { allowPrivateDomains: true }) || host;
}

/** Text for a native menu item: Windows reads "&" as a keyboard-shortcut mark, so a literal one is doubled. */
function menuText(s) { return String(s == null ? '' : s).replace(/&/g, '&&'); }


function uid() {
  return Date.now().toString(36) + require('crypto').randomBytes(4).toString('hex').slice(0, 6);
}

/** Where the address that starts at `from` ends: at a space or quote, or a bracket that was opened before it. */
function linkEnd(s, from, magnet) {
  let open = 0; let i = from;
  for (; i < s.length; i++) {
    const c = s[i];
    if (/[\s"'<>]/.test(c)) break;
    if (c === '(') open++;
    else if (c === ')' && --open < 0) break;
    else if (!magnet && /[\]{}]/.test(c)) break;
    else if (!magnet && c === '[') { // only a whole [...] belongs to it: img[001-120].jpg
      let j = i + 1;
      while (j < s.length && !/[\s[\]"'<>]/.test(s[j])) j++;
      if (s[j] !== ']') break;
      i = j;
    }
  }
  while (i > from && /[.,;:!?]/.test(s[i - 1])) i--; // a full stop after it
  return i;
}

// http(s) links in a piece of text (clipboard, pasted lists), in order, without duplicates.
function extractLinks(text, max = 1000) {
  const s = String(text || '');
  const out = new Set();
  const re = /magnet:\?|https?:\/\//gi;
  let m;
  while ((m = re.exec(s)) && out.size < max) {
    const start = re.lastIndex;
    const end = linkEnd(s, start, m[0][0].toLowerCase() === 'm');
    if (end > start) out.add(s.slice(m.index, end));
    re.lastIndex = Math.max(start, end);
  }
  return [...out];
}

/**
 * Batch pattern: "https://site/img[001-120].jpg" or "file[a-f].zip" expands to every link in the
 * range (zero-padding kept). Several ranges multiply. Returns [url] unchanged when there is none.
 */
function expandPattern(url, max = 10000) {
  const m = /\[(\d+)-(\d+)\]|\[([a-z])-([a-z])\]/i.exec(url);
  if (!m) return [url];
  const before = url.slice(0, m.index);
  const after = url.slice(m.index + m[0].length);
  const items = [];
  if (m[1] !== undefined) {
    const a = Number(m[1]); const b = Number(m[2]);
    const width = m[1].length === m[2].length && m[1].startsWith('0') ? m[1].length : 0;
    const step = a <= b ? 1 : -1;
    for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
      items.push(width ? String(i).padStart(width, '0') : String(i));
      if (items.length > max) break;
    }
  } else {
    const a = m[3].charCodeAt(0); const b = m[4].charCodeAt(0);
    const step = a <= b ? 1 : -1;
    for (let c = a; step > 0 ? c <= b : c >= b; c += step) items.push(String.fromCharCode(c));
  }
  const out = [];
  for (const it of items) {
    for (const rest of expandPattern(before + it + after, max)) {
      out.push(rest);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** Which hash a checksum string is (by length): 'md5' | 'sha1' | 'sha256' | 'sha512' | ''. */
function hashKind(hex) {
  const h = String(hex || '').trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(h)) return '';
  return { 32: 'md5', 40: 'sha1', 64: 'sha256', 128: 'sha512' }[h.length] || '';
}

/** A Retry-After header (seconds or a date) as a wait in ms, at most 2 minutes. */
function retryAfterMs(v) {
  if (!v) return 0;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.min(120000, n * 1000);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.min(120000, Math.max(0, t - Date.now())) : 0;
}

// TD-012: an add-on update keeps the copy it replaces (one only), so a broken upstream build has a way back.
const PREV = '.previous';
/** Move an installed add-on folder aside before an update writes a new one; version is shown on the Go back button. */
function keepPrevious(dir, version) {
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir + PREV, { recursive: true, force: true });
  fs.renameSync(dir, dir + PREV);
  fs.writeFileSync(require('path').join(dir + PREV, 'previous.json'), JSON.stringify({ version: version || '' }));
}
/** The kept copy's version ('' when unknown), or null when none is kept. */
function previousVersion(dir) {
  if (!fs.existsSync(dir + PREV)) return null;
  try { return String(JSON.parse(fs.readFileSync(require('path').join(dir + PREV, 'previous.json'), 'utf8')).version || ''); } catch { return ''; }
}
/** Put the kept copy back in place of the current one. */
function restorePrevious(dir) {
  if (!fs.existsSync(dir + PREV)) throw new Error('No earlier copy is kept');
  const aside = dir + '.old';
  fs.rmSync(aside, { recursive: true, force: true });
  if (fs.existsSync(dir)) fs.renameSync(dir, aside); // a running exe makes this fail before anything is deleted
  fs.renameSync(dir + PREV, dir);
  fs.rmSync(require('path').join(dir, 'previous.json'), { force: true });
  fs.rmSync(aside, { recursive: true, force: true });
}

// Windows' own tar.exe and Linux's bsdtar (libarchive-tools, a .deb dependency) are both libarchive: zip, tar.*, 7z, rar,
// cab and iso with the same arguments.
const tarPath = (platform = process.platform) => (platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar');
/** A program's file name on this system: "yt-dlp.exe" on Windows, "yt-dlp" elsewhere. */
const exeName = (base, platform = process.platform) => (platform === 'win32' ? base + '.exe' : base);

/**
 * Linux: stop being the default app for a type (Electron can't remove a link handler there): drop desktop from that
 * type's lines in mimeapps.list. Other apps on the line stay. Returns whether the file changed.
 */
function dropMimeDefault(file, mime, desktop) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  let changed = false;
  const lines = [];
  for (const line of text.split('\n')) {
    const m = /^([^=#[]+)=(.*)$/.exec(line);
    const apps = m && m[1].trim() === mime ? m[2].split(';').filter(Boolean) : null;
    if (!apps || !apps.includes(desktop)) { lines.push(line); continue; }
    changed = true;
    const rest = apps.filter((a) => a !== desktop);
    if (rest.length) lines.push(`${m[1]}=${rest.join(';')};`);
  }
  if (changed) fs.writeFileSync(file, lines.join('\n'));
  return changed;
}

/**
 * Put a download's written data on the disk, before its progress is saved. A disk that lost the data says so only once, so
 * the error stays on the engine (`owner.syncError`) and every later sync fails too: the last good progress stays.
 * Other errors (a network drive that can't sync) don't count.
 */
function syncFile(owner, fd) {
  // One at a time: of two syncs running together, only one may be told about the error.
  const p = (owner.syncing || Promise.resolve()).then(async () => {
    const err = owner.syncError || await new Promise((r) => fs.fdatasync(fd, r));
    if (err && ['EIO', 'ENOSPC', 'EDQUOT'].includes(err.code)) { owner.syncError = err; throw err; }
  });
  owner.syncing = p.catch(() => {});
  return p;
}

/** Bytes per second over the last 3 seconds, from [time, bytes] samples. Nothing lately is 0, not the last known speed. */
function speedOf(samples, now = Date.now()) {
  const recent = samples.filter(([t]) => t >= now - 3000);
  return recent.length ? Math.round((recent.reduce((s, x) => s + x[1], 0) * 1000) / Math.max(1000, now - recent[0][0])) : 0;
}

/** A recording that broke off (NovaDM closed, disk full) is kept under its own name before a new one starts. */
function keepRecording(part, savePath) {
  try { if (fs.statSync(part).size > 0) moveInPlace(part, uniquePath(savePath.replace(/(\.\w+)?$/, ' (earlier)$1'))); } catch {} // there is none
}

module.exports = {
  tarPath, keepRecording, exeName, dropMimeDefault,
  CATEGORIES, CATEGORY_LABELS, extOf, categoryOf, sanitizeFilename, filenameFromDisposition,
  filenameFromUrl, ensureExt, uniquePath, moveInPlace, hostOf, retryAfterMs, siteOf, menuText, uid,
  extractLinks, expandPattern, hashKind, keepPrevious, previousVersion, restorePrevious, speedOf, syncFile,
};
