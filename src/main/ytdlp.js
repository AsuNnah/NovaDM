'use strict';
// Optional yt-dlp add-on: finds the videos of 1,000+ sites that NovaDM's own detection can't see.
// Installed on demand from the official release (github.com/yt-dlp/yt-dlp), checked against the
// SHA-256 list published with it, or the user's own yt-dlp.exe. NovaDM only asks yt-dlp what a page
// offers (-J); the downloading itself is done by NovaDM's engines. Each site's terms apply.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { keepPrevious, exeName } = require('./util');
const { execFile } = require('child_process');

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
// The release's file for this system (Linux: the standalone x86-64 build), and the name NovaDM keeps it under.
const ASSET = (platform = process.platform) => (platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp_linux');

/** "1a2b...  yt-dlp.exe" lines -> sha256 of yt-dlp.exe, or ''. */
function shaFromList(text, name = 'yt-dlp.exe') {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return '';
}

/** Cookies (Electron's cookie objects) in the Netscape cookies.txt format yt-dlp reads. */
function netscapeCookies(cookies) {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const c of cookies || []) {
    const domain = c.domain || '';
    lines.push([
      domain, domain.startsWith('.') ? 'TRUE' : 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE',
      c.expirationDate ? Math.floor(c.expirationDate) : 0, c.name, c.value,
    ].join('\t'));
  }
  return lines.join('\n') + '\n';
}

// Neither codec known (a direct link to the file itself): like yt-dlp, take it as picture and sound together.
const unknownCodecs = (f) => f.vcodec == null && f.acodec == null;
const hasV = (f) => unknownCodecs(f) || (f.vcodec && f.vcodec !== 'none');
const hasA = (f) => unknownCodecs(f) || (f.acodec && f.acodec !== 'none');
const isHls = (f) => /m3u8/.test(f.protocol || '');
const isPlain = (f) => /^https?$/.test(f.protocol || '');
const sizeOf = (f) => f.filesize || f.filesize_approx || 0;

/**
 * yt-dlp's JSON (-J) -> what NovaDM can offer: { title, duration, choices: [{ label, spec }] }.
 * spec is a NovaDM download spec: http, hls, or merge (separate video + audio files).
 */
function choicesFrom(info) {
  const formats = (info.formats || (info.url ? [info] : [])).filter((f) => f.url && !/^(mhtml|f4m|ism|rtmp)/.test(f.protocol || '') && !(f.has_drm));
  const headersOf = (f) => {
    const h = {};
    for (const [k, v] of Object.entries(f.http_headers || {})) if (typeof v === 'string' && !/^(user-agent|accept|accept-language|sec-)/i.test(k)) h[k.toLowerCase()] = v;
    return h;
  };
  const title = String(info.title || 'video').slice(0, 150);
  const out = [];
  const seen = new Set();
  const push = (label, spec, height) => { if (seen.has(label)) return; seen.add(label); out.push({ label, spec: { ...spec, pageUrl: info.webpage_url || '' }, height: height || 0 }); };
  // Complete files and streams (picture and sound together), best first.
  const combined = formats.filter((f) => hasV(f) && hasA(f) && (isPlain(f) || isHls(f))).sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0));
  for (const f of combined) {
    const label = `${f.height ? f.height + 'p' : f.format_note || f.format_id} ${isHls(f) ? 'stream' : (f.ext || '').toUpperCase()}`.trim();
    if (isHls(f)) push(label, { kind: 'hls', playlistUrl: f.url, headers: headersOf(f), name: `${title}.mp4`, category: 'video', meta: { duration: info.duration || 0, height: f.height || 0, width: f.width || 0 } }, f.height);
    else push(label, { kind: 'http', url: f.url, sources: [f.url], headers: headersOf(f), name: `${title}.${f.ext || 'mp4'}`, size: sizeOf(f) || -1, category: 'video' }, f.height);
  }
  // Best picture-only + best sound-only files, joined by NovaDM (MP4 first: no FFmpeg needed).
  const videos = formats.filter((f) => hasV(f) && !hasA(f) && isPlain(f)).sort((a, b) => (b.height || 0) - (a.height || 0) || ((a.ext === 'mp4') ? -1 : 1) || (b.tbr || 0) - (a.tbr || 0));
  const audios = formats.filter((f) => hasA(f) && !hasV(f) && isPlain(f)).sort((a, b) => ((a.ext === 'm4a') ? -1 : (b.ext === 'm4a') ? 1 : 0) || (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  if (videos.length && audios.length) {
    const byHeight = new Map();
    for (const v of videos) if (!byHeight.has(v.height)) byHeight.set(v.height, v);
    for (const v of byHeight.values()) {
      const a = v.ext === 'mp4' ? (audios.find((x) => x.ext === 'm4a') || audios[0]) : (audios.find((x) => x.ext === 'webm') || audios[0]);
      push(`${v.height || '?'}p ${v.ext === 'mp4' && a.ext === 'm4a' ? 'MP4' : 'video'} (picture + sound)`, {
        kind: 'merge', name: `${title}.mp4`, category: 'video', size: (sizeOf(v) + sizeOf(a)) || -1,
        mergeSource: { type: 'direct', tracks: [{ kind: 'video', url: v.url, headers: headersOf(v), duration: info.duration || 0 }, { kind: 'audio', url: a.url, headers: headersOf(a), duration: info.duration || 0 }] },
        meta: { duration: info.duration || 0, height: v.height || 0, width: v.width || 0 },
      }, v.height);
    }
  }
  if (audios.length) {
    const a = audios[0];
    push(`Sound only (${(a.ext || '').toUpperCase()})`, { kind: 'http', url: a.url, sources: [a.url], headers: headersOf(a), name: `${title}.${a.ext || 'm4a'}`, size: sizeOf(a) || -1, category: 'music' }, -1);
  }
  out.sort((x, y) => y.height - x.height);
  return { title, duration: info.duration || 0, thumbnail: info.thumbnail || '', choices: [...out.slice(0, 12), ...subtitleChoices(info, title)].map(({ label, spec }) => ({ label, spec })) };
}

/**
 * Subtitles as WebVTT files named like the video (title.en.vtt) in the video folder, so players
 * load them with it: the site's own subtitles (English first, up to 6) and the automatic captions in
 * the video's language when it has no subtitles of its own in that language.
 */
function subtitleChoices(info, title) {
  const vtt = (tracks) => (Array.isArray(tracks) ? tracks.find((t) => t && t.ext === 'vtt' && /^https?:/.test(t.url || '')) : null);
  const label = (lang, tracks) => ((Array.isArray(tracks) && tracks.find((t) => t && t.name)) || {}).name || lang;
  const spec = (lang, t) => ({ kind: 'http', url: t.url, sources: [t.url], headers: {}, name: `${title}.${lang}.vtt`, size: -1, category: 'video', pageUrl: info.webpage_url || '' });
  const own = Object.entries(info.subtitles || {}).filter(([lang, tracks]) => lang !== 'live_chat' && vtt(tracks))
    .sort(([a], [b]) => (b.startsWith('en') - a.startsWith('en')) || a.localeCompare(b)).slice(0, 6);
  const out = own.map(([lang, tracks]) => ({ label: `Subtitles: ${label(lang, tracks)} (VTT)`, spec: spec(lang, vtt(tracks)) }));
  const orig = info.language || '';
  const auto = info.automatic_captions || {};
  const autoKey = auto[`${orig}-orig`] ? `${orig}-orig` : orig && auto[orig] ? orig : '';
  if (autoKey && !own.some(([lang]) => lang.split('-')[0] === orig)) {
    const t = vtt(auto[autoKey]);
    if (t) out.push({ label: `Subtitles: ${label(orig, auto[autoKey]).replace(/\s*\(Original\)$/i, '')} (automatic, VTT)`, spec: spec(orig, t) });
  }
  return out;
}

/** Do two YouTube file links lead to the same file? False for links of any other site. */
function sameYouTubeFile(a, b) {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    return [x, y].every((u) => /\.googlevideo\.com$/i.test(u.hostname) && u.searchParams.get('clen'))
      && ['itag', 'clen', 'lmt', 'xtags'].every((k) => x.searchParams.get(k) === y.searchParams.get(k));
  } catch { return false; }
}

class YtDlp {
  /** ctx: { settings, userDataDir, download(url, dest, onProgress), fetchText(url), run (tests) } */
  constructor(ctx) {
    this.settings = ctx.settings;
    this.dir = path.join(ctx.userDataDir, 'tools', 'yt-dlp');
    this.download = ctx.download;
    this.fetchText = ctx.fetchText;
    this.runner = ctx.run || null;
    this.installing = null;
  }

  exe() {
    const custom = this.settings.get('ytdlpPath');
    if (custom && fs.existsSync(custom)) return custom;
    const own = path.join(this.dir, exeName('yt-dlp'));
    return fs.existsSync(own) ? own : '';
  }

  /** The version of NovaDM's own copy ('' when the user's own copy is in use: its version says nothing about ours). */
  async ownVersion() { const st = await this.status(); return st.custom ? '' : st.version || ''; }

  available() { return !!(this.runner || this.exe()); }

  async status() {
    const exe = this.exe();
    if (!exe) return { installed: false, installing: !!this.installing };
    const version = await new Promise((resolve) => {
      // 60 s: yt-dlp.exe unpacks itself on its first start, and a virus scan of a new copy can make that slow.
      try { execFile(exe, ['--version'], { windowsHide: true, timeout: 60000 }, (err, out) => resolve(err ? '' : String(out).trim())); } catch { resolve(''); }
    });
    return { installed: !!version, version, path: exe, custom: !!this.settings.get('ytdlpPath'), installing: !!this.installing };
  }

  install(onProgress = () => {}) {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      onProgress({ phase: 'checking' });
      const sha = shaFromList(await this.fetchText(RELEASE + 'SHA2-256SUMS'), ASSET());
      if (!sha) throw new Error('Could not read the checksum list of the yt-dlp release');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ytdlp-'));
      try {
        const file = path.join(tmp, exeName('yt-dlp'));
        await this.download(RELEASE + ASSET(), file, (p) => onProgress({ phase: 'downloading', ...p }));
        onProgress({ phase: 'verifying' });
        const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (got !== sha) throw new Error('The download did not match its published checksum; nothing was installed');
        keepPrevious(this.dir, await this.ownVersion()); // TD-012: the replaced copy stays for "Go back"
        fs.mkdirSync(this.dir, { recursive: true });
        fs.copyFileSync(file, path.join(this.dir, exeName('yt-dlp')));
        fs.chmodSync(path.join(this.dir, exeName('yt-dlp')), 0o755);
        onProgress({ phase: 'done' });
        return this.status();
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    })().finally(() => { this.installing = null; });
    return this.installing;
  }

  uninstall() { fs.rmSync(this.dir, { recursive: true, force: true }); }

  /** What yt-dlp finds on a page. cookies: Electron cookie objects for the page (stay on this PC). */
  async find(pageUrl, opts) { return choicesFrom(await this.info(pageUrl, opts)); }

  /** The addresses of all files on a page, for relinker() in download/manager.js. */
  async links(pageUrl, opts) { return ((await this.info(pageUrl, opts)).formats || []).map((f) => f.url).filter(Boolean); }

  async info(pageUrl, { cookies = [], referer = '' } = {}) {
    if (!/^https?:\/\//i.test(pageUrl)) throw new Error('Not a web page');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-ytdlp-'));
    const cookieFile = path.join(tmp, 'cookies.txt');
    try {
      const args = ['-J', '--no-playlist', '--no-warnings', '--skip-download', '--no-progress'];
      if (cookies.length) { fs.writeFileSync(cookieFile, netscapeCookies(cookies)); args.push('--cookies', cookieFile); }
      if (/^https?:/i.test(referer)) args.push('--referer', referer);
      args.push('--', pageUrl);
      const out = await this.run(args);
      return JSON.parse(out);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true }); // the cookies never stay on disk
    }
  }

  run(args) {
    if (this.runner) return this.runner(args);
    const exe = this.exe();
    if (!exe) { const e = new Error('yt-dlp is not installed (Settings → Add-ons)'); e.code = 'NEEDS_YTDLP'; return Promise.reject(e); }
    return new Promise((resolve, reject) => {
      // A country profile on (SEC-111): yt-dlp asks the site through the profile's proxy (in the environment, so the
      // password isn't on the command line).
      const viaProfile = require('./proxy').profileProxyEnv(this.settings);
      execFile(exe, args, { windowsHide: true, timeout: 120000, maxBuffer: 64 * 1024 * 1024, ...(viaProfile ? { env: { ...process.env, ...viaProfile } } : {}) }, (err, out, errOut) => {
        if (err) {
          const line = String(errOut || err.message).trim().split(/\r?\n/).filter((l) => /ERROR/.test(l)).pop() || String(errOut || err.message).trim().split(/\r?\n/).pop();
          return reject(new Error(String(line || 'yt-dlp failed').replace(/^ERROR:\s*/, '')));
        }
        resolve(out);
      });
    });
  }
}

module.exports = { YtDlp, choicesFrom, sameYouTubeFile, shaFromList, netscapeCookies, ASSET };
