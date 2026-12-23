'use strict';
// Owns all downloads: creates the right engine, runs the queue (maxActive), persists state so
// unfinished downloads survive a restart, and emits updates for the UI.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { app } = require('electron');
const { HttpDownload } = require('./http');
const { HlsDownload } = require('./hls-dl');
const { MergeDownload } = require('./merge-dl');
const { TorrentDownload, insideDir } = require('./torrent-dl');
const { RateLimiter } = require('./limiter');
const { JsonStore } = require('../store');
const util = require('../util');
const net = require('../net');
const { sameYouTubeFile } = require('../ytdlp');
const post = require('./postprocess');
const diagnostics = require('../diagnostics');
const { normalizeQueues } = require('../scheduler');
const { categoryFor, siteSettingsFor } = require('../rules');

class DownloadManager extends EventEmitter {
  /**
   * opts: { transport, privateSession, scanFile } - transport: direct/browser HTTP for the engines
   * (see transport.js); privateSession: the private tabs' session (their downloads use its
   * cookies); scanFile (tests): replaces the Defender scan.
   */
  constructor(settings, session, opts = {}) {
    super();
    this.settings = settings;
    this.session = session;
    this.privateSession = opts.privateSession || session;
    this.transport = opts.transport || null;
    this.taskLimiters = new Map(); // id -> RateLimiter (per-download speed limit)
    this.natives = new Map(); // id -> Electron DownloadItem (downloads the browser itself handles)
    this.scanFile = opts.scanFile || post.scanFile;
    this.scheduler = null; // set by main: decides whether a queue waits for its time window
    this.ffmpeg = null; // set by main (ffmpeg.js): joins WebM/plain MP4 tracks, conversions
    this.ytdlp = null; // set by main (ytdlp.js): fresh links for YouTube files (see relinker)
    this.aria2 = null; // set by main (torrent/aria2.js): torrents and magnet links
    this.askTorrentFiles = null; // set by main: (rec, files) => Promise<'1,3' | null>
    this.seeders = new Map(); // id -> TorrentDownload still seeding after it finished
    this.optimizing = new Set(); // ids of finished videos being made into a normal MP4 (optimizeVideo)
    this._finishedSinceIdle = false;
    this.wrapping = new Set(); // ids of finished downloads still being checked, scanned or unpacked
    this.limiter = new RateLimiter((settings.get('speedLimitKBps') || 0) * 1024);
    this.store = new JsonStore(path.join(app.getPath('userData'), 'downloads.json'), { items: [] });
    this.records = new Map(); // id -> record (serialisable)
    this.engines = new Map(); // id -> engine instance
    this.queue = []; // ids waiting to run
    this.load();
    settings.on('change', (c) => {
      if ('speedLimitKBps' in c) this.limiter.setRate((c.speedLimitKBps || 0) * 1024);
      if ('maxActive' in c) this.pump();
    });
  }

  load() {
    for (const rec of this.store.data.items || []) {
      // A video rewrite (optimizeVideo) cut short by closing NovaDM: the video itself is complete.
      if (rec.state === 'done' && rec.savePath) { try { fs.rmSync(rec.savePath + '.faststart.part', { force: true }); } catch {} }
      // A conversion that was running when NovaDM closed didn't finish.
      if (rec.kind === 'convert' && rec.state !== 'done') { rec.state = 'error'; rec.error = 'Interrupted when NovaDM closed'; }
      // Downloads that were running or waiting when the app closed come back paused (and are
      // remembered, so "resume unfinished downloads on start" can pick them up).
      if (['downloading', 'connecting', 'queued'].includes(rec.state)) { rec.state = 'paused'; rec.wasRunning = true; }
      // The browser's own downloads (blob:/data: links) can't continue after a restart.
      if (rec.native && rec.state !== 'done') { rec.state = 'error'; rec.error = 'Interrupted when NovaDM closed'; rec.wasRunning = false; }
      rec.speed = 0;
      this.records.set(rec.id, rec);
    }
  }

  persist() {
    // A scan or checksum check cut short by closing is saved as unfinished ("did not finish"), not as never done.
    // Downloads from private tabs leave no trace in the saved list (the file itself stays).
    this.store.data.items = [...this.records.values()].filter((r) => !r.incognito).map((r) => ({
      id: r.id, kind: r.kind, name: r.name, savePath: r.savePath, sources: r.sources,
      playlistUrl: r.playlistUrl, mirrors: r.mirrors, copies: r.copies || [], headers: headersToSave(r), pageUrl: r.pageUrl,
      category: r.category, state: r.state, size: r.size, received: r.received,
      convertTs: r.convertTs, addedAt: r.addedAt, completedAt: r.completedAt, error: r.error,
      allowRename: r.allowRename, resumable: r.resumable, segments: r.segments, doneSegments: r.doneSegments,
      activeMs: r.activeMs || 0, meta: r.meta || null, percent: r.percent || 0,
      wasRunning: !!r.wasRunning, errorCode: r.errorCode || null,
      speedLimitKBps: r.speedLimitKBps || 0, expectedHash: r.expectedHash || '', verify: r.verify === 'checking' ? 'error' : r.verify || '',
      native: !!r.native, queue: r.queue || 'main', scan: r.scan === 'scanning' ? 'error' : r.scan || '', scanDetail: r.scanDetail || '',
      separateAudio: !!r.separateAudio, reresolve: !!r.reresolve, live: !!r.live, recordedSeconds: r.recordedSeconds || 0,
      from: r.from || '',
      magnet: r.magnet || '', torrentData: r.torrentData || '', gid: r.gid || '', selectFiles: r.selectFiles || '', infoHash: r.infoHash || '',
      btFiles: r.btFiles || null, btPaths: r.btPaths || [], uploaded: r.uploaded || 0, mergeSource: mergeSourceToSave(r),
      extract: r.extract === 'extracting' ? '' : r.extract || '', extractedTo: r.extractedTo || '',
    }));
    this.store.save();
  }

  // Time spent actually downloading (for "Active time" and "Average speed").
  addActiveTime(rec) {
    if (rec.runStartedAt) {
      rec.activeMs = (rec.activeMs || 0) + (Date.now() - rec.runStartedAt);
      rec.runStartedAt = 0;
    }
  }

  activeMs(rec) {
    return (rec.activeMs || 0) + (rec.runStartedAt ? Date.now() - rec.runStartedAt : 0);
  }

  categoryDir(category) {
    const base = this.settings.get('downloadDir');
    if (this.settings.get('categoryFolders') && category && category !== 'other') {
      return path.join(base, util.CATEGORY_LABELS[category] || 'Other');
    }
    return base;
  }

  reservedPaths() {
    const set = new Set();
    for (const r of this.records.values()) if (r.state !== 'done') set.add(r.savePath.toLowerCase());
    return set;
  }

  /**
   * Add a download.
   * @param {object} spec { kind: 'http'|'hls', name, url|sources|playlistUrl, mirrors, headers,
   *   pageUrl, category, size, convertTs, start (bool) }
   */
  add(spec) {
    if (spec.kind === 'torrent') {
      // One record per torrent: a second one would share its folder, and cancelling it would delete the first's files.
      const same = this.findDuplicate(spec);
      if (same && spec.start !== false && !this.engines.has(same.id)) {
        if (same.state === 'done') same.state = 'paused'; // added again: aria2 checks the files and fetches what is missing
        this.resume(same.id);
      }
      if (same) return same;
    }
    const id = util.uid();
    const { category, folder } = this.placeFor(spec);
    let dir = spec.dir || folder;
    if (spec.subdir) dir = path.join(dir, util.sanitizeFilename(spec.subdir, 'Page'));
    const name = util.sanitizeFilename(spec.name || util.filenameFromUrl(spec.url || spec.playlistUrl) || 'download');
    // Torrents are saved by aria2 under their own name in the folder (it continues what exists).
    const savePath = spec.kind === 'torrent' ? path.join(dir, name) : util.uniquePath(path.join(dir, name), this.reservedPaths());
    const rec = {
      id, kind: spec.kind, name: path.basename(savePath), savePath,
      sources: spec.sources || (spec.url ? [spec.url] : []), playlistUrl: spec.playlistUrl || '',
      mirrors: spec.mirrors || [], copies: spec.copies || [], headers: spec.headers || {}, pageUrl: spec.pageUrl || '',
      category, state: spec.start === false ? 'paused' : 'queued', size: spec.size ?? -1, received: 0, speed: 0,
      convertTs: spec.convertTs !== false, addedAt: Date.now(), completedAt: 0, error: null,
      // Name guessed from the URL: let the engine use the server's filename / add an extension.
      allowRename: spec.allowRename ?? !spec.name,
      meta: spec.meta || null, // { duration, width, height } for videos, shown in Properties
      activeMs: 0, resumable: null,
      speedLimitKBps: Math.max(0, Number(spec.speedLimitKBps) || Number((this.siteFor(spec.url || spec.playlistUrl) || {}).speedLimitKBps) || 0),
      expectedHash: util.hashKind(spec.expectedHash) ? spec.expectedHash.trim().toLowerCase() : '',
      verify: '', incognito: !!spec.incognito, queue: this.queueIds().includes(spec.queue) ? spec.queue : 'main',
      separateAudio: !!spec.separateAudio,
      magnet: spec.magnet || '', torrentData: spec.torrentData || '', selectFiles: spec.selectFiles || '', infoHash: spec.infoHash || '',
      btFiles: spec.files || null, gid: '', mergeSource: spec.mergeSource || null,
    };
    // A queue with a schedule keeps new downloads until its time window opens.
    if (spec.start !== false && this.scheduler && this.scheduler.waitsForSchedule(rec.queue)) rec.state = 'scheduled';
    this.records.set(id, rec);
    this.persist();
    this.emitList();
    if (rec.state === 'queued') this.enqueue(id);
    return rec;
  }

  /** Category and folder of a new download: the user's category rules first, then the file type. */
  placeFor(spec) {
    const url = spec.url || spec.playlistUrl || spec.magnet || '';
    const name = spec.name || util.filenameFromUrl(spec.url || spec.playlistUrl || '');
    const rule = categoryFor(this.settings.get('categoryRules'), { url, name });
    const category = rule.category || spec.category || util.categoryOf(name, spec.mime);
    return { category, folder: rule.folder || this.categoryDir(category) };
  }

  /** The user's settings for the site of this address, or null. */
  siteFor(url) { return siteSettingsFor(this.settings.get('siteSettings'), url || ''); }

  enqueue(id) {
    const rec = this.records.get(id);
    if (!rec || rec.state === 'done' || rec.kind === 'convert') return;
    if (this.engines.has(id)) return; // already running: a second engine would orphan the first
    if (rec.native) {
      const item = this.natives.get(id);
      if (item && item.canResume()) { item.resume(); rec.state = 'downloading'; this.emitRecord(rec); return; }
      if (!item) return; // gone with the last session: use "Download again"
    }
    rec.state = 'queued';
    rec.error = null; rec.errorCode = null;
    rec.wasRunning = false;
    if (!this.queue.includes(id)) this.queue.push(id);
    this.emitRecord(rec);
    this.pump();
  }

  activeCount() {
    let n = 0;
    for (const r of this.records.values()) if (r.state === 'downloading' || r.state === 'connecting') n++;
    return n;
  }

  // ---- queues -----------------------------------------------------------------------------------

  queues() { return normalizeQueues(this.settings.get('queues')); }

  queueIds() { return this.queues().map((q) => q.id); }

  queueLimit(qid) {
    const q = this.queues().find((x) => x.id === qid);
    return (q && q.maxActive) || this.settings.get('maxActive') || 3;
  }

  queueActive(qid) {
    let n = 0;
    for (const r of this.records.values()) if ((r.queue || 'main') === qid && (r.state === 'downloading' || r.state === 'connecting')) n++;
    return n;
  }

  /** Scheduler: a queue's window opened. Its unfinished downloads start (errors with a dead link don't). */
  startQueue(qid) {
    for (const r of [...this.records.values()].sort((a, b) => a.addedAt - b.addedAt)) {
      if ((r.queue || 'main') !== qid || r.native) continue;
      if (['scheduled', 'paused'].includes(r.state) || (r.state === 'error' && r.errorCode !== 'LINK_EXPIRED')) this.enqueue(r.id);
    }
  }

  /** Scheduler: a queue's window closed. Its downloads pause and wait for the next window. */
  stopQueue(qid) {
    for (const r of this.records.values()) {
      if ((r.queue || 'main') !== qid) continue;
      if (['downloading', 'connecting', 'queued'].includes(r.state)) this.pause(r.id, 'scheduled');
    }
  }

  setQueue(id, qid) {
    const rec = this.records.get(id);
    if (!rec || !this.queueIds().includes(qid)) return;
    rec.queue = qid;
    if (rec.state === 'scheduled' && !(this.scheduler && this.scheduler.waitsForSchedule(qid))) rec.state = 'paused';
    else if (['paused', 'queued'].includes(rec.state) && this.scheduler && this.scheduler.waitsForSchedule(qid)) this.pause(id, 'scheduled');
    this.persist(); this.emitRecord(rec);
    this.pump();
  }

  // Start queued downloads while there is room, overall and in each download's queue.
  pump() {
    const max = this.settings.get('maxActive') || 3;
    let i = 0;
    while (this.activeCount() < max && i < this.queue.length) {
      const id = this.queue[i];
      const rec = this.records.get(id);
      if (!rec || rec.state === 'done') { this.queue.splice(i, 1); continue; }
      const qid = rec.queue || 'main';
      if (this.queueActive(qid) >= this.queueLimit(qid)) { i++; continue; }
      this.queue.splice(i, 1);
      this.run(rec);
    }
    this.checkAllDone();
  }

  /** Is anything running, waiting, or still being checked, scanned or unpacked? */
  busy() { return this.activeCount() > 0 || this.queue.length > 0 || this.wrapping.size > 0; }

  // "When all downloads finish": nothing left to do, after at least one finished.
  checkAllDone() {
    if (!this._finishedSinceIdle || this.busy()) return;
    for (const r of this.records.values()) if (r.state === 'connecting' || r._pausing) return;
    clearTimeout(this._allDoneTimer);
    this._allDoneTimer = setTimeout(() => {
      if (this.busy()) return;
      this._finishedSinceIdle = false;
      this.emit('all-done');
    }, 1500);
  }

  taskLimiter(rec) {
    let l = this.taskLimiters.get(rec.id);
    if (!l) { l = new RateLimiter(0); this.taskLimiters.set(rec.id, l); }
    l.setRate((rec.speedLimitKBps || 0) * 1024);
    return l;
  }

  /** Per-download speed limit in KB/s (0 = only the global limit). Applies immediately. */
  setSpeedLimit(id, kbps) {
    const rec = this.records.get(id);
    if (!rec) return;
    rec.speedLimitKBps = Math.max(0, Number(kbps) || 0);
    const l = this.taskLimiters.get(id);
    if (l) l.setRate(rec.speedLimitKBps * 1024);
    this.persist(); this.emitRecord(rec);
  }

  makeEngine(rec) {
    if (rec.kind === 'torrent') {
      if (!this.aria2 || !this.aria2.available()) { const e = new Error('Torrents need aria2. Install it in Settings → Add-ons, then retry.'); e.code = 'NEEDS_ARIA2'; throw e; }
      return new TorrentDownload({
        id: rec.id, aria2: this.aria2, magnet: rec.magnet, torrent: rec.torrentData, dir: path.dirname(rec.savePath),
        gid: rec.gid, selectFiles: rec.selectFiles, askFiles: this.askTorrentFiles ? (files) => this.askTorrentFiles(rec, files) : null,
      });
    }
    // Per-site settings: connections and user agent for this site.
    const site = this.siteFor(rec.kind === 'hls' || rec.kind === 'dash' ? rec.playlistUrl : rec.sources[0]) || {};
    const connections = Number(site.connections) > 0 ? Math.min(32, Number(site.connections)) : this.settings.get('connections') || 8;
    const headers = site.userAgent ? { ...rec.headers, 'user-agent': site.userAgent } : rec.headers;
    const common = {
      id: rec.id, savePath: rec.savePath, headers, session: rec.incognito ? this.privateSession : this.session,
      limiter: this.limiter, taskLimiter: this.taskLimiter(rec), transport: this.transport, retries: this.settings.get('retries'),
      retryDelayMs: (this.settings.get('retryDelaySec') || 3) * 1000,
      timeoutMs: (this.settings.get('timeoutSec') || 30) * 1000,
      reserved: () => { const s = this.reservedPaths(); s.delete(rec.savePath.toLowerCase()); return s; },
    };
    if (rec.kind === 'merge') {
      // Separate picture and sound files given directly (yt-dlp).
      return new MergeDownload({ ...common, concurrency: Math.min(16, connections), ffmpeg: this.ffmpeg, source: rec.mergeSource, relink: this.relinker(rec) });
    }
    if (rec.kind === 'dash' || (rec.kind === 'hls' && rec.separateAudio)) {
      // Separate picture and sound (DASH, or HLS with an audio rendition): one merged MP4.
      const m = rec.meta || {};
      const reresolve = !!rec.reresolve;
      rec.reresolve = false;
      return new MergeDownload({
        ...common, concurrency: Math.min(16, connections), reresolve, ffmpeg: this.ffmpeg,
        source: { type: rec.kind === 'dash' ? 'dash' : 'hls', url: rec.playlistUrl, height: m.height || 0, videoId: m.videoId || '' },
      });
    }
    if (rec.kind === 'hls') {
      return new HlsDownload({
        ...common, playlistUrl: rec.playlistUrl, mirrors: rec.mirrors, copies: rec.copies, pageUrl: rec.pageUrl, height: (rec.meta && rec.meta.height) || 0,
        concurrency: Math.min(16, connections),
        convertTs: rec.convertTs, sizeEstimate: rec.size,
      });
    }
    return new HttpDownload({
      ...common, sources: rec.sources.concat(rec.mirrors), size: rec.size,
      connections,
      minSplitBytes: (this.settings.get('minSplitKB') || 512) * 1024, relink: this.relinker(rec),
      allowRename: !!rec.allowRename && rec.received === 0,
    });
  }

  /**
   * About a third of the links YouTube gives serve only the start of the file and answer 403 for the rest, for good; links also
   * expire. relink(url): another link to the same file, checked at its last byte, or '' when there is none.
   */
  relinker(rec) {
    if (!this.ytdlp || !rec.pageUrl) return null;
    const session = rec.incognito ? this.privateSession : this.session;
    const dead = new Set();
    let links = []; let lookups = 0; let queue = Promise.resolve('');
    const works = async (url) => {
      const last = Number(new URL(url).searchParams.get('clen')) - 1;
      const c = await net.open(url, { session, headers: {}, range: `bytes=${last}-${last}`, timeoutMs: 15000 });
      c.abort();
      return c.status === 206;
    };
    const find = async (url) => {
      dead.add(url);
      for (;;) {
        const hit = links.find((u) => !dead.has(u) && sameYouTubeFile(u, url));
        if (hit && await works(hit)) {
          rec.sources = (rec.sources || []).map((u) => (u === url ? hit : u));
          if (rec.mergeSource) rec.mergeSource.tracks = rec.mergeSource.tracks.map((t) => (t.url === url ? { ...t, url: hit } : t));
          this.persist();
          return hit;
        }
        if (hit) { dead.add(hit); continue; }
        if (lookups++ >= 6) return '';
        links = await this.ytdlp.links(rec.pageUrl, { cookies: await session.cookies.get({ url: rec.pageUrl }), referer: rec.pageUrl });
      }
    };
    // One at a time: all connections are refused together, and the first one's answer serves the others.
    return (url) => { if (!sameYouTubeFile(url, url)) return Promise.resolve(''); queue = queue.then(() => find(url)).catch(() => ''); return queue; };
  }

  async run(rec) {
    rec.state = 'connecting';
    rec.error = null;
    // A pause that is still finishing (last write, saving progress) must complete first.
    if (rec._pausing) await rec._pausing;
    if (rec.state !== 'connecting') return; // paused or removed meanwhile
    let engine;
    try {
      engine = this.makeEngine(rec);
    } catch (err) {
      rec.state = 'error'; rec.error = err.message; rec.errorCode = err.code || null;
      this.persist(); this.emitRecord(rec);
      this.emit('failed', rec);
      this.pump();
      return;
    }
    this.engines.set(rec.id, engine);
    if (rec.kind === 'torrent') this.wireTorrent(rec, engine);
    const current = () => this.engines.get(rec.id) === engine;
    rec.runStartedAt = Date.now();
    engine.on('renamed', (p) => {
      if (!current()) return; // a paused engine's late answer must not move the record (AU-03)
      rec.savePath = p; rec.name = path.basename(p); rec.allowRename = false;
      if (rec.category === 'other') rec.category = util.categoryOf(rec.name); // the address alone didn't tell (get?id=5)
      this.persist(); this.emitRecord(rec);
    });
    engine.on('progress', (p) => {
      if (!current()) return; // late event from an engine that was paused/cancelled
      rec.state = p.state; rec.size = p.size; rec.received = p.received;
      rec.speed = p.speed; rec.percent = p.percent; rec.error = p.error;
      if (p.resumable !== undefined) rec.resumable = p.resumable;
      if (p.segments) { rec.segments = p.segments; rec.doneSegments = p.doneSegments; }
      rec.connections = p.connections || 0; rec.directConnections = p.directConnections || 0;
      rec.joining = !!p.joining;
      rec.waitNote = p.waitNote || ''; // a segment is being retried after the quick retries (HLS)
      if (p.live) { rec.live = true; rec.recording = !!p.recording; rec.recordedSeconds = p.recordedSeconds || 0; rec.liveGaps = p.liveGaps || 0; }
      rec.errorCode = p.errorCode || null;
      this.emitRecord(rec);
    });
    engine.on('done', () => {
      this.addActiveTime(rec);
      // Its 'renamed' was ignored when a pause or cancel came just before: the file is where the engine put it.
      if (engine.savePath && rec.kind !== 'torrent') { rec.savePath = engine.savePath; rec.name = path.basename(rec.savePath); }
      rec.state = 'done'; rec.completedAt = Date.now(); rec.speed = 0; rec.percent = 100;
      if (this.records.get(rec.id) !== rec) return; // cancelled in its last moment: cancel() deletes the file
      // The last progress event comes after 'done' and is dropped as late, so take the final count here.
      const fin = engine.progress ? engine.progress() : null;
      if (fin && fin.segments) { rec.segments = fin.segments; rec.doneSegments = fin.doneSegments; }
      try { const st = fs.statSync(rec.savePath); if (st.isFile()) { rec.size = st.size; rec.received = rec.size; } } catch {}
      if (rec.kind === 'torrent') { rec.received = rec.size; this.seeders.set(rec.id, engine); }
      this.engines.delete(rec.id);
      this.taskLimiters.delete(rec.id);
      this.wrapUp(rec);
    });
    engine.on('error', (err) => {
      if (!current()) return;
      if (err && err.code === 'CANCELLED') {
        // The user closed the torrent's file choice: forget it.
        this.engines.delete(rec.id);
        this.records.delete(rec.id);
        this.persist(); this.emitList();
        this.pump();
        return;
      }
      if (err && err.code === 'NEEDS_MERGE' && !rec.separateAudio) {
        // An HLS master whose sound is a separate playlist: switch to the merging engine.
        this.engines.delete(rec.id);
        rec.separateAudio = true;
        this.persist();
        this.run(rec);
        return;
      }
      this.addActiveTime(rec);
      rec.state = 'error'; rec.error = String(err.message || err); rec.errorCode = err.code || null; rec.speed = 0;
      rec.connections = 0;
      this.engines.delete(rec.id);
      this.persist(); this.emitRecord(rec);
      this.emit('failed', rec);
      this._finishedSinceIdle = true;
      this.pump();
    });
    engine.start();
  }

  /** A finished file: checksum, mark, scan and unpacking; after that the download counts as finished. */
  wrapUp(rec) {
    this.wrapping.add(rec.id);
    this.persist(); this.emitRecord(rec);
    this.finishVerify(rec).then(() => this.postProcess(rec)).catch(() => {}).finally(() => {
      this.wrapping.delete(rec.id);
      this._finishedSinceIdle = true;
      this.emit('completed', rec);
      this.pump();
    });
  }

  /** Pause, keeping progress. toState 'scheduled' = paused by the scheduler until the next window. */
  pause(id, toState = 'paused') {
    const rec = this.records.get(id);
    if (!rec || rec.state === 'done' || rec.kind === 'convert') return;
    if (rec.native) {
      const item = this.natives.get(id);
      if (item && item.canResume !== undefined) { try { item.pause(); } catch {} }
      rec.state = 'paused'; rec.speed = 0;
      return this.emitRecord(rec);
    }
    this.queue = this.queue.filter((q) => q !== id);
    const engine = this.engines.get(id);
    this.engines.delete(id);
    this.addActiveTime(rec);
    rec.state = toState; rec.speed = 0;
    if (engine) {
      rec._pausing = Promise.resolve(engine.pause())
        .then(() => {
          // Final numbers after the last write (the last progress event may be older).
          const p = engine.progress();
          rec.received = p.received;
          rec.percent = p.percent;
          if (p.size > 0) rec.size = p.size;
          if (p.segments) { rec.segments = p.segments; rec.doneSegments = p.doneSegments; }
        })
        .catch(() => {})
        .finally(() => { rec._pausing = null; this.persist(); this.emitRecord(rec); });
    }
    this.persist(); this.emitRecord(rec);
    this.pump();
  }

  resume(id) { this.enqueue(id); }

  /**
   * Make a new file from a finished download with FFmpeg: action 'audio' (sound as it is, .m4a),
   * 'mp3' (sound as MP3) or 'repair' (rewrite the video). Shows as its own entry with progress.
   */
  convert(id, action) {
    const src = this.records.get(id);
    if (!src || src.state !== 'done') throw new Error('Only finished downloads can be converted');
    if (!this.ffmpeg || !this.ffmpeg.available()) { const e = new Error('FFmpeg is not installed (Settings → Add-ons)'); e.code = 'NEEDS_FFMPEG'; throw e; }
    const base = src.savePath.replace(/\.[^.\\/]+$/, '');
    const target = { audio: base + ' (sound).m4a', mp3: base + '.mp3', repair: base + ' (repaired)' + path.extname(src.savePath) }[action];
    if (!target) throw new Error('Unknown conversion');
    const savePath = util.uniquePath(target, this.reservedPaths());
    const rec = {
      id: util.uid(), kind: 'convert', name: path.basename(savePath), savePath, sources: [], playlistUrl: '', mirrors: [], headers: {},
      pageUrl: src.pageUrl, category: action === 'repair' ? src.category : 'music', state: 'downloading', size: -1, received: 0, speed: 0,
      convertTs: false, addedAt: Date.now(), completedAt: 0, error: null, allowRename: false, meta: null, activeMs: 0, resumable: false,
      queue: 'main', percent: 0, runStartedAt: Date.now(), from: src.name,
    };
    this.records.set(rec.id, rec);
    this.persist(); this.emitList();
    const duration = (src.meta && src.meta.duration) || 0;
    const onProgress = (sec) => { if (duration) { rec.percent = Math.min(99, (sec / duration) * 100); this.emitRecord(rec); } };
    const job = action === 'repair' ? this.ffmpeg.repair(src.savePath, savePath, { onProgress })
      : this.ffmpeg.extractAudio(src.savePath, savePath, { mp3: action === 'mp3', onProgress });
    job.then(() => {
      this.addActiveTime(rec);
      rec.state = 'done'; rec.percent = 100; rec.completedAt = Date.now();
      try { rec.size = fs.statSync(savePath).size; rec.received = rec.size; } catch {}
      this.persist(); this.emitRecord(rec);
      this.emit('completed', rec);
      this.pump(); // it took a place among the running ones
    }, (err) => {
      this.addActiveTime(rec);
      rec.state = 'error'; rec.error = String(err.message || err);
      try { fs.rmSync(savePath, { force: true }); } catch {}
      this.persist(); this.emitRecord(rec);
      this.emit('failed', rec);
      this.pump();
    });
    return rec;
  }

  // Torrent-only events: the aria2 id, the chosen files, seeding after completion.
  wireTorrent(rec, engine) {
    engine.on('gid', (gid) => { rec.gid = gid; this.persist(); });
    engine.on('selected', (sel) => { rec.selectFiles = sel; this.persist(); });
    engine.on('files', (files) => { rec.btFiles = files.map((f) => ({ path: f.path, length: f.length })); });
    engine.on('paths', (paths) => { rec.btPaths = paths; this.persist(); });
    engine.on('progress', (p) => { rec.phase = p.phase; rec.seeders = p.seeders; if (p.infoHash) rec.infoHash = p.infoHash; });
    engine.on('seeding', (s) => {
      rec.seeding = s.seeding; rec.uploadSpeed = s.uploadSpeed; rec.uploaded = s.uploaded; rec.ratio = s.ratio;
      if (!s.seeding) this.seeders.delete(rec.id);
      this.emitRecord(rec);
    });
  }

  /** Stop seeding a finished torrent. */
  async stopSeeding(id) {
    const engine = this.seeders.get(id);
    this.seeders.delete(id);
    if (engine) await engine.stopSeeding();
    const rec = this.records.get(id);
    if (rec) { rec.seeding = false; rec.uploadSpeed = 0; this.persist(); this.emitRecord(rec); }
  }

  /** Live stream: stop recording and finish the file (it stays playable). */
  stopRecording(id) {
    const engine = this.engines.get(id);
    if (engine && engine.stopRecording) engine.stopRecording();
  }

  /** Pause every running download and wait (up to timeoutMs) until their progress is saved. */
  async shutdown(timeoutMs = 4000) {
    for (const r of this.records.values()) {
      if (['downloading', 'connecting', 'queued'].includes(r.state)) r.wasRunning = true;
    }
    this.queue = [];
    const running = [...this.records.values()].filter((r) => this.engines.has(r.id));
    for (const r of running) this.pause(r.id);
    const waits = running.map((r) => r._pausing).filter(Boolean);
    await Promise.race([Promise.allSettled(waits), new Promise((res) => setTimeout(res, timeoutMs))]);
    this.persist();
  }

  pauseAll() { for (const r of this.records.values()) if (['downloading', 'connecting', 'queued'].includes(r.state)) this.pause(r.id); }

  resumeAll() { for (const r of this.records.values()) if (['paused', 'error'].includes(r.state)) this.enqueue(r.id); }

  async cancel(id, deleteFile = true) {
    const rec = this.records.get(id);
    if (!rec) return;
    this.queue = this.queue.filter((q) => q !== id);
    const engine = this.engines.get(id);
    this.engines.delete(id);
    this.records.delete(id);
    this.taskLimiters.delete(id);
    const item = this.natives.get(id);
    if (item) { this.natives.delete(id); try { item.cancel(); } catch {} }
    const seeder = this.seeders.get(id);
    if (seeder) { this.seeders.delete(id); try { await seeder.stopSeeding(); } catch {} }
    this.persist(); this.emitList();
    if (engine) { try { await engine.cancel(); } catch {} }
    if (rec._pausing) await rec._pausing;
    if (deleteFile) {
      if (rec.kind === 'torrent') removeTorrentFiles(rec);
      // The name itself only when that file is this download's: another program may have saved one there meanwhile.
      else for (const f of [...(rec.state === 'done' || rec.kind === 'convert' || rec.native ? [rec.savePath] : []), rec.savePath + '.part', rec.savePath + '.part.meta', rec.savePath + '.part.m3u8', rec.savePath + '.part.tracks', rec.savePath + '.video.part', rec.savePath + '.audio.part']) {
        try { fs.rmSync(f, { force: true }); } catch {}
      }
    }
    this.pump();
  }

  remove(id) {
    // Remove from the list only; the file stays on disk.
    const rec = this.records.get(id);
    if (!rec) return;
    if (rec.state !== 'done') return this.cancel(id, true);
    if (this.seeders.has(id)) this.stopSeeding(id).catch(() => {});
    this.records.delete(id);
    this.persist(); this.emitList();
  }

  // Start the same download again as a new entry (new file name if the old file still exists).
  redownload(id, dir) {
    const r = this.records.get(id);
    if (!r || r.kind === 'convert') return null; // made from another file, there is no address
    return this.add({
      kind: r.kind, name: r.name, url: r.sources[0], sources: r.sources, playlistUrl: r.playlistUrl,
      mirrors: r.mirrors, copies: r.copies, headers: r.headers, pageUrl: r.pageUrl, category: r.category,
      convertTs: r.convertTs, meta: r.meta, allowRename: false, size: r.kind === 'hls' || r.kind === 'dash' ? r.size : -1,
      separateAudio: r.separateAudio, magnet: r.magnet, torrentData: r.torrentData, selectFiles: r.selectFiles, infoHash: r.infoHash,
      mergeSource: r.mergeSource, incognito: r.incognito, dir,
      ...(dir && { expectedHash: r.expectedHash, speedLimitKBps: r.speedLimitKBps, queue: r.queue }), // moved to another folder: the same download
    });
  }

  /** How full each 32nd (or fewer: one per connection) of a file is, in percent, for the picture in Properties. */
  parts(r) {
    const e = this.engines.get(r.id);
    const segs = e && e.segments && e.segments[0] && 'got' in e.segments[0] ? e.segments : null;
    const n = Math.max(12, Math.min(32, r.connections || 0));
    if (!segs || !(r.size > 0)) return Array(n).fill(Math.round(r.state === 'done' ? 100 : r.percent || 0));
    const step = r.size / n;
    return Array.from({ length: n }, (_, i) => {
      const a = i * step; const b = a + step;
      const have = segs.reduce((sum, s) => sum + Math.max(0, Math.min(b, s.start + s.got) - Math.max(a, s.start)), 0);
      return Math.min(100, Math.round((have / step) * 1000) / 10);
    });
  }

  clearCompleted() {
    for (const [id, r] of [...this.records]) {
      if (r.state !== 'done') continue;
      if (this.seeders.has(id)) this.stopSeeding(id).catch(() => {});
      this.records.delete(id);
    }
    this.persist(); this.emitList();
  }

  get(id) { return this.records.get(id); }

  // Mark of the Web, then (for programs and archives by default) a Microsoft Defender scan.
  async postProcess(rec) {
    await this.optimizeVideo(rec); // first: the mark and the scan apply to the final file
    const mark = this.motw(rec);
    // A torrent whose name holds a slash is saved elsewhere than its name says: the files aria2 reported.
    const files = fs.existsSync(rec.savePath) ? [rec.savePath] : (rec.btPaths || []).filter((f) => fs.existsSync(f));
    // A folder (a torrent with several files): every file in it, since Windows reads the mark on each file (AU-09).
    if (mark) for (const f of files) { if (fs.statSync(f).isDirectory()) post.markTree(f, mark); else post.markOfTheWeb(f, mark); }
    const setting = this.settings.get('scanDownloads');
    if ([rec.category, ...files.map((f) => util.categoryOf(path.basename(f)))].some((c) => post.wantsScan(setting, c))) {
      rec.scan = 'scanning'; this.emitRecord(rec);
      let r = { result: 'error', detail: 'The file is gone' };
      for (const f of files) { const one = await this.scanFile(f); if (f === files[0] || one.result !== 'clean') r = one; if (r.result === 'threat') break; }
      rec.scan = r.result; rec.scanDetail = r.detail || '';
      if (r.result === 'threat') this.emit('threat', rec);
      this.persist(); this.emitRecord(rec);
    }
    // Unpack archives (never one Defender reported).
    if (this.settings.get('extractArchives') && rec.scan !== 'threat' && rec.verify !== 'mismatch' && post.isArchive(rec.savePath)) await this.extract(rec.id);
  }

  /** What the Mark of the Web records for this download, or null when it gets none. */
  motw(rec) {
    if (this.settings.get('markOfTheWeb') === false) return null;
    const from = rec.kind === 'merge' ? (rec.mergeSource && rec.mergeSource.tracks[0] && rec.mergeSource.tracks[0].url) : rec.kind === 'hls' || rec.kind === 'dash' ? rec.playlistUrl : rec.sources[0];
    return { url: from || '', referrer: rec.pageUrl, incognito: rec.incognito };
  }

  /**
   * A video saved as fragments (HLS, DASH, joined tracks) becomes a normal MP4 with its index first,
   * when FFmpeg is installed: players start it at once and jump without delay. Without FFmpeg, or
   * if it fails, the fragmented MP4 stays (it plays, just slower to start and seek in some players).
   */
  async optimizeVideo(rec) {
    if (!['hls', 'dash', 'merge'].includes(rec.kind) || !/\.(mp4|m4v)$/i.test(rec.savePath || '')) return;
    if (!this.ffmpeg || !this.ffmpeg.available() || !post.isFragmentedMp4(rec.savePath)) return;
    this.optimizing.add(rec.id); this.emitRecord(rec);
    const r = await post.makeFaststart(rec.savePath, this.ffmpeg);
    this.optimizing.delete(rec.id);
    if (r.ok) { rec.size = r.size; rec.received = r.size; }
    diagnostics.add(r.ok ? 'note' : 'warn', [`video download ${rec.id}: ${r.ok ? 'made into a normal MP4 for playback (faststart)' : 'kept as fragments: ' + r.error}`]);
    this.persist(); this.emitRecord(rec);
  }

  /** Unpack a finished archive into a folder next to it. */
  async extract(id) {
    const rec = this.records.get(id);
    if (!rec || rec.state !== 'done' || !post.isArchive(rec.savePath)) return { ok: false, error: 'Not a finished archive' };
    rec.extract = 'extracting'; this.emitRecord(rec);
    const r = await (this.extractFn || post.extractArchive)(rec.savePath);
    rec.extract = r.ok ? 'done' : 'error';
    rec.extractedTo = r.folder || '';
    rec.extractError = r.error || '';
    const mark = r.ok && this.motw(rec);
    if (mark) post.markTree(r.folder, mark);
    if (r.ok && this.settings.get('deleteAfterExtract')) { try { fs.rmSync(rec.savePath, { force: true }); rec.archiveDeleted = true; } catch {} }
    this.persist(); this.emitRecord(rec);
    return r;
  }

  /** A download from an export file (backup.js). Finished ones stay finished; others come back paused. */
  importRecord(d) {
    const id = util.uid();
    const done = d.state === 'done';
    const rec = {
      id, kind: d.kind, name: String(d.name || 'download'), savePath: String(d.savePath || ''), sources: Array.isArray(d.sources) ? d.sources : [],
      playlistUrl: d.playlistUrl || '', mirrors: Array.isArray(d.mirrors) ? d.mirrors : [], headers: withoutSignIn(d.headers) || {}, pageUrl: d.pageUrl || '',
      category: d.category || 'other', state: done ? 'done' : 'paused', size: Number(d.size) || -1, received: done ? Number(d.size) || 0 : 0, speed: 0,
      convertTs: true, addedAt: Number(d.addedAt) || Date.now(), completedAt: Number(d.completedAt) || 0, error: null, allowRename: false,
      meta: d.meta || null, activeMs: 0, resumable: null, queue: this.queueIds().includes(d.queue) ? d.queue : 'main', separateAudio: !!d.separateAudio,
      magnet: d.magnet || '', torrentData: d.torrentData || '', selectFiles: d.selectFiles || '', mergeSource: mergeSourceToSave({ mergeSource: d.mergeSource, state: 'done' }),
      expectedHash: d.expectedHash || '', verify: '', gid: '',
    };
    // A backup file names its own save paths: one outside the download folder could make Delete remove, or a resume
    // overwrite, any file on the PC. Those are saved in the download folder under their name instead.
    const rel = path.relative(this.settings.get('downloadDir'), rec.savePath);
    if (!rec.savePath || !path.isAbsolute(rec.savePath) || !rel || rel.startsWith('..') || path.isAbsolute(rel)) rec.savePath = path.join(this.categoryDir(rec.category), util.sanitizeFilename(rec.name));
    // Two unfinished ones must not write into one file. (Torrents continue in their own folder.)
    if (!done && rec.kind !== 'torrent' && this.reservedPaths().has(rec.savePath.toLowerCase())) { rec.savePath = util.uniquePath(rec.savePath, this.reservedPaths()); rec.name = path.basename(rec.savePath); }
    this.records.set(id, rec);
    this.persist(); this.emitList();
    return rec;
  }

  // Compare the finished file with the checksum given when it was added.
  async finishVerify(rec) {
    if (!rec.expectedHash) return;
    const kind = util.hashKind(rec.expectedHash);
    rec.verify = 'checking'; this.emitRecord(rec);
    try {
      const got = await this.checksum(rec.id, kind);
      rec.verify = got === rec.expectedHash ? 'ok' : 'mismatch';
    } catch {
      rec.verify = 'error';
    }
    this.persist(); this.emitRecord(rec);
  }

  /** Same link already in the list? Returns that record (unfinished ones first) or null. */
  findDuplicate(spec) {
    const norm = (u) => String(u || '').replace(/#.*$/, '');
    if (spec.kind === 'torrent') { // the same torrent saves into the same folder (AU-02)
      const hash = String(spec.infoHash || '').toLowerCase();
      return (hash && [...this.records.values()].find((r) => r.kind === 'torrent' && String(r.infoHash || '').toLowerCase() === hash)) || null;
    }
    const want = norm(spec.kind === 'hls' || spec.kind === 'dash' ? spec.playlistUrl : (spec.url || (spec.sources || [])[0]));
    if (!want) return null;
    let found = null;
    for (const r of this.records.values()) {
      if (r.kind === 'torrent') continue;
      const have = norm(r.kind === 'hls' || r.kind === 'dash' ? r.playlistUrl : r.sources[0]);
      if (have !== want) continue;
      if (r.state !== 'done') return r;
      if (!found && fs.existsSync(r.savePath)) found = r;
    }
    return found;
  }

  /** Resume downloads that were running or waiting when NovaDM last closed. */
  resumeInterrupted() {
    let n = 0;
    for (const r of this.records.values()) if (r.wasRunning && r.state === 'paused' && !r.native) { this.enqueue(r.id); n++; }
    return n;
  }

  /**
   * Refresh link: continue an unfinished download from a new address (for links that expired).
   * HTTP: the new link must be the same file (same size when known). Progress is kept.
   */
  async refreshLink(id, newUrl, info = {}) {
    const rec = this.records.get(id);
    if (!rec || rec.state === 'done') throw new Error('Nothing to refresh');
    if (!/^https?:\/\//i.test(newUrl || '')) throw new Error('Not a web address');
    const wasActive = this.engines.has(id);
    if (wasActive) { this.pause(id); if (rec._pausing) await rec._pausing; }
    if (rec.kind === 'hls' || rec.kind === 'dash') {
      rec.playlistUrl = newUrl;
      if (info.copies) rec.copies = info.copies; // a link pasted or caught without its page keeps the saved copies
      if (info.headers) rec.headers = info.headers;
      try { fs.rmSync(rec.savePath + '.part.m3u8', { force: true }); } catch {}
      // Merged downloads read the new manifest and keep their progress if it lists the same segments.
      if (rec.kind === 'dash' || rec.separateAudio) rec.reresolve = true;
    } else {
      let size = info.size;
      if (!(size > 0)) {
        try {
          const p = await net.probe(newUrl, { session: rec.incognito ? this.privateSession : this.session, headers: info.headers || rec.headers, timeoutMs: 15000 });
          size = p.size; newUrl = p.finalUrl || newUrl;
        } catch (e) {
          throw new Error('The new link does not work: ' + (e.message || e), { cause: e });
        }
      }
      if (rec.size > 0 && size > 0 && size !== rec.size) throw new Error('The new link is a different file (size does not match)');
      rec.sources = [newUrl];
      if (info.headers) rec.headers = info.headers;
      // Saved validators belong to the old link (another server may send other ETags): drop them.
      try {
        const metaPath = rec.savePath + '.part.meta';
        const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        m.sources = [newUrl]; m.validator = null;
        fs.writeFileSync(metaPath, JSON.stringify(m));
      } catch {}
    }
    rec.error = null; rec.errorCode = null;
    this.persist();
    this.enqueue(id);
    return rec;
  }

  /**
   * Track a download the browser handles itself (blob:/data: links, or when NovaDM can't
   * re-request the link). item: Electron DownloadItem, already given its save path.
   */
  addNative(item, spec) {
    const id = util.uid();
    const savePath = item.getSavePath();
    const rec = {
      id, kind: 'http', native: true, name: path.basename(savePath), savePath,
      sources: [item.getURL().slice(0, 2000)], playlistUrl: '', mirrors: [], headers: {}, pageUrl: spec.pageUrl || '',
      category: util.categoryOf(path.basename(savePath), item.getMimeType()), state: 'downloading',
      size: item.getTotalBytes() || -1, received: 0, speed: 0, convertTs: false, addedAt: Date.now(),
      completedAt: 0, error: null, allowRename: false, meta: null, activeMs: 0, resumable: false,
      speedLimitKBps: 0, expectedHash: '', verify: '', incognito: !!spec.incognito, runStartedAt: Date.now(),
    };
    this.records.set(id, rec);
    this.natives.set(id, item);
    let last = { t: Date.now(), b: 0 };
    item.on('updated', (_e, state) => {
      const now = Date.now();
      const b = item.getReceivedBytes();
      if (now - last.t >= 500) { rec.speed = Math.max(0, Math.round((b - last.b) / ((now - last.t) / 1000))); last = { t: now, b }; }
      rec.received = b;
      rec.size = item.getTotalBytes() || rec.size;
      rec.state = state === 'interrupted' ? 'paused' : item.isPaused() ? 'paused' : 'downloading';
      this.emitRecord(rec);
    });
    item.once('done', (_e, state) => {
      this.natives.delete(id);
      this.addActiveTime(rec);
      rec.speed = 0;
      if (state === 'completed') {
        rec.state = 'done'; rec.completedAt = Date.now(); rec.received = item.getReceivedBytes(); rec.size = rec.received;
        if (this.records.has(id)) this.wrapUp(rec);
      } else if (this.records.has(id)) {
        rec.state = 'error'; rec.error = state === 'cancelled' ? 'Cancelled' : 'Download interrupted';
        this.persist(); this.emitRecord(rec);
        if (state !== 'cancelled') this.emit('failed', rec);
        this.pump();
      }
    });
    this.persist();
    this.emitList();
    return rec;
  }

  /** File hash for the Properties dialog. algo: 'md5' | 'sha1' | 'sha256' | 'sha512'. */
  checksum(id, algo) {
    const r = this.records.get(id);
    if (!r || r.state !== 'done') return Promise.reject(new Error('Only finished downloads can be checked'));
    const crypto = require('crypto');
    return new Promise((resolve, reject) => {
      const h = crypto.createHash(['md5', 'sha1', 'sha256', 'sha512'].includes(algo) ? algo : 'sha256');
      fs.createReadStream(r.savePath).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
  }

  properties(id) {
    const r = this.records.get(id);
    if (!r) return null;
    let modifiedAt = 0;
    let fileExists = false;
    try { const st = fs.statSync(r.state === 'done' ? r.savePath : r.savePath + '.part'); modifiedAt = st.mtimeMs; fileExists = true; } catch {}
    const activeMs = this.activeMs(r);
    return {
      ...this.summary(r),
      folder: path.dirname(r.savePath), sourceUrl: r.kind === 'hls' || r.kind === 'dash' ? r.playlistUrl : (r.sources[0] || ''),
      parts: this.parts(r), mirrors: r.mirrors || [], activeMs, modifiedAt, fileExists,
      avgSpeed: activeMs > 1000 ? Math.round(r.received / (activeMs / 1000)) : 0,
      meta: r.meta || null, convertTs: r.convertTs,
      directConnections: r.directConnections || 0,
      speedLimitKBps: r.speedLimitKBps || 0, expectedHash: r.expectedHash || '', verify: r.verify || '',
      native: !!r.native, incognito: !!r.incognito, scanDetail: r.scanDetail || '',
      infoHash: r.infoHash || '', btFiles: r.btFiles || null, selectFiles: r.selectFiles || '', uploaded: r.uploaded || 0, magnet: r.magnet || '',
    };
  }

  summary(r) {
    const hls = r.kind === 'hls' || r.kind === 'dash' || r.kind === 'merge';
    return {
      id: r.id, kind: r.kind, name: r.name, savePath: r.savePath, category: r.category,
      state: r.state, size: r.size, received: r.received, speed: r.speed || 0, connections: r.state === 'downloading' ? r.connections || 0 : 0,
      percent: r.state === 'done' ? 100 : hls ? (r.percent || 0) : r.size > 0 ? Math.min(100, (r.received / r.size) * 100) : (r.percent || 0),
      sizeIsEstimate: hls && r.state !== 'done', resumable: r.resumable,
      pageUrl: r.pageUrl, addedAt: r.addedAt, completedAt: r.completedAt, error: r.error,
      segments: r.segments, doneSegments: r.doneSegments, activeMs: this.activeMs(r), waitNote: r.state === 'downloading' ? r.waitNote || '' : '',
      errorCode: r.errorCode || null, verify: r.verify || '', native: !!r.native, incognito: !!r.incognito,
      queue: r.queue || 'main', scan: r.scan || '', optimizing: this.optimizing.has(r.id),
      live: !!r.live, recording: !!r.recording && r.state === 'downloading', recordedSeconds: r.recordedSeconds || 0,
      from: r.from || '', joining: !!r.joining, extract: r.extract || '', extractedTo: r.extractedTo || '', extractError: r.extractError || '',
      phase: r.phase || '', seeding: !!r.seeding, uploadSpeed: r.uploadSpeed || 0, ratio: r.ratio || 0, seeders: r.seeders || 0,
    };
  }

  list() {
    return [...this.records.values()].sort((a, b) => b.addedAt - a.addedAt).map((r) => this.summary(r));
  }

  activeSummary() {
    let active = 0; let speed = 0;
    for (const r of this.records.values()) {
      if (r.state === 'downloading' || r.state === 'connecting') { active++; speed += r.speed || 0; }
    }
    return { active, speed, total: this.records.size };
  }

  emitRecord(rec) { this.emit('updated', rec.id); this.emitList(); }

  // At most one list update per 120 ms; progress events don't push it back (AU-16).
  emitList() {
    if (this._listTimer) return;
    this._listTimer = setTimeout(() => { this._listTimer = null; this.emit('changed'); }, 120);
  }
}

// A finished download needs no sign-in any more: its cookie and authorization headers aren't written to downloads.json.
const SIGN_IN = /^(cookie|authorization|proxy-authorization)$/i;
const withoutSignIn = (h) => h && Object.fromEntries(Object.entries(h).filter(([k]) => !SIGN_IN.test(k)));
function headersToSave(r) { return r.state === 'done' ? withoutSignIn(r.headers) : r.headers; }
// The same for the tracks of a joined video + audio download.
function mergeSourceToSave(r) {
  const m = r.mergeSource;
  if (!m || r.state !== 'done') return m || null;
  return { ...m, tracks: (m.tracks || []).map((t) => ({ ...t, headers: withoutSignIn(t.headers) })) };
}

/**
 * Cancel of a torrent: delete the files aria2 reported for it (rec.btPaths) and "<savePath>.aria2", then folders left
 * empty inside its folder. Never a whole folder: it may hold the user's own files or an earlier copy (AU-02).
 */
function removeTorrentFiles(rec) {
  const top = path.resolve(rec.savePath); // the torrent's file, or its folder
  const dirs = new Set();
  for (const f of rec.btPaths || []) {
    if (path.relative(top, f) !== '' && !insideDir(top, f)) continue; // relative(): case-insensitive on Windows
    try { fs.rmSync(f, { force: true }); } catch {}
    for (let d = path.dirname(path.resolve(f)); d === top || insideDir(top, d); d = path.dirname(d)) dirs.add(d);
  }
  try { fs.rmSync(rec.savePath + '.aria2', { force: true }); } catch {}
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d); } catch {} } // only if empty
}

module.exports = { removeTorrentFiles, DownloadManager, headersToSave, mergeSourceToSave, withoutSignIn };
