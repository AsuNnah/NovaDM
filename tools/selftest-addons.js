'use strict';
// In-app self-test with the REAL add-ons (TD-017): yt-dlp, FFmpeg and aria2 installed through NovaDM's own installers
// (downloaded and checksum-checked; needs the internet), then each used the way NovaDM uses it:
//   FFmpeg: its version is read, it makes a short video and a sound file, and merges them with progress reported;
//   yt-dlp: reads a local video address (-J) and NovaDM turns that into download choices;
//   aria2: a .torrent whose only source is a local web seed is downloaded through NovaDM's downloads list;
//   Go back (TD-012): installing yt-dlp again keeps the copy it replaced, and Go back puts it in place.
// Windows only (the add-ons are .exe files); elsewhere it says so and writes ok: null.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { encode } = require('../src/main/torrent/bencode');

const OUT = path.join(os.tmpdir(), 'novadm-selftest-addons.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(250); } return null; };

module.exports = async ({ app, downloads, settings, ipc, ffmpeg, ytdlp }) => {
  const result = {};
  if (process.platform !== 'win32') {
    fs.writeFileSync(OUT, JSON.stringify({ skipped: 'Windows only: the add-ons are .exe files', ok: null }, null, 2));
    return app.exit(0);
  }
  // Written after every step: if the job's time limit stops the test, the steps done so far are still reported.
  const step = async (name, fn) => {
    const t0 = Date.now();
    try { result[name] = await fn(); } catch (e) { result[name] = { error: e.message }; }
    result[name + 'Ms'] = Date.now() - t0;
    fs.writeFileSync(OUT, JSON.stringify({ ...result, ok: false, unfinished: true }, null, 2));
  };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'novadm-addons-'));
  const dlDir = path.join(work, 'downloads');
  fs.mkdirSync(dlDir);
  settings.set({ downloadDir: dlDir, categoryFolders: false, skipEditor: false, notifyOnComplete: false, torrentAskFiles: false, torrentTrackerList: false, torrentSeedRatio: 0, torrentSeedMinutes: 0 });

  const seed = crypto.randomBytes(3 * 1024 * 1024 + 123); // the torrent's one file, served as its web seed
  const server = http.createServer((req, res) => {
    const file = req.url.startsWith('/seed/') ? seed : req.url === '/clip.mp4' && fs.existsSync(path.join(work, 'clip.mp4')) ? fs.readFileSync(path.join(work, 'clip.mp4')) : null;
    if (!file) { res.writeHead(404); return res.end(); }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const s = m ? Number(m[1]) : 0; const e = m && m[2] ? Number(m[2]) : file.length - 1;
    res.writeHead(m ? 206 : 200, { 'Content-Type': req.url.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1, ...(m ? { 'Content-Range': `bytes ${s}-${e}/${file.length}` } : {}) });
    res.end(file.subarray(s, e + 1));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Install all three through Settings → Add-ons (the real download, checksum check and unpacking).
    const install = async (handler) => { const r = await ipc[handler](); return { ok: !!(r && r.ok && r.status.installed), version: r && r.status ? r.status.version : '', error: r && r.error }; };
    await step('ffmpegInstall', () => install('ffmpeg.install'));
    await step('ytdlpInstall', () => install('ytdlp.install'));
    await step('aria2Install', () => install('torrents.install'));

    // 2. FFmpeg: make a 3 s picture and a sound file, then join them with NovaDM's own merge (no re-encoding), with progress.
    await step('ffmpeg', async () => {
      const v = path.join(work, 'v.mp4'); const a = path.join(work, 'a.m4a'); const out = path.join(work, 'clip.mp4');
      await ffmpeg.run(['-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', '-pix_fmt', 'yuv420p', v]);
      await ffmpeg.run(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac', a]);
      const seen = [];
      await ffmpeg.merge(v, a, out, { onProgress: (s) => seen.push(s) });
      const st = await ffmpeg.status();
      return { version: st.version, versionRead: /^n?\d+\.\d+|^\d{4}-/.test(st.version), merged: fs.existsSync(out) && fs.statSync(out).size > 10000, progressSeen: seen.length > 0 };
    });

    // 3. yt-dlp reads the merged video by its address; NovaDM turns its -J output into choices.
    await step('ytdlp', async () => {
      const r = await ipc['ytdlp.status']();
      const found = await ytdlp.find(`${base}/clip.mp4`);
      const list = Array.isArray(found) ? found : found && (found.choices || found.formats || found.items) || [];
      return { version: r.version, choices: list.length, sample: JSON.stringify(found).slice(0, 300) };
    });

    // 4. aria2: a one-file .torrent with no peers, only a web seed on the local server, through the downloads list.
    await step('aria2', async () => {
      const piece = 256 * 1024;
      const pieces = [];
      for (let i = 0; i < seed.length; i += piece) pieces.push(crypto.createHash('sha1').update(seed.subarray(i, i + piece)).digest());
      const torrent = encode({ info: { name: 'seed.bin', length: seed.length, 'piece length': piece, pieces: Buffer.concat(pieces) }, 'url-list': `${base}/seed/` });
      const rec = downloads.add({ kind: 'torrent', torrentData: torrent.toString('base64'), name: 'seed.bin', size: seed.length, selectFiles: '1' });
      const end = await until(() => { const d = downloads.get(rec.id); return d && ['done', 'error'].includes(d.state) && d; }, 120000);
      const file = path.join(dlDir, 'seed.bin');
      const same = fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === crypto.createHash('sha256').update(seed).digest('hex');
      const st = await ipc['torrents.status']();
      return { state: end ? end.state : 'timeout', error: end && end.error || '', sameBytes: same, version: st.version, running: st.running };
    });

    // 5. Go back (TD-012) on a real copy: install yt-dlp again (an "update"), then go back to the kept copy.
    await step('goBack', async () => {
      const own = path.join(app.getPath('userData'), 'tools', 'yt-dlp');
      fs.writeFileSync(path.join(own, 'marker.txt'), 'the copy before the update'); // the update replaces the folder
      const up = await ipc['ytdlp.install']();
      const markerGoneAfterUpdate = !fs.existsSync(path.join(own, 'marker.txt'));
      const kept = up && up.status ? up.status.previous : undefined;
      const back = await ipc['ytdlp.restore']();
      return { keptVersion: kept, markerGoneAfterUpdate, oldCopyBack: fs.existsSync(path.join(own, 'marker.txt')), installed: back.installed, versionAfter: back.version, previousAfter: back.previous };
    });
  } finally {
    server.close();
  }
  const r = result;
  result.ok = !!(r.ffmpegInstall.ok && r.ytdlpInstall.ok && r.aria2Install.ok
    && r.ffmpeg.versionRead && r.ffmpeg.merged && r.ffmpeg.progressSeen
    && r.ytdlp.choices > 0
    && r.aria2.state === 'done' && r.aria2.sameBytes
    && r.goBack.keptVersion && r.goBack.markerGoneAfterUpdate && r.goBack.oldCopyBack && r.goBack.installed && r.goBack.versionAfter === r.goBack.keptVersion && r.goBack.previousAfter === null);
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  app.exit(0);
};
